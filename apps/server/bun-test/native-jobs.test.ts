import { afterEach, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { basename, join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { userSessionSchema } from "@pluma/contracts/auth";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { readNativeJob } from "@pluma/projections/jobs";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { prepareNativeJobEvent } from "@pluma/clinical-facts/jobs";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { publishSnapshot } from "@pluma/vault-store";
import { DateTimeString } from "@pluma/contracts/schema";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { AppError } from "@pluma/shared/errors";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
afterEach(async () => {
  const results = await Promise.allSettled(fixtures.splice(0).map((entry) => entry.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});
async function fixture() {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  const response = await (await api.send("/api/session")).json();
  return {
    ...api,
    actor: Schema.decodeUnknownSync(NativeActorSchema)(
      Schema.decodeUnknownSync(userSessionSchema)(response.user),
    ),
  };
}

test("native scoped jobs persist progress, bind retries, sanitize failure text and deny non-administrators", async () => {
  const api = await fixture(),
    requestId = crypto.randomUUID(),
    failedId = crypto.randomUUID();
  const program = Effect.gen(function* () {
    const jobs = yield* NativeJobsService,
      lifecycle = yield* VaultLifecycleService;
    const work = (
      report: (progress: {
        current: number;
        total: number;
        message: string;
      }) => Effect.Effect<void, unknown>,
    ) =>
      Effect.gen(function* () {
        yield* report({ current: 1, total: 2, message: "Verificando cofre" });
        const snapshot = yield* lifecycle.withVault((vault) =>
          Effect.promise(() => publishSnapshot(vault, api.directory, api.directory)),
        );
        yield* report({ current: 2, total: 2, message: "Cópia verificada" });
        return {
          type: "snapshot" as const,
          artifactId: requestId,
          fileName: basename(snapshot.path),
          sha256: snapshot.sha256,
          checkpoint: snapshot.checkpoint,
        };
      });
    const accepted = yield* jobs.enqueue(
      api.actor,
      "vault.snapshot.create",
      requestId,
      { purpose: "synthetic" },
      work,
    );
    expect(accepted.id).toBe(requestId);
    const duplicate = yield* jobs.enqueue(
      api.actor,
      "vault.snapshot.create",
      requestId,
      { purpose: "synthetic" },
      work,
    );
    expect(duplicate.id).toBe(requestId);
    const completed = yield* jobs.await(api.actor, requestId);
    expect(completed.status).toBe("succeeded");
    expect(completed.progress?.current).toBe(2);
    expect(completed.result?.type).toBe("snapshot");
    expect((yield* jobs.list(api.actor)).filter((job) => job.id === requestId)).toHaveLength(1);
    return yield* jobs.enqueue(
      api.actor,
      "vault.snapshot.create",
      requestId,
      { purpose: "different" },
      work,
    );
  });
  await expect(api.runtime.runPromise(program)).rejects.toThrow("idempotência");

  const failed = await api.runtime.runPromise(
    Effect.gen(function* () {
      const jobs = yield* NativeJobsService;
      yield* jobs.enqueue(api.actor, "vault.snapshot.create", failedId, {}, () =>
        Effect.fail(new Error("SYNTHETIC_SECRET_IN_FAILURE_5a0f")),
      );
      return yield* jobs.await(api.actor, failedId);
    }),
  );
  expect(failed.status).toBe("failed");
  expect(failed.error).toBe("Não foi possível concluir a operação.");
  const domainFailed = await api.runtime.runPromise(
    Effect.gen(function* () {
      const jobs = yield* NativeJobsService;
      const domainFailedId = crypto.randomUUID();
      yield* jobs.enqueue(api.actor, "vault.restore.preflight", domainFailedId, {}, () =>
        Effect.fail(new AppError("A cópia enviada não é válida para restauração.", 422)),
      );
      return yield* jobs.await(api.actor, domainFailedId);
    }),
  );
  expect(domainFailed.status).toBe("failed");
  expect(domainFailed.error).toBe("A cópia enviada não é válida para restauração.");
  expect(JSON.stringify(failed)).not.toContain("SYNTHETIC_SECRET");
  for (const name of readdirSync(api.directory))
    expect(
      readFileSync(join(api.directory, name)).includes(
        Buffer.from("SYNTHETIC_SECRET_IN_FAILURE_5a0f"),
      ),
    ).toBe(false);
  await expect(
    api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* NativeJobsService).list({ ...api.actor, role: "viewer" });
      }),
    ),
  ).rejects.toThrow();
}, 15000);

test("an overdue automatic backup recovers interrupted work on the first scheduler tick after reopen", async () => {
  const api = await fixture(),
    queuedId = crypto.randomUUID(),
    runningId = crypto.randomUUID();
  await api.runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* NativeBackupService).setPolicy(api.actor, {
        enabled: true,
        intervalMinutes: 5,
      });
      yield* (yield* VaultLifecycleService).withVault((vault) =>
        Effect.sync(() => {
          const job = {
            id: queuedId,
            type: "vault.snapshot.create" as const,
            status: "queued" as const,
            createdAt: DateTimeString.make("2020-01-01T00:00:00.000Z"),
            startedAt: null,
            completedAt: null,
            progress: null,
            result: null,
          };
          vault.appendSystem(
            prepareNativeJobEvent(api.actor, "JobQueued.v1", job, "A".repeat(43), null, queuedId),
            nativeVaultReducer,
          );
          const queued = { ...job, id: runningId };
          vault.appendSystem(
            prepareNativeJobEvent(
              api.actor,
              "JobQueued.v1",
              queued,
              "B".repeat(43),
              null,
              runningId,
            ),
            nativeVaultReducer,
          );
          vault.append(
            prepareNativeJobEvent(
              null,
              "JobStarted.v1",
              { ...queued, status: "running", startedAt: queued.createdAt },
              "B".repeat(43),
              readNativeJob(vault, runningId),
              crypto.randomUUID(),
            ),
            nativeVaultReducer,
          );
        }),
      );
    }),
  );
  await api.runtime.dispose();
  const reopened = makeNativeRuntime(join(api.directory, "clinic.plumavault"));
  try {
    const job = await reopened.runPromise(
      Effect.gen(function* () {
        yield* (yield* VaultLifecycleService).unlock(nativeSyntheticPassphrase);
        const scheduled = yield* (yield* NativeBackupService).scheduled;
        if (!scheduled) throw new Error("Overdue snapshot was not scheduled");
        const previous = yield* (yield* VaultLifecycleService).withVault((vault) =>
          Effect.sync(() =>
            [queuedId, runningId].map((id) => readNativeJob(vault, id)?.job.status),
          ),
        );
        expect(previous).toEqual(["cancelled", "cancelled"]);
        return yield* (yield* NativeJobsService).await(api.actor, scheduled.id);
      }),
    );
    expect(job.status).toBe("succeeded");
    expect(job.result?.type).toBe("snapshot");
    expect(job.completedAt).not.toBe(null);
  } finally {
    await reopened.dispose();
  }
}, 15000);
