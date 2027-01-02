import { consultationAllowsAi } from "@pluma/contracts/clinical/encounter";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { EncounterId } from "@pluma/contracts/primitives/ids";
import type {
  ActiveEncounterDeviceKind,
  ActiveEncounterState,
  ActiveEncounterSummary,
  ActiveMicrophonePhase,
  ActiveMicrophoneSummary,
  ClearActiveEncounterInput,
  FocusedEncounterSummary,
  SetActiveEncounterInput,
} from "@pluma/contracts/realtime/encounter-api";
import { DateTimeString, UuidString } from "@pluma/contracts/schema";
import { YjsRoomManager, type YjsRoomService } from "@pluma/realtime-sync";
import { AppError } from "@pluma/shared/errors";
import { Context, Effect, Layer } from "effect";
import { EventBusService } from "../events/event-bus";
import { roomKey, vaultAccessId } from "./encounter-identity";
import { NativeClinicalService, type NativeClinicalRepository } from "./native-clinical";

interface FocusClaim {
  readonly clientId: string;
  readonly encounterId: string;
  readonly patientId: string;
  readonly deviceKind: ActiveEncounterDeviceKind;
  readonly focusedAt: typeof DateTimeString.Type;
  readonly order: number;
  readonly connectionId?: string;
}

const maxClaimsPerUser = 32;

function bucketKey(vaultId: string, userId: string) {
  return `${vaultId}:${userId}`;
}

function topClaim(bucket: Map<string, FocusClaim> | undefined): FocusClaim | null {
  if (!bucket || bucket.size === 0) return null;
  let winner: FocusClaim | null = null;
  for (const claim of bucket.values()) {
    if (!winner || claim.order > winner.order) winner = claim;
  }
  return winner;
}

function readInProgress(repo: NativeClinicalRepository): {
  readonly vaultId: string;
  readonly inProgress: ActiveEncounterSummary[];
} {
  const patients = new Map<
    string,
    {
      readonly fullName: string;
      readonly birthDate: string | null;
      readonly documentId: string | null;
    } | null
  >();
  const readPatient = (patientId: string) => {
    const cached = patients.get(patientId);
    if (cached !== undefined) return cached;
    try {
      const patient = repo.context.patient(patientId);
      const next = {
        fullName: patient.fullName,
        birthDate: patient.dateOfBirth ?? null,
        documentId: patient.documentId ?? null,
      };
      patients.set(patientId, next);
      return next;
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 404) throw error;
      patients.set(patientId, null);
      return null;
    }
  };
  const encounters = repo.context
    .list("consultation")
    .map(({ entity }) => entity)
    .filter((encounter) => encounter.status === "in_progress")
    .toSorted(
      (first, second) =>
        second.updatedAt.localeCompare(first.updatedAt) ||
        second.startedAt.localeCompare(first.startedAt) ||
        first.id.localeCompare(second.id),
    )
    .flatMap((encounter): ActiveEncounterSummary[] => {
      const patient = readPatient(encounter.patientId);
      if (!patient) return [];
      return [
        {
          encounterId: UuidString.make(encounter.id),
          patientId: UuidString.make(encounter.patientId),
          patientName: patient.fullName,
          patientBirthDate: patient.birthDate,
          patientDocumentId: patient.documentId,
          ...(encounter.aiPreference ? { aiPreference: encounter.aiPreference } : {}),
          encounterTitle: encounter.title,
          modality: encounter.modality ?? "in_person",
          startedAt: DateTimeString.make(encounter.startedAt),
          updatedAt: DateTimeString.make(encounter.updatedAt),
        },
      ];
    });
  return { vaultId: vaultAccessId(repo.context.vault), inProgress: encounters };
}

function buildMicrophoneSummary(
  rooms: YjsRoomService,
  vaultId: string,
  userId: string,
  inProgress: readonly ActiveEncounterSummary[],
  focusedEncounterId: string | null,
): ActiveMicrophoneSummary | null {
  let connectedCandidate: ActiveMicrophoneSummary | null = null;
  for (const encounter of inProgress) {
    const peers = rooms
      .readRoomPeers(roomKey(vaultId, EncounterId.make(encounter.encounterId)))
      .filter((peer) => peer.status !== "disconnected" && peer.clinicianId === userId);
    const connectedMicrophones = peers.filter((peer) => peer.clientRole === "microphone").length;
    const recorder = peers.find(
      (peer) =>
        peer.isRecordingAudio ||
        (peer.recordingPhase !== undefined && peer.recordingPhase !== "idle"),
    );
    const recordingPhase: ActiveMicrophonePhase | null = recorder
      ? recorder.recordingPhase === "starting" ||
        recorder.recordingPhase === "recording" ||
        recorder.recordingPhase === "stopping"
        ? recorder.recordingPhase
        : "recording"
      : null;
    if (recorder && recordingPhase) {
      return {
        encounterId: encounter.encounterId,
        patientId: encounter.patientId,
        patientName: encounter.patientName,
        connectedMicrophones,
        recording: recordingPhase === "recording",
        recordingPhase,
        recorderDevice: recorder.deviceKind,
      };
    }
    if (connectedMicrophones > 0 && consultationAllowsAi(encounter.aiPreference)) {
      const candidate: ActiveMicrophoneSummary = {
        encounterId: encounter.encounterId,
        patientId: encounter.patientId,
        patientName: encounter.patientName,
        connectedMicrophones,
        recording: false,
        recordingPhase: null,
        recorderDevice: null,
      };
      if (!connectedCandidate || encounter.encounterId === focusedEncounterId) {
        connectedCandidate = candidate;
      }
    }
  }
  return connectedCandidate;
}

function buildState(
  claims: Map<string, Map<string, FocusClaim>>,
  rooms: YjsRoomService,
  vaultId: string,
  userId: string,
  inProgress: readonly ActiveEncounterSummary[],
): ActiveEncounterState {
  const key = bucketKey(vaultId, userId);
  const bucket = claims.get(key);
  const byId = new Map(inProgress.map((item) => [item.encounterId, item]));
  if (bucket) {
    for (const [clientId, claim] of bucket) {
      if (!byId.has(UuidString.make(claim.encounterId))) bucket.delete(clientId);
    }
    if (bucket.size === 0) claims.delete(key);
  }
  const active = topClaim(bucket);
  const summary = active ? byId.get(UuidString.make(active.encounterId)) : undefined;
  const focused: FocusedEncounterSummary | null =
    active && summary
      ? {
          ...summary,
          sourceDevice: active.deviceKind,
          focusedAt: active.focusedAt,
        }
      : null;
  const microphone = buildMicrophoneSummary(
    rooms,
    vaultId,
    userId,
    inProgress,
    focused?.encounterId ?? null,
  );
  return { focused, inProgress: [...inProgress], microphone };
}

function requireWrite(actor: NativeActor) {
  if (!roleHasPermission(actor.role, "clinical:write"))
    throw new AppError("Permissão insuficiente.", 403);
}

const makeEncounterFocus = Effect.gen(function* () {
  const clinical = yield* NativeClinicalService;
  const events = yield* EventBusService;
  const rooms = yield* YjsRoomManager;
  const claims = new Map<string, Map<string, FocusClaim>>();
  let sequence = 0;

  const publishChange = (userId: string, previous: FocusClaim | null, next: FocusClaim | null) => {
    if (
      previous?.encounterId === next?.encounterId &&
      previous?.patientId === next?.patientId &&
      previous?.deviceKind === next?.deviceKind
    )
      return Effect.void;
    return events
      .publish(
        {
          type: "encounter.focus.changed",
          encounterId: next?.encounterId ?? null,
          patientId: next?.patientId ?? null,
          sourceDevice: next?.deviceKind ?? null,
        },
        { type: "user", userId },
      )
      .pipe(Effect.catchCause(() => Effect.void));
  };

  const upsertClaim = (
    vaultId: string,
    userId: string,
    claim: Omit<FocusClaim, "order" | "focusedAt">,
  ) => {
    const key = bucketKey(vaultId, userId);
    let bucket = claims.get(key);
    if (!bucket) {
      bucket = new Map();
      claims.set(key, bucket);
    }
    const previousTop = topClaim(bucket);
    const existing = bucket.get(claim.clientId);
    if (!existing && bucket.size >= maxClaimsPerUser) {
      let oldestKey: string | undefined;
      let oldestOrder = Infinity;
      for (const [entryKey, entry] of bucket) {
        if (entry.order < oldestOrder) {
          oldestOrder = entry.order;
          oldestKey = entryKey;
        }
      }
      if (oldestKey) bucket.delete(oldestKey);
    }
    const connectionId = claim.connectionId ?? existing?.connectionId;
    const nextClaim: FocusClaim = {
      clientId: claim.clientId,
      encounterId: claim.encounterId,
      patientId: claim.patientId,
      deviceKind: claim.deviceKind,
      focusedAt: DateTimeString.make(new Date().toISOString()),
      order: ++sequence,
      ...(connectionId !== undefined ? { connectionId } : {}),
    };
    bucket.set(claim.clientId, nextClaim);
    const nextTop = topClaim(bucket);
    return publishChange(userId, previousTop, nextTop);
  };

  return {
    getActive: (actor: NativeActor) =>
      Effect.gen(function* () {
        requireWrite(actor);
        const { vaultId, inProgress } = yield* clinical.perform(actor, readInProgress);
        return buildState(claims, rooms, vaultId, actor.id, inProgress);
      }),
    setFocus: (actor: NativeActor, input: SetActiveEncounterInput) =>
      Effect.gen(function* () {
        requireWrite(actor);
        const { vaultId, inProgress } = yield* clinical.perform(actor, readInProgress);
        if (input.clientId.startsWith("room:")) {
          const room = claims.get(bucketKey(vaultId, actor.id))?.get(input.clientId);
          if (!room?.connectionId || room.encounterId !== input.encounterId)
            return buildState(claims, rooms, vaultId, actor.id, inProgress);
        }
        const target = inProgress.find((item) => item.encounterId === input.encounterId);
        if (!target)
          return yield* Effect.fail(
            new AppError("Somente atendimentos em andamento podem receber foco.", 409),
          );
        yield* upsertClaim(vaultId, actor.id, {
          clientId: input.clientId,
          encounterId: target.encounterId,
          patientId: target.patientId,
          deviceKind: input.deviceKind,
        });
        return buildState(claims, rooms, vaultId, actor.id, inProgress);
      }),
    clearFocus: (actor: NativeActor, input: ClearActiveEncounterInput) =>
      Effect.gen(function* () {
        requireWrite(actor);
        const { vaultId, inProgress } = yield* clinical.perform(actor, readInProgress);
        const key = bucketKey(vaultId, actor.id);
        const bucket = claims.get(key);
        const previousTop = topClaim(bucket);
        if (bucket) {
          const existing = bucket.get(input.clientId);
          if (existing && (!input.encounterId || existing.encounterId === input.encounterId)) {
            bucket.delete(input.clientId);
          }
          if (bucket.size === 0) claims.delete(key);
        }
        const nextTop = topClaim(claims.get(key));
        yield* publishChange(actor.id, previousTop, nextTop);
        return buildState(claims, rooms, vaultId, actor.id, inProgress);
      }),
    notifyAudioStateChanged: (
      vaultId: string,
      userId: string,
      encounterId: string,
      patientId: string,
    ) => {
      const top = topClaim(claims.get(bucketKey(vaultId, userId)));
      return events
        .publish(
          {
            type: "encounter.focus.changed",
            encounterId: top?.encounterId ?? encounterId,
            patientId: top?.patientId ?? patientId,
            sourceDevice: top?.deviceKind ?? null,
          },
          { type: "user", userId },
        )
        .pipe(Effect.catchCause(() => Effect.void));
    },
    registerWorkspaceConnection: (
      actor: NativeActor,
      scope: { readonly vaultId: string; readonly encounterId: string; readonly patientId: string },
      input: {
        readonly clientId: string;
        readonly deviceKind: ActiveEncounterDeviceKind;
        readonly connectionId: string;
      },
    ) => {
      if (!roleHasPermission(actor.role, "clinical:write")) return Effect.void;
      return upsertClaim(scope.vaultId, actor.id, {
        clientId: input.clientId,
        encounterId: scope.encounterId,
        patientId: scope.patientId,
        deviceKind: input.deviceKind,
        connectionId: input.connectionId,
      });
    },
    releaseConnection: (vaultId: string, userId: string, connectionId: string) =>
      Effect.gen(function* () {
        const key = bucketKey(vaultId, userId);
        const bucket = claims.get(key);
        if (!bucket) return;
        const previousTop = topClaim(bucket);
        let removed = false;
        for (const [clientId, claim] of bucket) {
          if (claim.connectionId === connectionId) {
            bucket.delete(clientId);
            removed = true;
          }
        }
        if (bucket.size === 0) claims.delete(key);
        if (!removed) return;
        const nextTop = topClaim(claims.get(key));
        yield* publishChange(userId, previousTop, nextTop);
      }),
    clear: Effect.sync(() => {
      claims.clear();
    }),
  };
});

export class EncounterFocusService extends Context.Service<
  EncounterFocusService,
  Effect.Success<typeof makeEncounterFocus>
>()("@pluma/EncounterFocusService") {}

export const EncounterFocusLive = Layer.effect(EncounterFocusService, makeEncounterFocus);
