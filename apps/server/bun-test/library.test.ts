import { expect, test } from "bun:test";
import { Schema } from "effect";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  assistantMemorySchema,
  documentTemplateSchema,
  knowledgeSearchHitSchema,
  savedPromptSchema,
} from "@pluma/contracts/clinical/library";
import { hasClinicalTemplatePolicy } from "@pluma/shared/rich-text";
import { createNativeHttpFixture } from "./native-http-helpers";

const library = "/api/library";
// These multi-user integration tests create an encrypted vault and perform real
// Argon2id account creation and sign-ins. Allow for contention on parallel CI runners.
const multiUserIntegrationTimeoutMs = 15_000;
const templateOutput = Schema.Struct({ template: documentTemplateSchema });
const templatesOutput = Schema.Struct({ templates: Schema.Array(documentTemplateSchema) });
const promptOutput = Schema.Struct({ prompt: savedPromptSchema });
const memoryOutput = Schema.Struct({ memory: assistantMemorySchema });
const contentJson = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Avaliação" }] },
  ],
};

async function decode<A, I>(schema: Schema.Codec<A, I>, response: Response, status = 200) {
  expect(response.status).toBe(status);
  return Schema.decodeUnknownSync(schema)(await response.json());
}

async function session(
  send: Awaited<ReturnType<typeof createNativeHttpFixture>>["send"],
  role: "viewer" | "clinician",
) {
  const account = {
    name: `Conta sintética ${role}`,
    email: `${role}-library@example.invalid`,
    password: "SYNTHETIC_LIBRARY_ACCOUNT_f55a",
    role,
  };
  expect((await send("/api/users", "POST", account)).status).toBe(201);
  const login = await send(
    "/api/auth/sign-in/password",
    "POST",
    { email: account.email, password: account.password },
    "",
  );
  expect(login.status).toBe(200);
  return login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

test("library merges builtins and custom templates, persists private preferences, and restores trash", async () => {
  const { send, close } = await createNativeHttpFixture();
  try {
    const soap = "6c1a1000-0000-4000-8000-000000000001";
    const legacy = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ] as const;
    const { templates } = await decode(templatesOutput, await send(`${library}/templates`));
    expect(templates.length).toBeGreaterThanOrEqual(25);
    expect(new Set(templates.map((item) => item.id)).size).toBe(templates.length);
    expect(templates.map((item) => item.id)).toEqual(expect.arrayContaining(legacy));

    await decode(
      templateOutput,
      await send(`${library}/templates/${soap}`, "PATCH", {
        isDefault: true,
        isFavorite: true,
        usageCount: 5,
      }),
    );
    const { template: custom } = await decode(
      templateOutput,
      await send(`${library}/templates`, "POST", {
        title: "Protocolo próprio",
        contentJson,
        isDefault: true,
      }),
      201,
    );
    const current = (
      await decode(templatesOutput, await send(`${library}/templates?sort=most-used`))
    ).templates;
    expect(current[0]).toMatchObject({
      id: soap,
      isFavorite: true,
      isDefault: false,
      usageCount: 5,
    });
    expect(current.filter((item) => item.isDefault).map((item) => item.id)).toEqual([custom.id]);
    expect(
      (
        await decode(templatesOutput, await send(`${library}/templates?favorites=true`))
      ).templates.map((item) => item.id),
    ).toEqual([soap]);
    expect(
      (
        await decode(templatesOutput, await send(`${library}/templates?search=protocolo%20proprio`))
      ).templates.map((item) => item.id),
    ).toEqual([custom.id]);
    const clinician = await session(send, "clinician");
    const isolated = (
      await decode(templatesOutput, await send(`${library}/templates`, "GET", undefined, clinician))
    ).templates;
    expect(isolated.find((item) => item.id === soap)).toMatchObject({
      isFavorite: false,
      usageCount: 0,
    });
    expect(isolated.some((item) => item.id === custom.id)).toBe(false);

    const target = `${library}/templates/${legacy[0]}`;
    expect((await send(target, "DELETE")).status).toBe(200);
    expect((await send(target)).status).toBe(404);
    expect((await send(target, "GET", undefined, clinician)).status).toBe(200);
    expect(
      (
        await decode(templatesOutput, await send(`${library}/templates?trashed=true`))
      ).templates.map((item) => item.id),
    ).toEqual([legacy[0]]);
    const { items } = await (await send("/api/trash?entityType=documentTemplate")).json();
    expect(items).toHaveLength(1);
    expect(
      (
        await send("/api/trash/restore", "POST", {
          entityType: "documentTemplate",
          entityId: items[0].entityId,
        })
      ).status,
    ).toBe(200);
    expect((await send(target, "DELETE")).status).toBe(200);
    expect((await send(`${target}/restore`, "POST")).status).toBe(200);
    expect((await send(target)).status).toBe(200);

    const shared = `${library}/templates/${custom.id}`;
    expect(
      (await send(shared, "PATCH", { scope: "organization", isFavorite: true, usageCount: 7 }))
        .status,
    ).toBe(200);
    expect((await send(shared, "DELETE")).status).toBe(200);
    expect((await send(`${shared}/restore`, "POST")).status).toBe(200);
    const colleague = await decode(templateOutput, await send(shared, "GET", undefined, clinician));
    expect(colleague.template).toMatchObject({
      isDefault: false,
      isFavorite: false,
      usageCount: 0,
    });
  } finally {
    await close();
  }
});

test(
  "recording template use requires clinical write permission and counts per user",
  async () => {
    const { send, close } = await createNativeHttpFixture();
    try {
      const viewer = await session(send, "viewer");
      const clinician = await session(send, "clinician");
      const id = "6c1a1000-0000-4000-8000-000000000001";
      const path = `${library}/templates/${id}`;
      expect((await send(`${path}/use`, "POST", undefined, viewer)).status).toBe(403);
      for (const usageCount of [1, 2]) {
        const { template } = await decode(
          templateOutput,
          await send(`${path}/use`, "POST", undefined, clinician),
        );
        expect(template).toMatchObject({ id, usageCount });
      }
      expect(
        (await decode(templateOutput, await send(path, "GET", undefined, clinician))).template
          .usageCount,
      ).toBe(2);
      expect((await decode(templateOutput, await send(path))).template.usageCount).toBe(0);
    } finally {
      await close();
    }
  },
  multiUserIntegrationTimeoutMs,
);

test("starting a consultation uses the default only when templateId is omitted", async () => {
  const { send, patient, close } = await createNativeHttpFixture();
  try {
    const createTemplate = async (title: string, isDefault: boolean) =>
      (
        await decode(
          templateOutput,
          await send(`${library}/templates`, "POST", { title, contentJson, isDefault }),
          201,
        )
      ).template;
    const defaultTemplate = await createTemplate("Modelo padrão", true);
    const explicitTemplate = await createTemplate("Modelo alternativo", false);
    const defaultPatient = await patient();
    const blankPatient = await patient("52998224725");
    const explicitPatient = await patient("11144477735");
    const start = async (patientId: string, templateId?: string | null) =>
      (
        await decode(
          consultationOutputSchema,
          await send("/api/consultations/start", "POST", { patientId, templateId }),
          201,
        )
      ).consultation;

    const automatic = await start(defaultPatient.id);
    expect(automatic).toMatchObject({
      templateId: defaultTemplate.id,
      richTextContentJson: contentJson,
    });
    expect((await start(defaultPatient.id)).id).toBe(automatic.id);
    expect(await start(blankPatient.id, null)).toMatchObject({
      templateId: null,
      richTextContentJson: { type: "doc", content: [{ type: "paragraph" }] },
    });
    expect(await start(explicitPatient.id, explicitTemplate.id)).toMatchObject({
      templateId: explicitTemplate.id,
      richTextContentJson: contentJson,
    });

    for (const { id } of [defaultTemplate, explicitTemplate]) {
      const { template } = await decode(templateOutput, await send(`${library}/templates/${id}`));
      expect(template.usageCount).toBe(1);
    }

    const semanticContent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Nega alergias." }] },
        {
          type: "paragraph",
          content: [
            {
              type: "clinicalTemplateField",
              attrs: {
                id: "12345678-1234-4123-8123-123456789012",
                label: "HDA",
                instruction: "Descreva sintomas relatados.",
              },
            },
          ],
        },
      ],
    };
    const { template: createdSemantic } = await decode(
      templateOutput,
      await send(`${library}/templates`, "POST", {
        title: "Modelo semântico sem flag no cliente",
        contentJson: semanticContent,
      }),
      201,
    );
    expect(hasClinicalTemplatePolicy(createdSemantic.contentJson)).toBe(true);
    const { template: updatedSemantic } = await decode(
      templateOutput,
      await send(`${library}/templates/${explicitTemplate.id}`, "PATCH", {
        contentJson: semanticContent,
      }),
    );
    expect(hasClinicalTemplatePolicy(updatedSemantic.contentJson)).toBe(true);
  } finally {
    await close();
  }
});

test(
  "saved prompts and memories enforce permissions, sharing and tombstones",
  async () => {
    const { send, close } = await createNativeHttpFixture();
    try {
      const viewer = await session(send, "viewer");
      const clinician = await session(send, "clinician");
      const body = { name: "Preparar tópicos", body: "Organize as pendências em tópicos." };
      expect((await send(`${library}/prompts`, "GET", undefined, "")).status).toBe(401);
      expect((await send(`${library}/summary`, "GET", undefined, viewer)).status).toBe(200);
      expect((await send(`${library}/prompts`, "POST", body, viewer)).status).toBe(403);
      expect(
        (await send(`${library}/knowledge/search`, "POST", { query: "protocolo" }, viewer)).status,
      ).toBe(200);
      const { prompt } = await decode(
        promptOutput,
        await send(`${library}/prompts`, "POST", body),
        201,
      );
      const endpoint = `${library}/prompts/${prompt.id}`;
      expect((await send(endpoint, "GET", undefined, clinician)).status).toBe(404);
      expect(
        (
          await decode(
            promptOutput,
            await send(endpoint, "PATCH", {
              scope: "organization",
              name: "Pendências clínicas",
            }),
          )
        ).prompt,
      ).toMatchObject({ scope: "organization", name: "Pendências clínicas" });
      expect((await send(endpoint, "GET", undefined, clinician)).status).toBe(200);
      expect(
        (await send(endpoint, "PATCH", { name: "Alteração de outro profissional" }, clinician))
          .status,
      ).toBe(403);
      expect((await send(endpoint, "DELETE")).status).toBe(200);
      expect((await send(endpoint)).status).toBe(404);
      expect(
        (await decode(promptOutput, await send(`${endpoint}/restore`, "POST"))).prompt.body,
      ).toBe(body.body);

      const { memory } = await decode(
        memoryOutput,
        await send(`${library}/memories`, "POST", {
          title: "Formato",
          instruction: "Escrever em tópicos objetivos.",
        }),
        201,
      );
      const memoriesEndpoint = `${library}/memories/${memory.id}`;
      expect(
        (await (await send(`${library}/memories`, "GET", undefined, clinician)).json()).memories,
      ).toEqual([]);
      const changed = await decode(
        memoryOutput,
        await send(memoriesEndpoint, "PATCH", { active: false, scope: "organization" }),
      );
      expect(changed.memory).toMatchObject({ active: false, scope: "organization" });
      expect(
        (await (await send(`${library}/memories`, "GET", undefined, clinician)).json()).memories,
      ).toHaveLength(1);
      expect((await send(memoriesEndpoint, "DELETE")).status).toBe(200);
      expect((await (await send(`${library}/memories`)).json()).memories).toEqual([]);
    } finally {
      await close();
    }
  },
  multiUserIntegrationTimeoutMs,
);

test("local knowledge ranks accented Portuguese terms and excludes private or removed sources", async () => {
  const { send, close, directory } = await createNativeHttpFixture();
  try {
    const marker = "MARCADOR_SINTETICO_CF91C_DB";
    const seed = async (title: string, contentText: string, scope = "organization") => {
      const res = await send(`${library}/knowledge`, "POST", {
        title,
        contentText,
        scope,
        fileName: "protocolo.txt",
        sourceReference: "Manual sintético, seção 2",
      });
      expect(res.status).toBe(201);
      return (await res.json()).document.id;
    };
    const focused = await seed(
      "Rotina respiratória",
      `Avaliação respiratória e sinais de dispneia. A avaliação da dispneia inclui registrar a evolução respiratória. ${marker}`,
    );
    await seed(
      "Rotina de recepção",
      "A recepção arquiva termos e inclui uma avaliação administrativa na ficha.",
    );
    await seed(
      "Arquivo pessoal",
      "Avaliação respiratória, dispneia e evolução respiratória.",
      "personal",
    );
    const reader = await session(send, "viewer");
    const search = async (query: string) =>
      (
        await decode(
          Schema.Struct({ hits: Schema.Array(knowledgeSearchHitSchema) }),
          await send(`${library}/knowledge/search`, "POST", { query, limit: 5 }, reader),
        )
      ).hits;
    const hits = await search("avaliacao respiratoria dispneia");
    expect(hits.map((item) => item.title)).toEqual(["Rotina respiratória", "Rotina de recepção"]);
    expect(hits[0]).toMatchObject({
      documentId: focused,
      sourceReference: "Manual sintético, seção 2",
    });
    expect(hits[0]?.excerpt).toContain("dispneia");
    expect(await search("de um para")).toEqual([]);
    const paths = (await readdir(directory)).filter((file) =>
      /^clinic\.plumavault(?:-wal|-shm)?$/u.test(file),
    );
    expect(paths).toContain("clinic.plumavault");
    await Promise.all(
      paths.map(async (path) => {
        expect(
          Buffer.from(await Bun.file(join(directory, path)).arrayBuffer()).includes(marker),
        ).toBe(false);
      }),
    );
    expect((await send(`${library}/knowledge/${focused}`, "DELETE")).status).toBe(200);
    expect((await search("dispneia")).length).toBe(0);
  } finally {
    await close();
  }
});

test(
  "clinical text is never an implicit default; exact previews and visit restrictions are enforced",
  async () => {
    const { send, patient, close } = await createNativeHttpFixture();
    try {
      const p = await patient(),
        q = await patient("52998224725");
      const body = {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Nega alergias." }],
          },
        ],
      };
      const { template } = await decode(
        templateOutput,
        await send(library + "/templates", "POST", {
          title: "Retorno sintético",
          contentJson: body,
          isDefault: true,
          workflow: { kind: "evolution", visitTypes: ["follow_up"] },
        }),
        201,
      );
      const start = (id: string, selection: Record<string, unknown>) =>
        send("/api/consultations/start", "POST", { patientId: id, ...selection });
      const automatic = await decode(
        consultationOutputSchema,
        await start(p.id, { visitType: "follow_up" }),
        201,
      );
      expect(automatic.consultation.templateId).toBeNull();
      expect(JSON.stringify(automatic.consultation.richTextContentJson)).not.toContain("Nega");
      for (const selection of [
        { templateId: template.id, visitType: "follow_up" },
        {
          templateId: template.id,
          expectedTemplateContentRevision: template.contentRevision,
          visitType: "acute",
        },
      ]) {
        expect((await start(q.id, selection)).ok).toBe(false);
      }
      const fresh = await decode(
        templateOutput,
        await send(library + "/templates/" + template.id, "PATCH", { title: "Novo título" }),
      );
      expect(fresh.template.contentRevision).not.toBe(template.contentRevision);
      expect(
        (
          await start(q.id, {
            templateId: template.id,
            visitType: "follow_up",
            expectedTemplateContentRevision: template.contentRevision,
          })
        ).status,
      ).toBe(409);
      const explicit = await decode(
        consultationOutputSchema,
        await start(q.id, {
          templateId: template.id,
          visitType: "follow_up",
          expectedTemplateContentRevision: fresh.template.contentRevision,
        }),
        201,
      );
      expect(explicit.consultation.visitType).toBe("follow_up");
      expect(explicit.consultation.richTextContentJson).toEqual(body);
      const phrase = {
        title: "Atalho sintético",
        workflow: { kind: "phrase", target: "evolution", shortcut: ";reavaliar" },
        contentJson: body,
      };
      expect((await send(library + "/templates", "POST", phrase)).status).toBe(201);
      expect((await send(library + "/templates", "POST", phrase)).status).toBe(409);
    } finally {
      await close();
    }
  },
  multiUserIntegrationTimeoutMs,
);
