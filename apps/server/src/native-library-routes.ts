import { Schema } from "effect";
import type { Context, Hono } from "hono";
import { idSchema } from "@pluma/contracts/shared";
import {
  clinicalLibraryItemKindSchema,
  libraryScopeSchema,
} from "@pluma/contracts/clinical/library";
import type { NativeClinicalRunner } from "./native-clinical-routes";

const base = "/api/library";
const short = Schema.String.check(Schema.isMaxLength(200));
const searchSchema = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  limit: Schema.optional(
    Schema.Finite.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 20 })),
  ),
});
const sort = Schema.Literals(["recent", "most-used"]);
const flag = Schema.Literals(["true", "false"]);
const listFields = {
  search: Schema.optional(short),
  sort: Schema.optional(sort),
  trashed: Schema.optional(flag),
};
const templateQuerySchema = Schema.Struct({
  ...listFields,
  category: Schema.optional(short),
  specialty: Schema.optional(short),
  favorites: Schema.optional(flag),
});
const promptQuerySchema = Schema.Struct({
  ...listFields,
  scope: Schema.optional(Schema.Union([Schema.Literal("all"), libraryScopeSchema])),
});
const reasonSchema = Schema.Struct({
  reason: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500))),
});
const clinicalReviewQuerySchema = Schema.Struct({
  itemKind: Schema.optional(clinicalLibraryItemKindSchema),
  itemId: Schema.optional(short),
  itemVersion: Schema.optional(short),
});

const id = (c: Context) => Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
const reason = async (c: Context) => {
  const raw = await c.req.text();
  return raw ? Schema.decodeUnknownSync(reasonSchema)(JSON.parse(raw)).reason : undefined;
};

export function registerNativeLibraryRoutes(app: Hono, run: NativeClinicalRunner): void {
  app.get(`${base}/summary`, async (c) =>
    c.json(
      await run(c, "records:read", ({ library, letterheads, context }) => {
        const templates = library.listTemplates();
        const headers = letterheads.list();
        return {
          templates: templates.length,
          defaultTemplate: templates.find((item) => item.isDefault)?.title ?? null,
          letterheads: headers.length,
          defaultLetterhead:
            (
              headers.find((item) => item.isDefault && item.ownerUserId === context.actor.id) ??
              headers.find((item) => item.isDefault)
            )?.name ?? null,
          prompts: library.listPrompts().length,
          memories: library.listMemories().length,
          knowledge: library.listKnowledge().length,
        };
      }),
    ),
  );

  app.get(`${base}/templates`, async (c) =>
    c.json({
      templates: await run(c, "records:read", ({ library }) => {
        const { favorites, trashed, ...query } = Schema.decodeUnknownSync(templateQuerySchema)(
          c.req.query(),
        );
        return library.listTemplates({
          ...query,
          favorites: favorites === "true",
          trashed: trashed === "true",
        });
      }),
    }),
  );
  app.get(`${base}/templates/:id`, async (c) =>
    c.json({ template: await run(c, "records:read", ({ library }) => library.getTemplate(id(c))) }),
  );
  app.post(`${base}/templates/:id/use`, async (c) =>
    c.json({
      template: await run(c, "clinical:write", ({ library }) => library.recordTemplateUse(id(c))),
    }),
  );
  app.post(`${base}/templates`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { template: await run(c, "clinical:write", ({ library }) => library.createTemplate(body)) },
      201,
    );
  });
  app.patch(`${base}/templates/:id`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      template: await run(c, "clinical:write", ({ library }) =>
        library.updateTemplate(id(c), body),
      ),
    });
  });
  app.delete(`${base}/templates/:id`, async (c) => {
    const note = await reason(c);
    await run(c, "clinical:write", ({ library }) => library.trashTemplate(id(c), note));
    return c.json({ ok: true });
  });
  app.post(`${base}/templates/:id/restore`, async (c) =>
    c.json({
      template: await run(c, "clinical:write", ({ library }) => library.restoreTemplate(id(c))),
    }),
  );

  app.get(`${base}/prompts`, async (c) =>
    c.json({
      prompts: await run(c, "records:read", ({ library }) => {
        const { trashed, ...query } = Schema.decodeUnknownSync(promptQuerySchema)(c.req.query());
        return library.listPrompts({ ...query, trashed: trashed === "true" });
      }),
    }),
  );
  app.get(`${base}/prompts/:id`, async (c) =>
    c.json({ prompt: await run(c, "records:read", ({ library }) => library.getPrompt(id(c))) }),
  );
  app.post(`${base}/prompts`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { prompt: await run(c, "clinical:write", ({ library }) => library.createPrompt(body)) },
      201,
    );
  });
  app.patch(`${base}/prompts/:id`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      prompt: await run(c, "clinical:write", ({ library }) => library.updatePrompt(id(c), body)),
    });
  });
  app.delete(`${base}/prompts/:id`, async (c) => {
    const note = await reason(c);
    await run(c, "clinical:write", ({ library }) => library.trashPrompt(id(c), note));
    return c.json({ ok: true });
  });
  app.post(`${base}/prompts/:id/restore`, async (c) =>
    c.json({
      prompt: await run(c, "clinical:write", ({ library }) => library.restorePrompt(id(c))),
    }),
  );

  app.get(`${base}/memories`, async (c) =>
    c.json({ memories: await run(c, "records:read", ({ library }) => library.listMemories()) }),
  );
  app.post(`${base}/memories`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { memory: await run(c, "clinical:write", ({ library }) => library.createMemory(body)) },
      201,
    );
  });
  app.patch(`${base}/memories/:id`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      memory: await run(c, "clinical:write", ({ library }) => library.updateMemory(id(c), body)),
    });
  });
  app.delete(`${base}/memories/:id`, async (c) => {
    await run(c, "clinical:write", ({ library }) => library.deleteMemory(id(c)));
    return c.json({ ok: true });
  });

  app.get(`${base}/knowledge`, async (c) =>
    c.json({
      documents: await run(c, "records:read", ({ library }) =>
        library.listKnowledge().map(({ contentText, ...document }) => document),
      ),
    }),
  );
  app.get(`${base}/knowledge/:id`, async (c) =>
    c.json({
      document: await run(c, "records:read", ({ library }) => library.getKnowledge(id(c))),
    }),
  );
  app.post(`${base}/knowledge`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { document: await run(c, "clinical:write", ({ library }) => library.createKnowledge(body)) },
      201,
    );
  });
  app.delete(`${base}/knowledge/:id`, async (c) => {
    await run(c, "clinical:write", ({ library }) => library.deleteKnowledge(id(c)));
    return c.json({ ok: true });
  });
  app.post(`${base}/knowledge/search`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      hits: await run(c, "records:read", ({ library }) => {
        const input = Schema.decodeUnknownSync(searchSchema)(body);
        return library.searchKnowledge(input.query, input.limit);
      }),
    });
  });

  app.get(`${base}/clinical-reviews`, async (c) =>
    c.json({
      reviews: await run(c, "records:read", ({ library }) => {
        const query = Schema.decodeUnknownSync(clinicalReviewQuerySchema)(c.req.query());
        return library.listClinicalLibraryReviews(query);
      }),
    }),
  );
  app.post(`${base}/clinical-reviews`, async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      {
        review: await run(c, "clinical:write", ({ library }) =>
          library.recordClinicalLibraryReview(body),
        ),
      },
      201,
    );
  });
}
