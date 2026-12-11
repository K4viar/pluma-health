import { Schema } from "effect";
import {
  NativeJobEventSchema,
  NativeJobEventTypeSchema,
  NativeJobStateSchema,
} from "@pluma/contracts/vault-jobs";
import type {
  NativeJobEventType,
  NativeJobState,
  QueuedJobResult,
  QueuedJobSummary,
  QueuedJobType,
} from "@pluma/contracts/vault-jobs";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission, type Permission } from "@pluma/contracts/permissions";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { ClinicalFactError } from "./patient";
export function isNativeJobType(value: string): boolean {
  return Schema.is(NativeJobEventTypeSchema)(value);
}
export const nativeJobKinds = {
  "vault.snapshot.create": { scope: "vault", permission: "settings:manage", result: "snapshot" },
  "vault.restore.preflight": { scope: "vault", permission: "settings:manage", result: "preflight" },
  "vault.restore.apply": { scope: "vault", permission: "settings:manage", result: "restore" },
  "vault.delta.preflight": {
    scope: "delta",
    permission: "settings:manage",
    result: "delta-preflight",
  },
  "vault.delta.apply": { scope: "delta", permission: "settings:manage", result: "delta-apply" },
  "calendar.google.sync": {
    scope: "integration",
    permission: "clinical:write",
    result: "google_calendar",
  },
  "encounter.diarization": {
    scope: "encounter",
    permission: "clinical:write",
    result: "diarization",
  },
  "encounter.proposals": { scope: "encounter", permission: "clinical:write", result: "proposals" },
} satisfies Record<
  QueuedJobType,
  {
    scope: "vault" | "encounter" | "integration" | "delta";
    permission: Permission;
    result: QueuedJobResult["type"];
  }
>;

type JobStatus = QueuedJobSummary["status"];
type JobOrigin = JobStatus | "authorized" | "restored";
const jobTransitions: Record<
  NativeJobEventType,
  {
    readonly from: readonly JobOrigin[];
    readonly status: JobStatus;
  }
> = {
  "JobQueued.v1": { from: ["authorized"], status: "queued" },
  "JobStarted.v1": { from: ["queued", "running"], status: "running" },
  "JobProgressed.v1": { from: ["running"], status: "running" },
  "JobSucceeded.v1": { from: ["running"], status: "succeeded" },
  "JobFailed.v1": { from: ["running"], status: "failed" },
  "JobCancelled.v1": { from: ["queued", "running"], status: "cancelled" },
  "JobRecoveredAfterRestore.v1": { from: ["restored"], status: "succeeded" },
  "JobContinuedAfterRestore.v1": { from: ["restored"], status: "running" },
};

export type NativeJobUpdate =
  | { type: "JobStarted.v1"; startedAt: NonNullable<QueuedJobSummary["startedAt"]> }
  | { type: "JobProgressed.v1"; progress: NonNullable<QueuedJobSummary["progress"]> }
  | {
      type: "JobSucceeded.v1";
      completedAt: NonNullable<QueuedJobSummary["completedAt"]>;
      result: QueuedJobResult;
    }
  | {
      type: "JobFailed.v1" | "JobCancelled.v1";
      completedAt: NonNullable<QueuedJobSummary["completedAt"]>;
      error: string;
    };

export function applyNativeJobUpdate(
  job: QueuedJobSummary,
  update: NativeJobUpdate,
): QueuedJobSummary {
  const { type, ...fields } = update;
  return {
    ...job,
    ...fields,
    status: jobTransitions[type].status,
    result: "result" in fields ? fields.result : null,
  };
}

export function isPendingNativeJob(job: QueuedJobSummary): boolean {
  return job.status === "queued" || job.status === "running";
}

export function prepareNativeJobEvent(
  actor: NativeActor | null,
  type: NativeJobEventType,
  job: QueuedJobSummary,
  intentHash: string,
  previous: NativeJobState | null,
  requestId: string,
) {
  const event = Schema.decodeUnknownSync(NativeJobEventSchema, { onExcessProperty: "error" })({
    type,
    actor,
    data: { job, intentHash },
  });
  if (
    (actor && !roleHasPermission(actor.role, nativeJobKinds[job.type].permission)) ||
    (jobTransitions[type].from.includes("authorized") && !actor)
  )
    throw new ClinicalFactError("forbidden");
  return {
    type,
    schemaVersion: 1,
    requestId,
    actorId: actor?.id ?? "system:vault",
    scopeId: previous?.scopeId ?? null,
    streamId: previous?.streamId ?? null,
    expectedHead: previous?.revision.head ?? null,
    payload: Schema.decodeUnknownSync(jsonValueSchema)({ actor: event.actor, data: event.data }),
  };
}
export function reduceNativeJob(
  previous: NativeJobState | null,
  record: {
    header: {
      vaultId: string;
      scopeId: string;
      streamId: string;
      streamSeq: number;
      factId: string;
      schemaVersion: number;
    };
    content: { type: string; actorId: string; payload: unknown };
    contentHash: string;
  },
): NativeJobState {
  try {
    const payload = record.content.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      throw new ClinicalFactError("invalid-fact");
    const event = Schema.decodeUnknownSync(NativeJobEventSchema, { onExcessProperty: "error" })({
      type: record.content.type,
      ...payload,
    });
    const job = event.data.job;
    const kind = nativeJobKinds[job.type];
    const transition = jobTransitions[event.type];
    if (
      record.header.schemaVersion !== 1 ||
      record.header.scopeId !== record.header.vaultId ||
      record.content.actorId !== (event.actor?.id ?? "system:vault") ||
      (event.actor && !roleHasPermission(event.actor.role, kind.permission))
    )
      throw new ClinicalFactError("invalid-fact");
    if (
      job.status !== transition.status ||
      (job.progress?.current !== undefined &&
        job.progress.total !== undefined &&
        job.progress.current > job.progress.total)
    )
      throw new ClinicalFactError("invalid-fact");
    if (!previous) {
      const canCreate =
        (event.actor && transition.from.includes("authorized")) ||
        (job.type === "vault.restore.apply" && transition.from.includes("restored"));
      if (record.header.streamSeq !== 1 || !canCreate) throw new ClinicalFactError("invalid-fact");
    } else {
      if (
        !transition.from.includes(previous.job.status) ||
        job.id !== previous.job.id ||
        job.type !== previous.job.type ||
        job.createdAt !== previous.job.createdAt ||
        event.data.intentHash !== previous.intentHash ||
        record.header.streamId !== previous.streamId ||
        record.header.streamSeq !== previous.revision.version + 1
      )
        throw new ClinicalFactError("conflict");
    }
    if (job.status === "succeeded" ? job.result?.type !== kind.result : job.result !== null)
      throw new ClinicalFactError("invalid-fact");
    if (
      (isPendingNativeJob(job) ? job.completedAt !== null : job.completedAt === null) ||
      (job.status === "queued" && job.startedAt) ||
      (job.status === "running" && !job.startedAt)
    )
      throw new ClinicalFactError("invalid-fact");
    return Schema.decodeUnknownSync(NativeJobStateSchema)({
      job,
      intentHash: event.data.intentHash,
      streamId: record.header.streamId,
      scopeId: record.header.scopeId,
      revision: {
        factId: record.header.factId,
        head: record.contentHash,
        version: record.header.streamSeq,
      },
    });
  } catch (error) {
    if (error instanceof ClinicalFactError) throw error;
    throw new ClinicalFactError("invalid-fact");
  }
}
