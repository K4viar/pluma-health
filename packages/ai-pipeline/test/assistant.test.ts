import { expect, test } from "bun:test";
import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";
import { MockLanguageModelV4 } from "ai/test";
import { Cause, Effect, Exit, Layer } from "effect";
import { AiPipelineError } from "../src/model-output";
import {
  ClinicalAssistantPipeline,
  ClinicalAssistantPipelineLive,
  type AssistantResponseInput,
} from "../src/assistant";
import { makeModelRegistry, ModelRegistry, type InjectedModel } from "../src/model-registry";

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};
const finishReason = { unified: "stop", raw: "stop" } as const;
const generated = (text: string) => ({
  content: [{ type: "text" as const, text }],
  finishReason,
  usage,
  warnings: [],
});

const provider = {
  kind: "cloud_zdr",
  providerId: "test",
  baseUrl: "https://clinic.test/v1",
  model: "offline-model",
  apiKeyRef: "example",
  zdrAllowlistId: "clinic",
  requireDeidentification: true,
} satisfies CloudZdrProvider;
const allowlist = [
  { id: "clinic", providerId: "test", baseUrl: provider.baseUrl, models: ["offline-model"] },
];
const source = {
  sourceKind: "knowledge_base" as const,
  sourceId: "protocol",
  title: "Protocolo local",
  excerpt: "Conferir alergias registradas.",
};
const input: AssistantResponseInput = {
  contextPii: { patientNames: ["Ana Pessoa"] },
  sources: [source],
  memories: ["Use tópicos curtos."],
  content: "Revisão para Ana Pessoa",
  effort: "high",
  quickAction: "medications",
  history: [],
  attachments: [],
};

function layer(model: InjectedModel, deidentifier?: InjectedModel) {
  const config = deidentifier ? { scribe: provider } : {};
  return ClinicalAssistantPipelineLive.pipe(
    Layer.provide(
      Layer.succeed(
        ModelRegistry,
        makeModelRegistry(config, {
          allowlist,
          models: { scribe: model, ...(deidentifier && { deidentifier }) },
        }),
      ),
    ),
  );
}

test("Cloud ZDR refuses to initialize without local de-identification", () => {
  const model = new MockLanguageModelV4({ doGenerate: generated("Não enviar") });
  expect(() =>
    makeModelRegistry({ scribe: provider }, { allowlist, models: { scribe: model } }),
  ).toThrow("Cloud ZDR exige um modelo local de desidentificação configurado.");
  expect(model.doGenerateCalls).toHaveLength(0);
  expect(model.doStreamCalls).toHaveLength(0);
});

test("Cloud ZDR sanitizes the prompt and restores streamed text with local citations", async () => {
  const redactor = new MockLanguageModelV4({
    doGenerate: generated('{"entities":[{"text":"Ana Pessoa","category":"name"}]}'),
  });
  const model = new MockLanguageModelV4({
    doStream: async ({ prompt, maxOutputTokens }) => {
      const serialized = JSON.stringify(prompt);
      expect(serialized).not.toContain("Ana Pessoa");
      expect(serialized).toContain("[PII_NAME_1]");
      expect(serialized).toContain("contraindicações");
      expect(serialized).toContain("Use tópicos curtos");
      expect(serialized).not.toContain('"sourceId"');
      expect(maxOutputTokens).toBeGreaterThan(1500);
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "a" });
            controller.enqueue({ type: "text-delta", id: "a", delta: "Revisão de [PII_" });
            controller.enqueue({
              type: "text-delta",
              id: "a",
              delta: "NAME_1]: confira alergias [Fonte 1] [Fonte 19].",
            });
            controller.enqueue({ type: "text-end", id: "a" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const deltas: string[] = [];
  const output = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.streamRespond(input, (delta) => deltas.push(delta)),
    ).pipe(Effect.provide(layer(model, redactor))),
  );
  expect(deltas.length).toBeGreaterThan(1);
  expect(deltas.join("")).toContain("Ana Pessoa");
  expect(output.content).toContain("confira alergias [1]");
  expect(output.content).not.toContain("19");
  expect(output.citations).toEqual([source]);
});

test("streaming honors cancellation and falls back for a generate-only model", async () => {
  const generateOnly = new MockLanguageModelV4({ doGenerate: generated("Texto local.") });
  const deltas: string[] = [];
  expect(
    await Effect.runPromise(
      Effect.flatMap(ClinicalAssistantPipeline, (service) =>
        service.streamRespond(input, (delta) => deltas.push(delta)),
      ).pipe(Effect.provide(layer(generateOnly))),
    ),
  ).toEqual({ content: "Texto local.", citations: [] });
  expect(deltas).toEqual(["Texto local."]);

  const abort = new AbortController();
  let receivedAbort = false;
  const model = new MockLanguageModelV4({
    doStream: async ({ abortSignal }) => ({
      stream: new ReadableStream({
        start(controller) {
          abortSignal?.addEventListener(
            "abort",
            () => {
              receivedAbort = true;
              controller.close();
            },
            { once: true },
          );
          controller.enqueue({ type: "text-start", id: "a" });
          controller.enqueue({ type: "text-delta", id: "a", delta: "Primeiro trecho" });
        },
      }),
    }),
  });
  const result = Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.streamRespond(input, () => abort.abort(), abort.signal),
    ).pipe(Effect.provide(layer(model))),
  );
  await expect(result).rejects.toThrow("Geração interrompida.");
  expect(receivedAbort).toBe(true);
});

test("document improvement returns a proposal and only resolves supplied source indices", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      expect(JSON.stringify(prompt)).toContain("Não acrescente diagnóstico");
      return generated(
        JSON.stringify({
          proposedText: "Texto revisto.",
          summary: "Pontuação ajustada.",
          sourceNumbers: [1, 1, -1, 99],
        }),
      );
    },
  });
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.improveDocument({
        ...input,
        consultationId: crypto.randomUUID(),
        documentTitle: "Evolução",
        currentText: "Texto revisto",
        instruction: "Ajuste a pontuação",
      }),
    ).pipe(Effect.provide(layer(model))),
  );
  expect(result).toEqual({
    proposedText: "Texto revisto.",
    summary: "Pontuação ajustada.",
    citations: [source],
  });
});

test("semantic field proposals preserve missing slots and require patient-specific citations", async () => {
  const chart = {
    sourceKind: "chart" as const,
    sourceId: "synthetic-chart",
    title: "Anotação manual",
    excerpt: "Retorno em quatorze dias.",
  };
  const cases = [
    {
      status: "missing",
      text: "Alergias: pendente",
      sources: [],
      expectedStatus: "missing",
      expectedText: "",
    },
    {
      status: "filled",
      text: "Retorno em 14 dias.",
      sources: [1, 1],
      expectedStatus: "filled",
      expectedText: "Retorno em 14 dias.",
    },
    {
      status: "filled",
      text: "Retorno em 7 dias.",
      sources: [2],
      expectedStatus: "uncertain",
      expectedText: "",
    },
  ];
  for (const { status, text, sources, expectedStatus, expectedText } of cases) {
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        const serialized = JSON.stringify(prompt);
        expect(serialized).not.toContain(source.excerpt);
        expect(serialized).not.toContain("Texto fixo.");
        const draft = { id: 1, status, text, sources };
        calls += 1;
        return generated(
          JSON.stringify({
            fields: [
              calls === 1
                ? draft
                : {
                    ...draft,
                    fulfillment: status === "filled" ? "complete" : "absent",
                    reason: "Verificação clínica.",
                    conflicts: [],
                    uncertainties: [],
                  },
            ],
          }),
        );
      },
    });
    const result = await Effect.runPromise(
      Effect.flatMap(ClinicalAssistantPipeline, (service) =>
        service.improveDocument({
          ...input,
          sources: [source, chart],
          consultationId: crypto.randomUUID(),
          documentTitle: "Relatório",
          currentText: "Texto fixo.",
          instruction: "Descreva apenas a conduta registrada.",
          templateField: { label: "Conduta", instruction: "Descreva apenas a conduta registrada." },
        }),
      ).pipe(Effect.provide(layer(model))),
    );
    expect(calls).toBe(2);
    expect(result).toMatchObject({
      fieldStatus: expectedStatus,
      proposedText: expectedText,
      citations: expectedStatus === "filled" ? [chart] : [],
    });
  }
});

test("document quick action emits only the reviewed document and its allowed references", async () => {
  let calls = 0;
  const restricted = { ...source, sourceId: "restricted", excerpt: "Informação excluída." };
  const model = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      calls += 1;
      expect(JSON.stringify(prompt)).toContain("Não mencione fatos excluídos");
      return generated(
        JSON.stringify(
          calls === 1
            ? { text: "Rascunho com informação excluída.", sourceNumbers: [1, 2] }
            : { text: "Acesso à água autorizado.", sourceNumbers: [1, 99] },
        ),
      );
    },
  });
  const deltas: string[] = [];
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.streamRespond(
        { ...input, quickAction: "documents", sources: [source, restricted] },
        (delta) => deltas.push(delta),
      ),
    ).pipe(Effect.provide(layer(model))),
  );
  expect(result).toEqual({ content: "Acesso à água autorizado.", citations: [source] });
  expect(deltas).toEqual(["Acesso à água autorizado."]);
  expect(calls).toBe(2);
});

test("empty revised documents and aborted document actions fail as typed AiPipelineError instead of defects", async () => {
  const emptyModel = new MockLanguageModelV4({
    doGenerate: [
      generated(JSON.stringify({ text: "Rascunho inicial.", sourceNumbers: [1] })),
      generated(JSON.stringify({ text: "   ", sourceNumbers: [] })),
    ],
  });
  const emptyExit = await Effect.runPromiseExit(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.respond({ ...input, quickAction: "documents" }),
    ).pipe(Effect.provide(layer(emptyModel))),
  );
  expect(Exit.isFailure(emptyExit)).toBe(true);
  if (Exit.isFailure(emptyExit)) {
    const found = Cause.findError(emptyExit.cause);
    expect(found._tag).toBe("Success");
    if (found._tag === "Success") {
      expect(found.success).toBeInstanceOf(AiPipelineError);
      expect(found.success.message).toBe("O documento revisado está vazio.");
    }
  }

  const abort = new AbortController();
  let step = 0;
  const abortingModel = new MockLanguageModelV4({
    doGenerate: async () => {
      step += 1;
      if (step === 2) abort.abort();
      return generated(JSON.stringify({ text: "Documento pronto.", sourceNumbers: [1] }));
    },
  });
  const abortedExit = await Effect.runPromiseExit(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.streamRespond({ ...input, quickAction: "documents" }, () => {}, abort.signal),
    ).pipe(Effect.provide(layer(abortingModel))),
  );
  expect(Exit.isFailure(abortedExit)).toBe(true);
  if (Exit.isFailure(abortedExit)) {
    const found = Cause.findError(abortedExit.cause);
    expect(found._tag).toBe("Success");
    if (found._tag === "Success") {
      expect(found.success).toBeInstanceOf(AiPipelineError);
      expect(found.success.message).toBe("Geração interrompida.");
    }
  }
});
