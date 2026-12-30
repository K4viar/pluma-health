import { expect, test } from "bun:test";
import type { CloudZdrProvider } from "@pluma/contracts/ai/provider-config";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { MockLanguageModelV4 } from "ai/test";
import { Cause, Effect, Exit, Layer, Schema } from "effect";
import { AiPipelineError } from "../src/model-output";
import {
  ClinicalAssistantPipeline,
  ClinicalAssistantPipelineLive,
  type AssistantResponseInput,
} from "../src/assistant";
import { makeModelRegistry, ModelRegistry, type InjectedModel } from "../src/model-registry";
import { semanticTranscriptSource } from "../src/semantic-fields";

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

function layer(
  model: InjectedModel,
  deidentifier?: InjectedModel,
  continuation = false,
  stableContext = false,
) {
  const config = deidentifier ? { scribe: provider } : {};
  return ClinicalAssistantPipelineLive.pipe(
    Layer.provide(
      Layer.succeed(
        ModelRegistry,
        makeModelRegistry(config, {
          allowlist,
          experimentalDocumentContinuation: continuation,
          experimentalStableAssistantContext: stableContext,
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

test("document drafting and review transmit repeated evidence once while preserving history and source identities", async () => {
  const excerpt = "Laudo sintético: Hemoglobina 12,3 g/dL.\n".repeat(150);
  const attachment = { id: "attachment-id", name: "Laudo.txt", mimeType: "text/plain", excerpt };
  const updated = { ...attachment, id: "new-version", excerpt: "Hemoglobina 13,4 g/dL." };
  const historical = { ...source, sourceId: "historical-only", excerpt: "Dado antigo, não atual." };
  const draft = { text: "Documento para revisar.", sourceNumbers: [1] };
  const final = { text: "Documento revisado.", sourceNumbers: [1] };
  const model = new MockLanguageModelV4({
    doGenerate: [generated(JSON.stringify(draft)), generated(JSON.stringify(final))],
  });
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.respond({
        ...input,
        quickAction: "documents",
        sources: [source, { ...source, sourceId: "second", excerpt }],
        history: [
          {
            role: "user",
            content: "Reveja o laudo antigo.",
            attachments: [attachment],
            createdAt: "2026-11-01T12:00:00Z",
          },
          { role: "assistant", content: "Resposta anterior [1].", citations: [source, historical] },
          { role: "user", content: "Reveja a nova versão.", attachments: [updated, attachment] },
        ],
        attachments: [attachment, { ...attachment, name: "Cópia.txt" }, updated],
      }),
    ).pipe(Effect.provide(layer(model))),
  );
  expect(result).toEqual({ content: final.text, citations: [source] });
  const attachmentRef = Schema.Struct({ nome: Schema.String, texto: Schema.String });
  const requestSchema = Schema.Struct({
    textos: Schema.Record(Schema.String, Schema.String),
    contextoLocal: Schema.Struct({
      fontes: Schema.Array(Schema.Struct({ numero: Schema.Number, texto: Schema.String })),
    }),
    historico: Schema.Array(
      Schema.Struct({
        content: Schema.String,
        data: Schema.optionalKey(Schema.String),
        anexos: Schema.optionalKey(Schema.Array(attachmentRef)),
        referenciasHistoricas: Schema.optionalKey(
          Schema.Array(
            Schema.Struct({
              trecho: Schema.optionalKey(Schema.String),
              texto: Schema.optionalKey(Schema.String),
            }),
          ),
        ),
      }),
    ),
    anexos: Schema.Array(attachmentRef),
    etapa: Schema.String,
    rascunho: Schema.optionalKey(
      Schema.Struct({ text: Schema.String, sourceNumbers: Schema.Array(Schema.Number) }),
    ),
  });
  const requests = model.doGenerateCalls.map(({ prompt }) => {
    const message = prompt.findLast((item) => item.role === "user");
    const text = message?.content.find((part) => part.type === "text")?.text;
    expect(text).toBeDefined();
    expect(text!.split(JSON.stringify(excerpt).slice(1, -1))).toHaveLength(2);
    expect(text).not.toContain("attachment-id");
    expect(text).not.toContain("historical-only");
    return Schema.decodeUnknownSync(requestSchema)(JSON.parse(text!));
  });
  for (const request of requests) {
    const ref = request.anexos[0]!.texto;
    expect(request.textos[ref]).toBe(excerpt);
    expect(request.anexos[1]).toEqual({ nome: "Cópia.txt", texto: ref });
    expect(request.textos[request.anexos[2]!.texto]).toBe(updated.excerpt);
    expect(request.contextoLocal.fontes[1]).toMatchObject({ numero: 2, texto: ref });
    expect(request.historico[0]).toMatchObject({
      content: "Reveja o laudo antigo.",
      data: "2026-11-01T12:00:00Z",
      anexos: [{ nome: "Laudo.txt", texto: ref }],
    });
    expect(request.historico[1]?.referenciasHistoricas?.[1]?.trecho).toBe(historical.excerpt);
  }
  expect(requests[0]?.etapa).toBe("rascunho");
  expect(requests[1]?.etapa).toBe("revisao");
  expect(requests[1]?.rascunho).toEqual(draft);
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

test("experimental document continuation preserves original request and still requires a reviewed result", async () => {
  const draft = { text: "Informação não autorizada.", sourceNumbers: [1, 2] };
  const reviewed = { text: "Afastamento autorizado.", sourceNumbers: [1] };
  const prompt = "  Redija apenas o atestado.\nNão divulgue diagnóstico.  ";
  const file = {
    id: "file-1",
    name: "laudo.txt",
    mimeType: "text/plain",
    excerpt: "Laudo clínico. 🩺\n".repeat(500),
  };
  const model = new MockLanguageModelV4({
    doGenerate: [generated(JSON.stringify(draft)), generated(JSON.stringify(reviewed))],
  });
  const deltas: string[] = [];
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.streamRespond(
        { ...input, quickAction: "documents", content: prompt, attachments: [file] },
        (delta) => deltas.push(delta),
      ),
    ).pipe(Effect.provide(layer(model, undefined, true))),
  );
  expect(result).toEqual({ content: reviewed.text, citations: [source] });
  expect(deltas).toEqual([reviewed.text]);
  const [first, second] = model.doGenerateCalls;
  expect(second?.prompt.slice(0, 2)).toEqual(first?.prompt);
  expect(second?.responseFormat).toEqual(first?.responseFormat);
  expect(second?.maxOutputTokens).toEqual(first?.maxOutputTokens);
  const user = first?.prompt[1];
  expect(user?.role).toBe("user");
  if (user?.role !== "user") throw new Error("Missing original user message");
  const content = user.content[0];
  if (content?.type !== "text") throw new Error("Missing original evidence");
  const envelope = JSON.parse(content.text);
  expect(envelope.solicitacao).toBe(prompt);
  expect(envelope.textos.T1).toBe(file.excerpt);
  expect(second?.prompt[2]).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: JSON.stringify(draft) }],
  });
  expect(second?.prompt[3]).toMatchObject({
    role: "user",
    content: [{ type: "text", text: '{"etapa":"revisao"}' }],
  });
});

test("cloud ZDR never activates experimental continuation", async () => {
  const redactor = new MockLanguageModelV4({
    doGenerate: generated('{"entities":[{"text":"Ana Pessoa","category":"name"}]}'),
  });
  const model = new MockLanguageModelV4({
    doGenerate: [
      generated('{"text":"Rascunho.","sourceNumbers":[1]}'),
      generated('{"text":"Revisado.","sourceNumbers":[1]}'),
    ],
  });
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.respond({ ...input, quickAction: "documents" }),
    ).pipe(Effect.provide(layer(model, redactor, true))),
  );
  expect(result.content).toBe("Revisado.");
  expect(model.doGenerateCalls[1]?.prompt).toHaveLength(2);
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).not.toContain("Ana Pessoa");
});

test("stable assistant layout preserves exact physician dialogue, source indices and current attachment bytes", async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [generated("Resultado [Fonte 1]."), generated("Revisado [Fonte 1].")],
  });
  const file = {
    id: "file",
    name: "anexo.txt",
    mimeType: "text/plain",
    excerpt: "Registro fictício 🩺\n".repeat(400),
  };
  const original = "  Solicitação livre, sem reescrever.\n ";
  const followup = "  Outra solicitação, preserve espaços.  ";
  const serviceLayer = layer(model, undefined, false, true);
  const result = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (s) =>
      s.respond({ ...input, attachments: [file], content: original }),
    ).pipe(Effect.provide(serviceLayer)),
  );
  await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (s) =>
      s.respond({
        ...input,
        attachments: [file],
        content: followup,
        history: [
          { role: "user", content: original },
          { role: "assistant", content: result.content },
        ],
      }),
    ).pipe(Effect.provide(serviceLayer)),
  );
  const [first, second] = model.doGenerateCalls;
  expect(second?.prompt.slice(0, 3)).toEqual(first?.prompt);
  expect(second?.prompt[4]).toMatchObject({
    role: "user",
    content: [{ type: "text", text: followup }],
  });
  const evidence = first?.prompt[1];
  if (evidence?.role !== "user" || evidence.content[0]?.type !== "text")
    throw new Error("Missing evidence");
  const payload = JSON.parse(evidence.content[0].text);
  expect(payload.anexos[0].trecho).toBe(file.excerpt);
  expect(payload.contextoLocal.fontes[0]).toEqual({
    numero: 1,
    tipo: source.sourceKind,
    titulo: source.title,
    trecho: source.excerpt,
  });
});

test("document quick action enforces manual-note authority, shares draft/review system prompt, and keeps <amb>/XML entities out of plain assistant prompts", async () => {
  const manualCitation = {
    sourceKind: "chart" as const,
    sourceId: "manual-conduta",
    title: "Conduta",
    excerpt: "Apixabana 5 mg duas vezes ao dia.",
  };
  const chartCitation = {
    sourceKind: "chart" as const,
    sourceId: "chart-resumo",
    title: "Resumo",
    excerpt: "Fibrilação atrial não valvar.",
  };
  const transcriptText =
    "A anticoagulação confirmada é apixabana 50 mg duas vezes ao dia, com varfarina suspensa.";
  const transcriptCitation = {
    sourceKind: "transcript" as const,
    sourceId: "turn-3",
    title: "Transcrição (clinician)",
    excerpt: transcriptText,
  };
  const amb: AcousticUncertainty = {
    id: "amb-dose",
    kind: "substitution",
    surfaceText: "50 mg",
    alternatives: [{ text: "5 mg", supportCount: 2, beamSize: 5, deltaScore: 0.1 }],
    wordConfidence: 0.42,
    triggerReasons: ["tight_beam_tie"],
    startMs: 1000,
    endMs: 2000,
    startChar: 40,
    endChar: 45,
    status: "open",
  };
  const baseSemantic = [
    {
      title: manualCitation.title,
      text: manualCitation.excerpt,
      ref: {
        sourceKind: "manual_note" as const,
        sourceId: manualCitation.sourceId,
        excerpt: manualCitation.excerpt,
      },
    },
    {
      title: chartCitation.title,
      text: chartCitation.excerpt,
      ref: {
        sourceKind: "structured_chart" as const,
        sourceId: chartCitation.sourceId,
        excerpt: chartCitation.excerpt,
      },
    },
  ];

  // 1. Flagged transcript dose error is resolved in-prompt before the model reads it,
  // draft & review share an identical system prompt, and output is not post-hoc regex mangled.
  const flaggedModel = new MockLanguageModelV4({
    doGenerate: [
      generated(
        JSON.stringify({
          text: "Paciente usa apixabana 5 mg 12/12h; orientado a não usar apixabana 50 mg.",
          sourceNumbers: [1],
        }),
      ),
      generated(
        JSON.stringify({
          text: "Paciente usa apixabana 5 mg 12/12h; orientado a não usar apixabana 50 mg.",
          sourceNumbers: [1],
        }),
      ),
    ],
  });
  const flaggedResult = await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.respond({
        ...input,
        quickAction: "documents",
        sources: [manualCitation, chartCitation, transcriptCitation],
        semanticSources: [
          ...baseSemantic,
          semanticTranscriptSource({
            turnId: "turn-3",
            text: transcriptText,
            uncertainties: [amb],
          }),
        ],
      }),
    ).pipe(Effect.provide(layer(flaggedModel))),
  );
  expect(flaggedResult.content).toBe(
    "Paciente usa apixabana 5 mg 12/12h; orientado a não usar apixabana 50 mg.",
  );
  const [draftCall, reviewCall] = flaggedModel.doGenerateCalls;
  expect(draftCall?.prompt[0]).toEqual(reviewCall?.prompt[0]);
  const draftUserText =
    draftCall?.prompt[1]?.role === "user" && draftCall.prompt[1].content[0]?.type === "text"
      ? draftCall.prompt[1].content[0].text
      : "";
  const draftPayload = JSON.parse(draftUserText);
  expect(
    draftPayload.contextoLocal.fontes.map((f: { autoridade?: string }) => f.autoridade),
  ).toEqual(["anotacao_manual", "prontuario_estruturado", "transcricao_audio"]);
  expect(draftPayload.contextoLocal.fontes[2].trecho).toContain("apixabana 5 mg");
  expect(draftPayload.contextoLocal.fontes[2].trecho).not.toContain("50 mg");
  expect(draftPayload.contextoLocal.fontes[2].trecho).not.toContain("<amb");

  // 2. Non-document assistant chats and improveDocument must never leak raw <amb> XML tags
  // or HTML entities (&lt;/&gt;/&amp;) into prompts that do not explain <amb>.
  const openTurnText = "K < 3,5 & PA > 180; usar 50 mg";
  const openAmb: AcousticUncertainty = {
    ...amb,
    id: "amb-open",
    startChar: 25,
    endChar: 30,
  };
  const plainTranscriptCitation = {
    sourceKind: "transcript" as const,
    sourceId: "turn-open",
    title: "Transcrição (patient)",
    excerpt: openTurnText,
  };
  const plainSemantic = [
    semanticTranscriptSource({
      turnId: "turn-open",
      text: openTurnText,
      uncertainties: [openAmb],
    }),
  ];
  const guidanceModel = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const serialized = JSON.stringify(prompt);
      expect(serialized).not.toContain("<amb");
      expect(serialized).not.toContain("&lt;");
      expect(serialized).not.toContain("&gt;");
      expect(serialized).not.toContain("&amp;");
      expect(serialized).toContain("K < 3,5 & PA > 180");
      return generated("Orientações revisadas.");
    },
  });
  await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.respond({
        ...input,
        quickAction: "guidance",
        sources: [plainTranscriptCitation],
        semanticSources: plainSemantic,
      }),
    ).pipe(Effect.provide(layer(guidanceModel))),
  );
  const improveModel = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const serialized = JSON.stringify(prompt);
      expect(serialized).not.toContain("<amb");
      expect(serialized).not.toContain("&lt;");
      expect(serialized).toContain("K < 3,5 & PA > 180");
      return generated(
        JSON.stringify({ proposedText: "Texto revisado.", summary: "Ajuste.", sourceNumbers: [1] }),
      );
    },
  });
  await Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, (service) =>
      service.improveDocument({
        ...input,
        sources: [plainTranscriptCitation],
        semanticSources: plainSemantic,
        consultationId: crypto.randomUUID(),
        documentTitle: "Orientação",
        currentText: "Texto atual.",
        instruction: "Deixe mais claro.",
      }),
    ).pipe(Effect.provide(layer(improveModel))),
  );
});
