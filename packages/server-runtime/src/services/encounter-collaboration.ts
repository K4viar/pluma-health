import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { hasVaultSession } from "../auth/local-auth";
import type { EncounterAiGrant } from "./encounter-events";
import { requireEncounterAi } from "../native-clinical/encounters";
import { createHash, randomBytes } from "node:crypto";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { DateTimeString } from "@pluma/contracts/schema";
import {
  BlobId,
  ClinicianId,
  EncounterId,
  PatientId,
  RevisionId,
} from "@pluma/contracts/primitives/ids";
import { renderRichTextToHtml } from "@pluma/clinical-domain/payload";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { YjsRoomManager, mergeYjsSnapshots, type YjsRoomPeer } from "@pluma/realtime-sync";
import { Context, Effect, Layer } from "effect";
import { encounterContext } from "./encounter-ai";
import { roomKey, vaultAccessId } from "./encounter-identity";
import { recordScribeApplications } from "../native-clinical/scribe-review";
import { ClinicalRequestSession, NativeClinicalService } from "./native-clinical";
import { decodeClinicalRecord, getClinicalRecord } from "@pluma/projections/record";
import { factBlob, type Vault } from "@pluma/vault-store";

const maximumSnapshotBytes = 2 * 1024 * 1024;

type SnapshotSources = { primary: string | undefined; components: readonly string[] };

function savedYjsUpdate(vault: Vault, streamId: string) {
  const sources = new Map<string, SnapshotSources>();
  const tips = new Set<string>();
  let previous: string | undefined;
  for (const fact of vault.readStream(streamId)) {
    const { previousStreamHash, mergeParents } = fact.header;
    const parentHash = previousStreamHash === undefined ? previous : previousStreamHash;
    const parent = parentHash ? sources.get(parentHash)! : undefined;
    const primary = mergeParents ? parent?.primary : factBlob(fact);
    const components = mergeParents
      ? [
          ...new Set([
            ...(parent?.components ?? []),
            ...mergeParents.flatMap((hash) => sources.get(hash)!.components),
          ]),
        ]
      : primary === parent?.primary
        ? (parent?.components ?? [])
        : primary
          ? [primary]
          : [];
    sources.set(fact.contentHash, { primary, components });
    if (parentHash) tips.delete(parentHash);
    for (const hash of mergeParents ?? []) tips.delete(hash);
    tips.add(fact.contentHash);
    previous = fact.contentHash;
  }
  const ids = new Set([...tips].flatMap((hash) => sources.get(hash)!.components));
  if (!ids.size) return undefined;
  if (ids.size === 1) return vault.readBlob([...ids][0]!, maximumSnapshotBytes);
  const updates: Uint8Array[] = [];
  try {
    for (const id of [...ids].toSorted()) updates.push(vault.readBlob(id, maximumSnapshotBytes));
    return mergeYjsSnapshots(updates);
  } finally {
    for (const update of updates) update.fill(0);
  }
}

export interface EncounterScope {
  readonly vaultId: string;
  readonly encounterId: EncounterId;
  readonly aiChoiceAt?: string | null;
  readonly patientId: PatientId;
}

function roomMetadata(scope: EncounterScope) {
  return { encounterId: scope.encounterId, patientId: scope.patientId, roomId: scope.encounterId };
}

interface CaptureIdentity {
  readonly actor: NativeActor;
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly scope: EncounterScope;
}
const tokenHash = (token: string) => createHash("sha256").update(token).digest("base64url");
const makeCollaboration = Effect.gen(function* () {
  const clinical = yield* NativeClinicalService;
  const rooms = yield* YjsRoomManager;
  const captures = new Map<string, CaptureIdentity>();
  const check = (actor: NativeActor, id: string, write: boolean, forCapture = false) =>
    clinical.perform(actor, (repo) => {
      const { encounter, patient } = encounterContext(repo, id, write);
      if (forCapture) requireEncounterAi(encounter);
      return {
        vaultId: vaultAccessId(repo.context.vault),
        encounterId: EncounterId.make(encounter.id),
        ...(forCapture && { aiChoiceAt: encounter.aiPreferenceRecordedAt ?? null }),
        patientId: PatientId.make(patient.id),
      };
    });
  return {
    check,
    canDeliverAi: (
      actor: NativeActor,
      sessionId: string,
      scope: EncounterScope,
      grant: EncounterAiGrant,
    ) =>
      clinical.perform(actor, (repo) => {
        const vault = repo.context.vault;
        if (
          vaultAccessId(vault) !== scope.vaultId ||
          !hasVaultSession(vault, sessionId, actor.id) ||
          (grant.sessionId !== undefined &&
            !hasVaultSession(vault, grant.sessionId, grant.issuerId))
        )
          return false;
        const record = repo.context.require("consultation", scope.encounterId).entity;
        return (
          record.patientId === scope.patientId &&
          matchesConsultationAiGrant(record, grant.choiceAt) &&
          (scope.aiChoiceAt === undefined || scope.aiChoiceAt === grant.choiceAt)
        );
      }),
    clear: Effect.andThen(
      Effect.sync(() => captures.clear()),
      rooms.clear,
    ),
    captureSession: (actor: NativeActor, sessionId: string, sessionExpiry: number, id: string) =>
      Effect.gen(function* () {
        const scope = yield* check(actor, id, true, true);
        const now = Date.now();
        for (const [key, capture] of captures) if (capture.expiresAt <= now) captures.delete(key);
        if (captures.size >= 64)
          return yield* Effect.fail(new AppError("Limite de sessões de captura.", 429));
        const token = randomBytes(32).toString("base64url");
        const expiresAt = Math.min(sessionExpiry, now + 5 * 60_000);
        captures.set(tokenHash(token), { actor, sessionId, expiresAt, scope });
        return {
          token,
          expiresAt: DateTimeString.make(new Date(expiresAt).toISOString()),
          websocketPath: `/ws/encounters/${id}`,
        };
      }),
    captureIdentity: (token: string, id: string) =>
      Effect.gen(function* () {
        const saved = captures.get(tokenHash(token));
        if (!saved || saved.expiresAt <= Date.now() || saved.scope.encounterId !== id)
          return yield* Effect.fail(new AppError("Sessão de captura inválida.", 401));
        const scope = yield* check(saved.actor, id, true, true);
        if (scope.vaultId !== saved.scope.vaultId || scope.aiChoiceAt !== saved.scope.aiChoiceAt)
          return yield* Effect.fail(new AppError("Sessão de captura encerrada.", 401));
        return saved;
      }),
    syncImportedRooms: (vault: Vault, streamIds: readonly string[]) =>
      Effect.all(
        streamIds.flatMap((streamId) => {
          const projection = vault.readProjection(streamId);
          if (
            !projection?.lookups.some(
              (entry) =>
                entry.namespace === "clinical-record-kind/v1" && entry.value === "consultation",
            )
          )
            return [];
          const { entityId } = decodeClinicalRecord(projection.value);
          const record = getClinicalRecord(vault, "consultation", entityId);
          if (!record || record.deleted) return [];
          const update = savedYjsUpdate(vault, streamId);
          if (!update) return [];
          return [
            rooms
              .hydrateRoomFromSnapshot(
                roomKey(vaultAccessId(vault), EncounterId.make(entityId)),
                update,
                true,
              )
              .pipe(Effect.ensuring(Effect.sync(() => update.fill(0)))),
          ];
        }),
        { discard: true },
      ),
    joinRoom: (actor: NativeActor, scope: EncounterScope, peer: Omit<YjsRoomPeer, "clinicianId">) =>
      Effect.gen(function* () {
        const initial = yield* clinical.perform(actor, (repo) => {
          const { encounter } = encounterContext(repo, scope.encounterId, false);
          if (vaultAccessId(repo.context.vault) !== scope.vaultId)
            throw new AppError("Sessão encerrada.", 401);
          const record = repo.context.require("consultation", encounter.id);
          const update = savedYjsUpdate(repo.context.vault, record.streamId);
          return update
            ? { update }
            : {
                content: encounter.richTextContentJson.content ?? [],
                seed: 2 ** 48 + Buffer.from(record.revision.head, "base64url").readUIntBE(0, 6),
              };
        });
        const key = roomKey(scope.vaultId, scope.encounterId);
        return yield* rooms
          .joinRoom(
            { ...roomMetadata(scope), encounterId: key },
            {
              ...peer,
              clinicianId: ClinicianId.make(actor.id),
            },
            undefined,
            initial,
          )
          .pipe(Effect.ensuring(Effect.sync(() => initial.update?.fill(0))));
      }),
    commitYjsSnapshot: (
      actor: NativeActor,
      id: string,
      expectedUpdatedAt: string,
      scribeReceiptIds: readonly string[] = [],
    ) =>
      Effect.gen(function* () {
        const session = yield* ClinicalRequestSession;
        const scope = yield* check(actor, id, true);
        const key = roomKey(scope.vaultId, scope.encounterId);
        const snapshot = yield* rooms.exportSnapshot(key);
        const committed = yield* clinical.perform(actor, (repo) => {
          const { encounter } = encounterContext(repo, id, true);
          const { context } = repo;
          if (vaultAccessId(context.vault) !== scope.vaultId)
            throw new AppError("Sessão encerrada.", 401);
          context.expected(encounter.updatedAt, expectedUpdatedAt);
          if (snapshot.update.byteLength > maximumSnapshotBytes)
            throw new AppError("Rascunho colaborativo muito grande.", 413);
          const richTextContentJson = snapshot.note.contentJson;
          const record = context.require("consultation", id);
          if (context.vault.readStreamConflict(record.streamId))
            throw new AppError("Revisões concorrentes da consulta aguardam conferência.", 409);
          const blobId = newId();
          const snapshotBlob = context.vault.writeBlob(encounter.patientId, blobId, [
            snapshot.update,
          ]);
          context.save(
            "consultation",
            id,
            {
              ...encounter,
              richTextContentJson,
              renderedHtml: renderRichTextToHtml(richTextContentJson),
              yjsSnapshotBlobId: blobId,
              updatedAt: context.now(encounter.updatedAt),
            },
            { expectedUpdatedAt, blobId },
            {
              reason: "Rascunho colaborativo confirmado",
              type: "ConsultationUpdated.v1",
            },
          );
          const saved = context.require("consultation", id);
          const intactReceiptIds = new Set(
            scribeReceiptIds.filter((receiptId) => rooms.isReceiptIntact(key, receiptId, actor.id)),
          );
          const recordedScribeReceiptIds = scribeReceiptIds.length
            ? recordScribeApplications(
                context,
                record,
                saved,
                scribeReceiptIds,
                snapshot.instanceId,
                snapshotBlob.digest,
                session,
                intactReceiptIds,
              )
            : [];
          return {
            room: roomMetadata(scope),
            revisionId: RevisionId.make(saved.revision.factId),
            previousRevisionId: RevisionId.make(record.revision.factId),
            snapshotBlobId: BlobId.make(blobId),
            committedAt: saved.recordedAt,
            committedByClinicianId: ClinicianId.make(actor.id),
            recordedScribeReceiptIds,
          };
        });
        yield* rooms.markCommitted(key, snapshot.revision);
        return committed;
      }),
  };
});
export class EncounterCollaboration extends Context.Service<
  EncounterCollaboration,
  Effect.Success<typeof makeCollaboration>
>()("@pluma/EncounterCollaboration") {}
export const EncounterCollaborationLive = Layer.effect(EncounterCollaboration, makeCollaboration);
