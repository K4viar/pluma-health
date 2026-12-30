import { plaintextChartExportQuerySchema } from "@pluma/contracts/chart-export";
import {
  assistantDocumentAssistInputSchema,
  assistantDocumentAssistOutputSchema,
  assistantThreadSchema,
  assistantSnapshotSchema,
  assistantSendResultSchema,
  patientOverviewRequestSchema,
  patientOverviewResponseSchema,
  createAssistantThreadInputSchema,
  sendAssistantMessageInputSchema,
  updateAssistantThreadInputSchema,
} from "@pluma/contracts/ai/assistant";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { Permission } from "@pluma/contracts/permissions";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import { UuidString } from "@pluma/contracts/schema";
import { ClinicalRequestSession } from "@pluma/server-runtime/native-clinical";
import type { VaultSession } from "./native-encounter-routes";
import {
  ClinicalAssistantService,
  type ClinicalAssistantStreamSource,
} from "@pluma/server-runtime/clinical-assistant";
import type { NativeRuntime } from "@pluma/server-runtime/native-runtime";
import { AppError } from "@pluma/shared/errors";
import { Cause, Effect, Exit, Schema, Struct } from "effect";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";

const threads = "/api/assistant/threads";
const thread = threads + "/:id";
const id = (c: Context) => Schema.decodeUnknownSync(UuidString)(c.req.param("id"));
const threadQuery = Schema.Struct({
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  patientId: Schema.optional(UuidString),
  consultationId: Schema.optional(UuidString),
  trashed: Schema.optional(Schema.Literal("true")),
});
const body = async <A>(c: Context, schema: Schema.Decoder<A>) =>
  Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(await c.req.json());

function streamError(error: unknown) {
  return error instanceof AppError ||
    error instanceof ZdrPolicyViolationError ||
    (error instanceof Error && "_tag" in error && error._tag === "AiPipelineError")
    ? error.message
    : "Não foi possível concluir esta geração.";
}

export function registerNativeAssistantRoutes(
  app: Hono,
  input: {
    runtime: NativeRuntime;
    actor: (c: Context, permission: Permission) => Promise<NativeActor>;
    session: (headers: Headers) => Promise<VaultSession | null>;
  },
) {
  const run = async <A, E>(
    c: Context,
    signal: AbortSignal,
    work: Effect.Effect<A, E, ClinicalAssistantService>,
  ) => {
    const session = await input.session(c.req.raw.headers);
    if (!session) throw new AppError("Autenticação necessária.", 401);
    const result = await input.runtime.runPromiseExit(
      Effect.provideService(work, ClinicalRequestSession, session.sessionId),
      { signal },
    );
    if (Exit.isFailure(result)) throw Cause.squash(result.cause);
    return result.value;
  };
  const respond = async <A, I, E>(
    c: Context,
    schema: Schema.Codec<A, I>,
    work: Effect.Effect<A, E, ClinicalAssistantService>,
    status: 200 | 201 = 200,
  ) => {
    const result = await run(c, c.req.raw.signal, work);
    return c.json(Schema.encodeSync(schema)(result), status);
  };
  const auth = (c: Context) => input.actor(c, "clinical:write");

  app.post("/api/exports/patients/:id/anonymized-case", async (c) => {
    const actor = await auth(c);
    await body(c, plaintextChartExportQuerySchema.mapFields(Struct.pick(["confirmation"])));
    const patientId = id(c);
    const result = await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (service) => service.exportCase(actor, patientId)),
    );
    await auth(c);
    c.header("Cache-Control", "no-store");
    return c.json(result);
  });

  app.get("/api/assistant/patients/:id/overview-version", async (c) => {
    const actor = await auth(c);
    const version = await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (s) => s.overviewVersion(actor, id(c))),
    );
    await auth(c);
    c.header("Cache-Control", "no-store");
    return c.json(version);
  });
  app.post("/api/assistant/patients/:id/overview-summary", async (c) => {
    const actor = await auth(c);
    const patientId = id(c);
    const { knownSnapshot } = c.req.raw.body ? await body(c, patientOverviewRequestSchema) : {};
    const result = await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.summarizePatient(actor, patientId, c.req.raw.signal, knownSnapshot),
      ),
    );
    await auth(c);
    c.header("Cache-Control", "no-store");
    return c.json(Schema.encodeSync(patientOverviewResponseSchema)(result));
  });

  app.get(threads, async (c) => {
    const actor = await auth(c);
    const { trashed, ...query } = Schema.decodeUnknownSync(threadQuery)(c.req.query());
    return respond(
      c,
      Schema.Array(assistantThreadSchema),
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.listThreads(actor, { ...query, trashed: trashed === "true" }),
      ),
    );
  });
  app.post(threads, async (c) => {
    const actor = await auth(c);
    const command = await body(c, createAssistantThreadInputSchema);
    return respond(
      c,
      assistantSnapshotSchema,
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.createThread(actor, command, c.req.query("revision") === "1"),
      ),
      201,
    );
  });
  app.get(thread, async (c) => {
    const actor = await auth(c);
    return respond(
      c,
      assistantSnapshotSchema,
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.getThread(actor, id(c), c.req.query("revision") === "1"),
      ),
    );
  });
  app.patch(thread, async (c) => {
    const actor = await auth(c);
    const { title } = await body(c, updateAssistantThreadInputSchema);
    return respond(
      c,
      assistantThreadSchema,
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.renameThread(actor, id(c), title),
      ),
    );
  });
  app.delete(thread, async (c) => {
    const actor = await auth(c);
    await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (service) => service.trashThread(actor, id(c))),
    );
    return c.json({ trashed: true });
  });
  app.post(thread + "/restore", async (c) => {
    const actor = await auth(c);
    return respond(
      c,
      assistantThreadSchema,
      Effect.flatMap(ClinicalAssistantService, (service) => service.restoreThread(actor, id(c))),
    );
  });
  app.post(thread + "/cancel", async (c) => {
    const actor = await auth(c);
    const result = await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (service) => service.cancelGeneration(actor, id(c))),
    );
    return c.json(result);
  });
  app.post(thread + "/messages", async (c) => {
    const actor = await auth(c);
    const threadId = id(c);
    const command = await body(c, sendAssistantMessageInputSchema);
    const receipt = c.req.query("result") === "turn-v1";
    const base = c.req.query("baseRevision");
    const baseRevision = receipt && base ? Schema.decodeUnknownSync(UuidString)(base) : undefined;
    c.header("Cache-Control", "no-store");
    if (
      !c.req
        .header("Accept")
        ?.split(",")
        .some((type) => type.split(";")[0]?.trim() === "text/event-stream")
    ) {
      return respond(
        c,
        assistantSendResultSchema,
        Effect.flatMap(ClinicalAssistantService, (service) =>
          service.sendMessage(actor, threadId, command, { receipt, baseRevision }),
        ),
        201,
      );
    }
    const choiceAt = await run(
      c,
      c.req.raw.signal,
      Effect.flatMap(ClinicalAssistantService, (service) => service.checkThread(actor, threadId)),
    );
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      const closed = new AbortController();
      stream.onAbort(() => closed.abort());
      const signal = AbortSignal.any([c.req.raw.signal, closed.signal]);
      let writes = Promise.resolve();
      let source: ClinicalAssistantStreamSource | undefined;
      let pendingDelta = "";
      let deltaScheduled = false;
      const checkAndWrite = async (event: string, data: unknown) => {
        if (signal.aborted) return;
        if (event === "delta" || event === "done") {
          // A queued SSE write may outlive authorization or the clinical evidence it quotes.
          try {
            if (!source) throw new AppError("Fontes da geração não conferidas.", 409);
            await run(
              c,
              signal,
              Effect.flatMap(ClinicalAssistantService, (service) =>
                service.checkThread(actor, threadId, choiceAt, source),
              ),
            );
          } catch (error) {
            if (!signal.aborted)
              await stream.writeSSE({
                event: "error",
                data: JSON.stringify({ error: streamError(error) }),
              });
            closed.abort();
            return;
          }
        }
        if (!signal.aborted) await stream.writeSSE({ event, data: JSON.stringify(data) });
      };
      const flushDelta = () => {
        deltaScheduled = false;
        const delta = pendingDelta;
        pendingDelta = "";
        if (!delta) return undefined;
        return checkAndWrite("delta", { delta });
      };
      const emitDelta = (delta: string) => {
        if (!delta || signal.aborted) return;
        pendingDelta += delta;
        if (deltaScheduled) return;
        deltaScheduled = true;
        writes = writes.then(flushDelta).catch(() => closed.abort());
      };
      const emit = (event: string, data: unknown) => {
        writes = writes
          .then(async () => {
            if (event === "done") await flushDelta();
            else {
              pendingDelta = "";
              deltaScheduled = false;
            }
            await checkAndWrite(event, data);
            return undefined;
          })
          .catch(() => closed.abort());
      };
      const keepAlive = setInterval(() => {
        writes = writes
          .then(async () => {
            if (!signal.aborted) await stream.write(":\n\n");
            return undefined;
          })
          .catch(() => closed.abort());
      }, 4000);
      try {
        const saved = await run(
          c,
          signal,
          Effect.flatMap(ClinicalAssistantService, (service) =>
            service.sendMessage(actor, threadId, command, {
              signal,
              receipt,
              baseRevision,
              expectedAiChoiceAt: choiceAt,
              onSource: (receiptSource) => {
                source = receiptSource;
              },
              onDelta: emitDelta,
            }),
          ),
        );
        emit("done", Schema.encodeSync(assistantSendResultSchema)(saved));
      } catch (error) {
        emit("error", { error: streamError(error) });
      } finally {
        clearInterval(keepAlive);
      }
      await writes;
    });
  });
  app.post("/api/assistant/improve-document", async (c) => {
    const actor = await auth(c);
    const command = await body(c, assistantDocumentAssistInputSchema);
    return respond(
      c,
      assistantDocumentAssistOutputSchema,
      Effect.flatMap(ClinicalAssistantService, (service) =>
        service.improveDocument(actor, command),
      ),
    );
  });
}
