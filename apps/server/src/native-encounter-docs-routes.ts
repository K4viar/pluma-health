import { Schema } from "effect";
import type { Context, Hono } from "hono";
import { idSchema } from "@pluma/contracts/shared";
import { globalEncounterListQuerySchema } from "@pluma/contracts/clinical/encounter-documents";
import { AppError } from "@pluma/shared/errors";
import type { NativeClinicalRunner } from "./native-clinical-routes";

const decodeId = Schema.decodeUnknownSync(idSchema);
const decodeQuery = Schema.decodeUnknownSync(globalEncounterListQuerySchema);
const decodeReason = Schema.decodeUnknownSync(
  Schema.Struct({
    reason: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
  }),
);

async function trashReason(c: Context) {
  const text = await c.req.text();
  if (!text) return undefined;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError("Motivo inválido.", 400);
  }
  return decodeReason(body).reason;
}

export function registerNativeEncounterDocRoutes(app: Hono, run: NativeClinicalRunner): void {
  app.get("/api/encounters", async (c) => {
    const params = c.req.queries();
    if (Object.values(params).some((values) => values.length !== 1))
      throw new AppError("Consulta inválida.", 400);
    return c.json({
      encounters: await run(c, "records:read", (r) =>
        r.encounterDocuments.listGlobalEncounters(
          decodeQuery(c.req.query()),
          c.req.query("trashed") === "1",
        ),
      ),
    });
  });
  app.delete("/api/consultations/:id", async (c) => {
    const reason = await trashReason(c);
    return c.json({
      consultation: await run(c, "clinical:write", (r) =>
        r.encounterDocuments.trashEncounter(decodeId(c.req.param("id")), reason),
      ),
    });
  });
  app.post("/api/consultations/:id/restore", async (c) =>
    c.json({
      consultation: await run(c, "clinical:write", (r) =>
        r.encounterDocuments.restoreEncounter(decodeId(c.req.param("id"))),
      ),
    }),
  );

  const documents = "/api/encounters/:id/documents";
  app.get(documents, async (c) =>
    c.json({
      documents: await run(c, "records:read", (r) =>
        r.encounterDocuments.listDocuments(
          decodeId(c.req.param("id")),
          c.req.query("trashed") === "1",
        ),
      ),
    }),
  );
  app.post(documents, async (c) => {
    const input: unknown = await c.req.json();
    return c.json(
      {
        document: await run(c, "clinical:write", (r) =>
          r.encounterDocuments.createDocument(decodeId(c.req.param("id")), input),
        ),
      },
      201,
    );
  });
  app.patch(`${documents}/:docId`, async (c) => {
    const input: unknown = await c.req.json();
    return c.json({
      document: await run(c, "clinical:write", (r) =>
        r.encounterDocuments.updateDocument(
          decodeId(c.req.param("docId")),
          input,
          decodeId(c.req.param("id")),
        ),
      ),
    });
  });
  app.delete(`${documents}/:docId`, async (c) => {
    const reason = await trashReason(c);
    return c.json({
      document: await run(c, "clinical:write", (r) =>
        r.encounterDocuments.trashDocument(
          decodeId(c.req.param("docId")),
          reason,
          decodeId(c.req.param("id")),
        ),
      ),
    });
  });
  app.post(`${documents}/:docId/restore`, async (c) =>
    c.json({
      document: await run(c, "clinical:write", (r) =>
        r.encounterDocuments.restoreDocument(
          decodeId(c.req.param("docId")),
          decodeId(c.req.param("id")),
        ),
      ),
    }),
  );

  app.get("/api/letterheads", async (c) => {
    if (c.req.query("view") === "review")
      return c.json({
        letterheads: await run(c, "records:read", (r) => r.letterheads.listReviewLayouts()),
      });
    return c.json({ letterheads: await run(c, "records:read", (r) => r.letterheads.list()) });
  });
  app.get("/api/letterheads/:id", async (c) =>
    c.json({
      letterhead: await run(c, "records:read", (r) =>
        r.letterheads.get(decodeId(c.req.param("id"))),
      ),
    }),
  );
  app.post("/api/letterheads", async (c) => {
    const input: unknown = await c.req.json();
    return c.json(
      { letterhead: await run(c, "clinical:write", (r) => r.letterheads.create(input)) },
      201,
    );
  });
  app.patch("/api/letterheads/:id", async (c) => {
    const input: unknown = await c.req.json();
    return c.json({
      letterhead: await run(c, "clinical:write", (r) =>
        r.letterheads.update(decodeId(c.req.param("id")), input),
      ),
    });
  });
  app.delete("/api/letterheads/:id", async (c) => {
    await run(c, "clinical:write", (r) => r.letterheads.remove(decodeId(c.req.param("id"))));
    return c.json({ ok: true });
  });
}
