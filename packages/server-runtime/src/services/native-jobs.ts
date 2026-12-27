import { Cause, Context, Deferred, Effect, Layer, Queue, type Scope, Stream } from "effect";
import { createHash } from "node:crypto";
import { canonicalBytes } from "@pluma/vault-crypto";
import { QueuedJobResultSchema } from "@pluma/contracts/vault-jobs";
import type {
  QueuedJobResult,
  QueuedJobSummary,
  QueuedJobType,
  NativeJobState,
  NativeJobEventType,
} from "@pluma/contracts/vault-jobs";
import type { JobProgress } from "@pluma/contracts/jobs";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { Schema } from "effect";
import {
  applyNativeJobUpdate,
  isPendingNativeJob,
  nativeJobKinds,
  prepareNativeJobEvent,
  type NativeJobUpdate,
} from "@pluma/clinical-facts/jobs";
import { OpenEncounterConflict } from "@pluma/projections/integrity";
import { ArchiveHoldConflict } from "./archive-hold";
import { readNativeJob, readNativeJobs } from "@pluma/projections/jobs";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { Vault } from "@pluma/vault-store";
import { VaultLifecycleService } from "./vault-lifecycle";
import { EventBusService } from "../events/event-bus";
import { currentVaultActor } from "./native-authority";
import { DateTimeString } from "@pluma/contracts/schema";

export class JobQueueFullError extends AppError {
  constructor() {
    super("Fila de operações cheia.", 429);
  }
}

const persist = (
  vault: Vault,
  actor: NativeActor | null,
  type: NativeJobEventType,
  job: QueuedJobSummary,
  intentHash: string,
): NativeJobState => {
  const previous = readNativeJob(vault, job.id);
  const command = prepareNativeJobEvent(actor, type, job, intentHash, previous, newId());
  if (previous) vault.append(command, nativeVaultReducer);
  else vault.appendSystem(command, nativeVaultReducer);
  const saved = readNativeJob(vault, job.id);
  if (!saved) throw new AppError("Job não encontrado.", 503);
  return saved;
};

const authorize = (vault: Vault, actor: NativeActor, type?: QueuedJobType) => {
  const current = currentVaultActor(vault, actor);
  if (!roleHasPermission(current.role, type ? nativeJobKinds[type].permission : "settings:read"))
    throw new AppError("Permissão insuficiente.", 403);
  return current;
};

export type NativeJobWork = (
  report: (progress: JobProgress) => Effect.Effect<void, unknown>,
) => Effect.Effect<QueuedJobResult, unknown, Scope.Scope>;
interface Task {
  job: QueuedJobSummary;
  readonly vaultId: string;
  readonly intentHash: string;
  run: NativeJobWork | undefined;
  readonly completed: Deferred.Deferred<QueuedJobSummary, unknown>;
}
export interface NativeJobsServiceShape {
  readonly recoverInterrupted: (vault: Vault) => NativeJobState[];
  readonly enqueue: (
    actor: NativeActor,
    type: QueuedJobType,
    requestId: string,
    intent: unknown,
    run: NativeJobWork,
  ) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly list: (
    actor: NativeActor,
    scope?: "vault",
  ) => Effect.Effect<QueuedJobSummary[], unknown>;
  readonly get: (actor: NativeActor, id: string) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly await: (actor: NativeActor, id: string) => Effect.Effect<QueuedJobSummary, unknown>;
  readonly activeCount: Effect.Effect<number>;
}
export class NativeJobsService extends Context.Service<NativeJobsService, NativeJobsServiceShape>()(
  "@pluma/NativeJobsService",
) {}
export const NativeJobsLive = Layer.effect(
  NativeJobsService,
  Effect.gen(function* () {
    const lifecycle = yield* VaultLifecycleService,
      events = yield* EventBusService;
    const queue = yield* Queue.dropping<Task>(8);
    const active = new Map<string, Task>();

    const recoverInterrupted = (vault: Vault) =>
      vault.transaction(() =>
        readNativeJobs(vault).map((state) => {
          if (
            !isPendingNativeJob(state.job) ||
            active.has(state.job.id) ||
            vault.factDeviceId(state.revision.factId) !== vault.deviceId
          )
            return state;
          return persist(
            vault,
            null,
            "JobCancelled.v1",
            applyNativeJobUpdate(state.job, {
              type: "JobCancelled.v1",
              completedAt: jobTime(),
              error: "Job interrompido pelo encerramento do servidor.",
            }),
            state.intentHash,
          );
        }),
      );
    const access = <A>(actor: NativeActor, work: (vault: Vault) => A) =>
      lifecycle.withVault((vault) =>
        Effect.try({
          try: () =>
            vault.transaction(() => {
              authorize(vault, actor);
              recoverInterrupted(vault);
              return work(vault);
            }),
          catch: (error) => error,
        }),
      );
    const update = (task: Task, change: NativeJobUpdate) =>
      lifecycle.withVault((vault) =>
        Effect.try({
          try: () =>
            vault.transaction(() => {
              if (change.type === "JobStarted.v1" && vault.vaultId !== task.vaultId)
                throw new AppError("O cofre ativo mudou.", 409);
              const current = readNativeJob(vault, task.job.id);
              if (
                !current &&
                !(
                  change.type === "JobSucceeded.v1" &&
                  task.job.type === "vault.restore.apply" &&
                  change.result?.type === "restore"
                )
              )
                throw new AppError("Job não encontrado após troca de cofre.", 409);
              const next = applyNativeJobUpdate(current?.job ?? task.job, change);
              const state = persist(
                vault,
                null,
                current ? change.type : "JobRecoveredAfterRestore.v1",
                next,
                task.intentHash,
              );
              task.job = state.job;
              return state.job;
            }),
          catch: (error) => error,
        }),
      );
    const runOne = (task: Task) =>
      Effect.gen(function* () {
        yield* update(task, {
          type: "JobStarted.v1",
          startedAt: jobTime(),
        });
        const report = (progress: JobProgress) =>
          Effect.gen(function* () {
            const job = yield* update(task, { type: "JobProgressed.v1", progress });
            if (nativeJobKinds[job.type].scope === "vault")
              yield* events.publish({ type: "job.progress", jobId: job.id, progress });
          });
        const run = task.run;
        if (!run) return yield* Effect.fail(new AppError("Job indisponível.", 503));
        const result = yield* run(report);
        const parsed = yield* Effect.try({
          try: () =>
            Schema.decodeUnknownSync(QueuedJobResultSchema, { onExcessProperty: "error" })(result),
          catch: (error) => error,
        });
        const completed = yield* update(task, {
          type: "JobSucceeded.v1",
          completedAt: jobTime(),
          result: parsed,
        });
        if (nativeJobKinds[completed.type].scope === "vault")
          yield* events.publish({
            type: "job.completed",
            jobId: completed.id,
            result: completed.result,
          });
        yield* Deferred.succeed(task.completed, completed);
        return undefined;
      }).pipe(
        Effect.scoped,
        Effect.catchCause((cause) =>
          Effect.uninterruptible(
            Effect.gen(function* () {
              const cancelled = Cause.hasInterruptsOnly(cause);
              const error = Cause.squash(cause);
              const failed = yield* update(task, {
                type: cancelled ? "JobCancelled.v1" : "JobFailed.v1",
                completedAt: jobTime(),
                error: cancelled
                  ? "Job cancelado no encerramento do servidor."
                  : error instanceof OpenEncounterConflict ||
                      error instanceof ArchiveHoldConflict ||
                      error instanceof AppError
                    ? error.message
                    : "Não foi possível concluir a operação.",
              });
              if (!cancelled && nativeJobKinds[failed.type].scope === "vault")
                yield* events.publish({
                  type: "job.failed",
                  jobId: failed.id,
                  error: { code: "JOB_FAILED", message: failed.error ?? "Operação recusada." },
                });
              yield* Deferred.succeed(task.completed, failed);
            }),
          ).pipe(Effect.catchCause((failure) => Deferred.failCause(task.completed, failure))),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            task.run = undefined;
            active.delete(task.job.id);
          }),
        ),
      );
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        const pending = yield* Queue.clear(queue);
        for (const task of pending) {
          task.run = undefined;
          yield* Deferred.fail(task.completed, new AppError("Servidor encerrado.", 503));
        }
        active.clear();
        yield* Queue.shutdown(queue);
      }),
    );
    yield* Effect.forkScoped(Stream.runForEach(Stream.fromQueue(queue), runOne));
    const get = (actor: NativeActor, id: string) =>
      access(actor, (vault) => {
        const job = readNativeJob(vault, id);
        if (!job) throw new AppError("Job não encontrado.", 404);
        return job.job;
      });
    return {
      recoverInterrupted,
      enqueue: (actor, type, requestId, intent, run) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const bytes = canonicalBytes({ type, actorId: actor.id, intent });
            let intentHash: string;
            try {
              intentHash = createHash("sha256").update(bytes).digest("base64url");
            } finally {
              bytes.fill(0);
            }
            const completed = yield* Deferred.make<QueuedJobSummary, unknown>();
            let created: Task | undefined;
            const job = yield* access(actor, (vault) => {
              authorize(vault, actor, type);
              const previous = readNativeJob(vault, requestId);
              if (previous) {
                if (previous.intentHash !== intentHash || previous.job.type !== type)
                  throw new AppError(
                    "Chave de idempotência já utilizada para outra operação.",
                    409,
                  );
                return previous.job;
              }
              if (vault.readRequest(requestId))
                throw new AppError("Chave de idempotência já utilizada.", 409);
              const value: QueuedJobSummary = {
                id: requestId,
                type,
                status: "queued",
                createdAt: jobTime(),
                startedAt: null,
                completedAt: null,
                progress: null,
                result: null,
              };
              const command = prepareNativeJobEvent(
                authorize(vault, actor, type),
                "JobQueued.v1",
                value,
                intentHash,
                null,
                requestId,
              );
              vault.appendSystem(command, nativeVaultReducer);
              created = { job: value, vaultId: vault.vaultId, intentHash, completed, run };
              active.set(value.id, created);
              return value;
            });
            if (!created) return job;
            if (!(yield* Queue.offer(queue, created))) {
              yield* update(created, {
                type: "JobCancelled.v1",
                completedAt: jobTime(),
                error: "Fila de operações cheia.",
              });
              active.delete(job.id);
              created.run = undefined;
              return yield* Effect.fail(new JobQueueFullError());
            }
            if (nativeJobKinds[type].scope === "vault")
              yield* events.publish({ type: "job.created", job });
            return job;
          }),
        ),
      list: (actor, scope) =>
        access(actor, (vault) =>
          readNativeJobs(vault)
            .filter(({ job }) => !scope || nativeJobKinds[job.type].scope === scope)
            .slice(0, 100)
            .map((state) => state.job),
        ),
      get,
      await: (actor, id) =>
        Effect.gen(function* () {
          const job = yield* get(actor, id);
          if (!isPendingNativeJob(job)) return job;
          const task = active.get(id);
          if (!task) throw new AppError("Job indisponível.", 409);
          return yield* Deferred.await(task.completed);
        }),
      activeCount: Effect.sync(() => active.size),
    } satisfies NativeJobsServiceShape;
  }),
);
function jobTime() {
  return Schema.decodeUnknownSync(DateTimeString)(new Date().toISOString());
}
