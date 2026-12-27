import { isClinicalArchive, isRepositoryManifest } from "@pluma/vault-store";
import { UuidString } from "@pluma/contracts/schema";
import { NativeJobSummarySchema } from "@pluma/contracts/vault-jobs";
import type { Context, Hono } from "hono";
import { Cause, Effect, Exit, Schema } from "effect";
import { resolve } from "node:path";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import type { DeltaAuthority } from "@pluma/server-runtime/native-backup";
import type { NativeActor } from "@pluma/contracts/native-patient";
import {
  NativeRestorePreflightInputSchema,
  NativeBackupPolicyInputSchema,
} from "@pluma/contracts/vault-jobs";
import { AppError } from "@pluma/shared/errors";
import { DeltaResolveResultSchema, DeltaVaultStatusSchema } from "@pluma/contracts/vault-delta";
function localHostRequest(c: Context, baseUrl: string): boolean {
  if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseUrl).hostname)) return false;
  const env: unknown = c.env;
  if (
    !env ||
    typeof env !== "object" ||
    !("requestIP" in env) ||
    typeof env.requestIP !== "function"
  )
    return false;
  const address: unknown = env.requestIP(c.req.raw);
  return Boolean(
    address &&
    typeof address === "object" &&
    "address" in address &&
    ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(String(address.address)),
  );
}
export function registerNativeBackupRoutes(
  app: Hono,
  input: {
    runtime: NativeRuntime;
    baseUrl: string;
    managed?: boolean;
    deltaAuthority: (c: Context) => Promise<DeltaAuthority>;
    actor: (c: Context, permission?: "settings:read" | "settings:manage") => Promise<NativeActor>;
  },
): void {
  const run = async <A, E>(
    program: Effect.Effect<A, E, NativeBackupService | NativeJobsService>,
  ): Promise<A> => {
    const result = await input.runtime.runPromiseExit(program);
    if (Exit.isSuccess(result)) return result.value;
    throw Cause.squash(result.cause);
  };
  app.get("/api/jobs", async (c) => {
    const actor = await input.actor(c, "settings:read");
    return c.json({
      jobs: await run(
        Effect.gen(function* () {
          return (yield* (yield* NativeJobsService).list(actor, "vault")).filter(
            Schema.is(NativeJobSummarySchema),
          );
        }),
      ),
    });
  });
  app.get("/api/jobs/:id", async (c) => {
    const actor = await input.actor(c, "settings:read"),
      id = Schema.decodeUnknownSync(UuidString)(c.req.param("id"));
    return c.json({
      job: await run(
        Effect.gen(function* () {
          const job = yield* (yield* NativeJobsService).get(actor, id);
          if (!Schema.is(NativeJobSummarySchema)(job))
            return yield* Effect.fail(new AppError("Job não encontrado.", 404));
          return job;
        }),
      ),
    });
  });
  app.post("/api/vault/snapshots", async (c) => {
    const actor = await input.actor(c),
      body: unknown = await c.req.json();
    const job = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).create(actor, body);
      }),
    );
    return c.json({ jobId: job.id }, 202);
  });
  app.get("/api/vault/snapshots/:id/file", async (c) => {
    const actor = await input.actor(c),
      id = Schema.decodeUnknownSync(UuidString)(c.req.param("id"));
    const artifact = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).artifact(actor, id);
      }),
    );
    if (isClinicalArchive(artifact.path) || isRepositoryManifest(artifact.path))
      throw new AppError(
        "Esta versão usa um repositório compartilhado. Restaure pelo repositório ou crie uma cópia portátil.",
        409,
      );
    return new Response(Bun.file(artifact.path), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="' + artifact.fileName + '"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Content-SHA256": artifact.sha256,
      },
    });
  });
  app.post("/api/vault/restore/uploads", async (c) => {
    const actor = await input.actor(c);
    if (c.req.header("content-type")?.split(";")[0] !== "application/octet-stream")
      throw new AppError("Envie o arquivo como conteúdo binário.", 400);
    const upload = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).upload(actor, c.req.raw.body);
      }),
    );
    return c.json(upload, 201);
  });
  app.delete("/api/vault/restore/transient", async (c) => {
    const actor = await input.actor(c);
    await run(
      Effect.gen(function* () {
        yield* (yield* NativeBackupService).discard(actor);
      }),
    );
    return c.json({ ok: true });
  });
  app.post("/api/vault/restore/preflight", async (c) => {
    const actor = await input.actor(c),
      body = Schema.decodeUnknownSync(NativeRestorePreflightInputSchema, {
        onExcessProperty: "error",
      })(await c.req.json());
    if (body.sourcePath && !localHostRequest(c, input.baseUrl))
      throw new AppError("Caminhos locais só podem ser usados no computador servidor.", 403);
    const job = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).preflight(actor, body);
      }),
    );
    return c.json({ jobId: job.id }, 202);
  });
  app.post("/api/vault/restore/apply", async (c) => {
    const actor = await input.actor(c),
      body: unknown = await c.req.json();
    const job = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).apply(actor, body);
      }),
    );
    return c.json({ jobId: job.id }, 202);
  });
  app.get("/api/vault/deltas/status", async (c) => {
    const authority = await input.deltaAuthority(c);
    const status = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.status(authority)),
    );
    c.header("Cache-Control", "no-store");
    return c.json(Schema.encodeSync(DeltaVaultStatusSchema)(status));
  });
  app.post("/api/vault/deltas/export", async (c) => {
    const authority = await input.deltaAuthority(c);
    const body: unknown = await c.req.json();
    const artifact = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.download(authority, body)),
    );
    return new Response(Bun.file(artifact.path), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="' + artifact.fileName + '"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Content-SHA256": artifact.sha256,
      },
    });
  });
  app.post("/api/vault/deltas/uploads", async (c) => {
    const authority = await input.deltaAuthority(c);
    if (c.req.header("content-type")?.split(";")[0] !== "application/octet-stream")
      throw new AppError("Envie o delta como conteúdo binário.", 400);
    const upload = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.upload(authority, c.req.raw.body)),
    );
    return c.json(upload, 201);
  });
  app.post("/api/vault/deltas/preflight", async (c) => {
    const authority = await input.deltaAuthority(c);
    const body: unknown = await c.req.json();
    const job = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.preflight(authority, body)),
    );
    return c.json({ jobId: job.id }, 202);
  });
  app.post("/api/vault/deltas/apply", async (c) => {
    const authority = await input.deltaAuthority(c);
    const body: unknown = await c.req.json();
    const job = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.apply(authority, body)),
    );
    return c.json({ jobId: job.id }, 202);
  });
  app.get("/api/vault/deltas/jobs/:id", async (c) => {
    const authority = await input.deltaAuthority(c);
    const id = Schema.decodeUnknownSync(UuidString)(c.req.param("id"));
    const job = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.job(authority, id)),
    );
    c.header("Cache-Control", "no-store");
    return c.json({ job });
  });
  app.get("/api/vault/deltas/conflicts/:streamId", async (c) => {
    const authority = await input.deltaAuthority(c);
    const streamId = Schema.decodeUnknownSync(UuidString)(c.req.param("streamId"));
    const review = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.review(authority, streamId)),
    );
    c.header("Cache-Control", "no-store");
    return c.json(review);
  });
  app.post("/api/vault/deltas/conflicts/:streamId/resolve", async (c) => {
    const authority = await input.deltaAuthority(c);
    const streamId = Schema.decodeUnknownSync(UuidString)(c.req.param("streamId"));
    const body: unknown = await c.req.json();
    const resolution = await run(
      Effect.flatMap(NativeBackupService, ({ delta }) => delta.resolve(authority, streamId, body)),
    );
    c.header("Cache-Control", "no-store");
    return c.json(Schema.encodeSync(DeltaResolveResultSchema)(resolution));
  });
  app.delete("/api/vault/deltas/transient", async (c) => {
    const authority = await input.deltaAuthority(c);
    await run(Effect.flatMap(NativeBackupService, ({ delta }) => delta.discard(authority)));
    return c.json({ ok: true });
  });
  app.get("/api/vault/backup-policy", async (c) => {
    const actor = await input.actor(c);
    return c.json({
      policy: await run(
        Effect.gen(function* () {
          return yield* (yield* NativeBackupService).policy(actor);
        }),
      ),
      canUseLocalPaths: !input.managed && localHostRequest(c, input.baseUrl),
      ...(input.managed && { managed: true }),
      pendingReplicas: await run(
        Effect.flatMap(NativeBackupService, (service) => service.replicationStatus(actor)),
      ),
      verificationSummary: await run(
        Effect.flatMap(NativeBackupService, (service) => service.verificationSummary(actor)),
      ),
    });
  });
  app.patch("/api/vault/backup-policy", async (c) => {
    const actor = await input.actor(c),
      body = Schema.decodeUnknownSync(NativeBackupPolicyInputSchema, { onExcessProperty: "error" })(
        await c.req.json(),
      );
    if (
      (body.directory ||
        body.mirrorDirectories !== undefined ||
        body.timestamp !== undefined ||
        body.recoveryRoutine !== undefined) &&
      !localHostRequest(c, input.baseUrl)
    ) {
      const current = await run(
        Effect.gen(function* () {
          return yield* (yield* NativeBackupService).policy(actor);
        }),
      );
      if (
        (body.timestamp !== undefined &&
          JSON.stringify(body.timestamp) !== JSON.stringify(current.timestamp ?? null)) ||
        (body.recoveryRoutine !== undefined &&
          JSON.stringify(body.recoveryRoutine) !==
            JSON.stringify(current.recoveryRoutine ?? null)) ||
        (body.directory && resolve(body.directory) !== resolve(current.directory)) ||
        (body.mirrorDirectories !== undefined &&
          JSON.stringify(body.mirrorDirectories) !==
            JSON.stringify(current.mirrorDirectories ?? []))
      )
        throw new AppError("A pasta deve ser configurada no computador servidor.", 403);
    }
    const policy = await run(
      Effect.gen(function* () {
        return yield* (yield* NativeBackupService).setPolicy(actor, body);
      }),
    );
    return c.json({
      policy,
      canUseLocalPaths: !input.managed && localHostRequest(c, input.baseUrl),
      ...(input.managed && { managed: true }),
      pendingReplicas: await run(
        Effect.flatMap(NativeBackupService, (service) => service.replicationStatus(actor)),
      ),
      verificationSummary: await run(
        Effect.flatMap(NativeBackupService, (service) => service.verificationSummary(actor)),
      ),
    });
  });
}
