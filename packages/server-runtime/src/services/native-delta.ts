import { roleHasPermission } from "@pluma/contracts/permissions";
import type { Permission } from "@pluma/contracts/permissions";
import { DateTimeString } from "@pluma/contracts/schema";
import {
  DeltaApplyInputSchema,
  DeltaConflictReviewSchema,
  DeltaExportInputSchema,
  DeltaPreflightInputSchema,
  DeltaResolutionFactSchema,
  DeltaResolveInputSchema,
} from "@pluma/contracts/vault-delta";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { projectionKindNamespace } from "@pluma/projections/patient";
import { decodeClinicalRecord } from "@pluma/projections/record";
import type { EventBusService } from "../events/event-bus";
import { clinicalRecordChange } from "../native-clinical/context";
import { validateDeltaGraph } from "@pluma/projections/integrity";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import {
  applyDelta,
  exportDelta,
  inspectDelta,
  StreamResolutionType,
  VaultError,
} from "@pluma/vault-store";
import type { AppendResult, Vault } from "@pluma/vault-store";
import { Effect, Schema } from "effect";
import { mkdirSync } from "node:fs";
import { basename } from "node:path";
import { hasVaultSession } from "../auth/local-auth";
import { vaultAccessId } from "./encounter-identity";
import {
  missingConflict,
  pendingReview,
  privateClinicalOwner,
  reviewProjection,
  reviewRevision,
} from "./native-delta-review";
import { currentVaultActor } from "./native-authority";
import type { NativeJobsServiceShape } from "./native-jobs";
import { EncryptedRestoreUploads } from "./native-uploads";
import type { VaultLifecycleService } from "./vault-lifecycle";

export interface DeltaAuthority {
  readonly actor: NativeActor;
  readonly sessionId: string;
}
type Ownership = { owner: string; expiresAt: number };
type Preview = Ownership & {
  uploadId: string;
  sourceSha256: string;
  targetStamp: string;
  consumedBy?: string;
};
const stale = () => new AppError("Prévia de delta expirada ou indisponível.", 409);
const invalid = () =>
  new AppError("O delta não corresponde ao histórico autorizado deste cofre.", 400);

export function makeDeltaOperations(
  lifecycle: VaultLifecycleService["Service"],
  jobs: NativeJobsServiceShape,
  events: EventBusService["Service"],
  exportDirectory: string,
  safetyDirectory: string,
  refreshCollaboration: (
    vault: Vault,
    streamIds: readonly string[],
  ) => Effect.Effect<void, unknown>,
) {
  const uploads = new EncryptedRestoreUploads();
  const previews = new Map<string, Preview>();
  const submitted = new Map<string, Ownership>();

  const clear = () => {
    previews.clear();
    submitted.clear();
    uploads.clear();
  };
  const access = <T>(
    authority: DeltaAuthority,
    work: (
      vault: Vault,
      current: NativeActor,
      owner: string,
      signal: AbortSignal,
    ) => T | Promise<T>,
    permission: Permission = "settings:manage",
  ) =>
    lifecycle.withVault((vault) =>
      Effect.tryPromise({
        try: async (signal) => {
          const actor = currentVaultActor(vault, authority.actor);
          if (!hasVaultSession(vault, authority.sessionId, actor.id))
            throw new AppError("Sessão encerrada.", 401);
          if (!roleHasPermission(actor.role, permission))
            throw new AppError("Permissão insuficiente.", 403);
          const owner = vaultAccessId(vault) + ":" + authority.sessionId + ":" + actor.id;
          const now = Date.now();
          for (const [id, entry] of previews) {
            if (entry.expiresAt > now) continue;
            previews.delete(id);
            uploads.release(entry.owner, entry.uploadId);
          }
          for (const [id, entry] of submitted) if (entry.expiresAt <= now) submitted.delete(id);
          return work(vault, actor, owner, signal);
        },
        catch: (error) => {
          if (!(error instanceof VaultError)) return error;
          return error.code === "conflict"
            ? new AppError(
                "O histórico mudou ou há registros incompatíveis. Revise os dados antes de repetir a prévia.",
                409,
              )
            : invalid();
        },
      }),
    );

  const own = (owner: string, id: string) => {
    const existing = submitted.get(id);
    if (existing && existing.owner !== owner) throw stale();
    if (!existing && submitted.size >= 64)
      throw new AppError("Há muitas operações de delta pendentes.", 429);
    submitted.set(id, { owner, expiresAt: Date.now() + 30 * 60_000 });
  };

  const afterImport = (vault: Vault, streamIds: readonly string[], auditEventId: string) =>
    Effect.gen(function* () {
      for (const id of streamIds) {
        const projection = vault.readProjection(id);
        if (!projection) continue;
        if (
          projection.lookups.some(
            ({ namespace, value }) => namespace === projectionKindNamespace && value === "patient",
          )
        ) {
          yield* events.publish({
            type: "record.changed",
            entityType: "patient",
            entityId: id,
            patientId: id,
          });
        } else if (
          projection.lookups.some(({ namespace }) => namespace === "clinical-record-kind/v1")
        ) {
          const record = decodeClinicalRecord(projection.value);
          const event = clinicalRecordChange(record);
          if (!event) continue;
          const owner = privateClinicalOwner(record);
          if (owner === null) yield* events.publish(event);
          else if (owner) yield* events.publish(event, { type: "user", userId: owner });
        }
      }
      yield* events.publish({ type: "audit.appended", auditEventId });
      yield* refreshCollaboration(vault, streamIds);
    });

  return {
    clear,
    close: () => uploads.close(),
    status: (authority: DeltaAuthority) => access(authority, (vault) => vault.readDeltaStatus()),
    download: (authority: DeltaAuthority, input: unknown) =>
      access(authority, (vault) => {
        const range = decodeInput(DeltaExportInputSchema, input);
        mkdirSync(exportDirectory, { recursive: true, mode: 0o700 });
        const delta = exportDelta(vault, { directory: exportDirectory, ...range });
        return { path: delta.path, fileName: delta.sha256 + ".plumadelta", sha256: delta.sha256 };
      }),
    upload: (authority: DeltaAuthority, body: ReadableStream<Uint8Array> | null) =>
      Effect.gen(function* () {
        const scope = yield* access(authority, (_vault, _actor, owner) => ({
          owner,
          epoch: uploads.epoch,
        }));
        const uploaded = yield* Effect.tryPromise({
          try: () => uploads.receive(scope.owner, body),
          catch: (error) => error,
        });
        return yield* access(authority, (_vault, _actor, owner) => {
          if (owner !== scope.owner || scope.epoch !== uploads.epoch) throw stale();
          return uploaded;
        }).pipe(
          Effect.onError(() => Effect.sync(() => uploads.release(scope.owner, uploaded.uploadId))),
        );
      }),
    preflight: (authority: DeltaAuthority, input: unknown) =>
      Effect.gen(function* () {
        const data = yield* Effect.try({
          try: () => decodeInput(DeltaPreflightInputSchema, input),
          catch: (error) => error,
        });
        const scope = yield* access(authority, (_vault, actor, owner) => {
          own(owner, data.requestId);
          return { actor, owner };
        });
        return yield* jobs.enqueue(scope.actor, "vault.delta.preflight", data.requestId, data, () =>
          access(authority, (vault, _actor, owner) => {
            if (owner !== scope.owner) throw stale();
            const source = uploads.read(owner, data.uploadId);
            try {
              const {
                header: _header,
                targetStamp,
                ...summary
              } = inspectDelta(vault, source.bytes, {
                projection: nativeVaultReducer,
                validate: validateDeltaGraph,
              });
              const expiresAt = Date.now() + 5 * 60_000;
              previews.set(data.requestId, {
                owner,
                expiresAt,
                targetStamp,
                uploadId: data.uploadId,
                sourceSha256: summary.sourceSha256,
              });
              return {
                type: "delta-preflight" as const,
                preflightId: data.requestId,
                ...summary,
                expiresAt: DateTimeString.make(new Date(expiresAt).toISOString()),
              };
            } finally {
              source.bytes.fill(0);
              if (!previews.has(data.requestId)) uploads.release(owner, data.uploadId);
            }
          }),
        );
      }),
    apply: (authority: DeltaAuthority, input: unknown) =>
      Effect.gen(function* () {
        const data = yield* Effect.try({
          try: () => decodeInput(DeltaApplyInputSchema, input),
          catch: (error) => error,
        });
        const scope = yield* access(authority, (_vault, actor, owner) => {
          const saved = previews.get(data.preflightId);
          if (
            !saved ||
            saved.owner !== owner ||
            saved.sourceSha256 !== data.sourceSha256 ||
            (saved.consumedBy && saved.consumedBy !== data.requestId)
          )
            throw stale();
          own(owner, data.requestId);
          return { actor, owner };
        });
        return yield* jobs.enqueue(scope.actor, "vault.delta.apply", data.requestId, data, () =>
          Effect.gen(function* () {
            const { receipt, refresh } = yield* access(
              authority,
              async (vault, current, owner, signal) => {
                const saved = previews.get(data.preflightId);
                if (
                  !saved ||
                  owner !== scope.owner ||
                  saved.owner !== owner ||
                  saved.consumedBy ||
                  saved.sourceSha256 !== data.sourceSha256
                )
                  throw stale();
                const source = uploads.read(owner, saved.uploadId);
                try {
                  mkdirSync(safetyDirectory, { recursive: true, mode: 0o700 });
                  const result = await applyDelta(
                    vault,
                    source.bytes,
                    {
                      projection: nativeVaultReducer,
                      validate: validateDeltaGraph,
                    },
                    {
                      ...saved,
                      actor: current,
                      confirmation: data.confirmation,
                      safetyDirectory,
                      signal,
                    },
                  );
                  saved.consumedBy = data.requestId;
                  const { safety, affectedStreamIds, auditEventId, ...summary } = result;
                  return {
                    refresh: () =>
                      auditEventId
                        ? afterImport(vault, affectedStreamIds, auditEventId)
                        : Effect.void,
                    receipt: {
                      type: "delta-apply" as const,
                      ...summary,
                      safetyFileName: safety ? basename(safety.path) : null,
                      safetySha256: safety?.sha256 ?? null,
                    },
                  };
                } finally {
                  source.bytes.fill(0);
                  uploads.release(owner, saved.uploadId);
                }
              },
            );
            if (receipt.imported) yield* Effect.suspend(refresh).pipe(Effect.ignoreCause);
            return receipt;
          }),
        );
      }),
    job: (authority: DeltaAuthority, id: string) =>
      Effect.gen(function* () {
        const current = yield* access(authority, (_vault, actor, owner) => {
          if (submitted.get(id)?.owner !== owner) throw stale();
          return actor;
        });
        const job = yield* jobs.get(current, id);
        if (job.type !== "vault.delta.preflight" && job.type !== "vault.delta.apply") throw stale();
        return job;
      }),
    review: (authority: DeltaAuthority, streamId: string) =>
      access(
        authority,
        (vault, actor) => {
          const { commonAncestor, alternatives } = pendingReview(vault, streamId);
          return Schema.encodeSync(DeltaConflictReviewSchema)({
            streamId,
            commonAncestor: reviewRevision(commonAncestor, actor, vault),
            alternatives: alternatives.map((branch) => reviewRevision(branch, actor, vault)),
          });
        },
        "records:read",
      ),
    resolve: (authority: DeltaAuthority, streamId: string, input: unknown) =>
      Effect.gen(function* () {
        const resolved = yield* access(
          authority,
          (vault, actor) => {
            const data = decodeInput(DeltaResolveInputSchema, input);
            const prior = vault.readProjection(streamId);
            if (!prior) throw missingConflict();
            reviewProjection(prior, actor, true);
            const mergeParents = data.reviewedHeads
              .filter((head) => head !== data.selectedHead)
              .toSorted();
            if (mergeParents.length + 1 !== data.reviewedHeads.length || !mergeParents.length)
              throw new VaultError("conflict");
            const result = vault.transaction(() => {
              const replay = vault.readRequest(data.requestId);
              if (replay) {
                const { header, content } = replay.fact;
                if (
                  header.streamId !== streamId ||
                  header.previousStreamHash !== data.selectedHead ||
                  content.actorId !== actor.id ||
                  content.type !== StreamResolutionType ||
                  !sameHeads(header.mergeParents ?? [], mergeParents) ||
                  Schema.decodeUnknownSync(DeltaResolutionFactSchema)(content.payload).reason !==
                    data.reason
                )
                  throw new VaultError("conflict");
                return { result: replay.result, changed: false };
              }
              const { alternatives } = pendingReview(vault, streamId);
              const selected = alternatives.find(
                ({ fact }) => fact.contentHash === data.selectedHead,
              );
              if (
                !selected ||
                !sameHeads(
                  mergeParents,
                  alternatives
                    .map(({ fact }) => fact.contentHash)
                    .filter((head) => head !== data.selectedHead),
                )
              )
                throw new VaultError("conflict");
              for (const { projection } of alternatives) reviewProjection(projection, actor, true);
              const appended = vault.append(
                {
                  scopeId: selected.fact.header.scopeId,
                  streamId,
                  expectedHead: data.selectedHead,
                  mergeParents,
                  type: StreamResolutionType,
                  schemaVersion: 1,
                  requestId: data.requestId,
                  actorId: actor.id,
                  payload: { actor, reason: data.reason },
                },
                nativeVaultReducer,
              );
              validateDeltaGraph(vault);
              return { result: appended, changed: true };
            });
            return { ...result, vault };
          },
          "clinical:write",
        );
        if (resolved.changed)
          yield* Effect.suspend(() =>
            afterImport(resolved.vault, [streamId], resolved.result.factId),
          ).pipe(Effect.ignoreCause);
        return resolutionReceipt(resolved.result);
      }),
    discard: (authority: DeltaAuthority) =>
      access(authority, (_vault, _actor, owner) => {
        uploads.discard(owner);
        for (const [id, entry] of previews) if (entry.owner === owner) previews.delete(id);
        for (const [id, entry] of submitted) if (entry.owner === owner) submitted.delete(id);
      }),
  };
}

function resolutionReceipt(
  result: Pick<AppendResult, "streamId" | "factId" | "head" | "streamSeq">,
) {
  return {
    streamId: result.streamId,
    revision: { factId: result.factId, head: result.head, version: result.streamSeq },
  };
}

function sameHeads(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((head, index) => head === right[index]);
}

function decodeInput<A>(schema: Schema.Decoder<A>, input: unknown): A {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(input);
  } catch {
    throw new AppError("Dados inválidos para esta operação.", 400);
  }
}
