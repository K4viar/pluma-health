import { expect, test } from "bun:test";
import {
  AudioStreamId,
  CalculatorId,
  EncounterId,
  PatientId,
  ProposalId,
  ProtocolId,
  TranscriptTurnId,
} from "@pluma/contracts/primitives/ids";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import type { CloudZdrProvider } from "@pluma/contracts/ai/provider-config";
import type { PiiCategory } from "@pluma/contracts/ai/deidentification";
import { PartialScoreCard, ComputableScoreCard } from "@pluma/contracts/medcalc/extraction";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import type { RxProtocol } from "@pluma/contracts/rx/protocol";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { createNativeLeanEngineAdapter } from "@pluma/medcalc-core/lean/nativeEngine.bun";
import { calculatorToolName } from "@pluma/medcalc-core/mcp/catalog";
import { generateText, jsonSchema, Output, streamText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Layer, Schema, Stream } from "effect";
import { createScoreEvidenceTextIndex, hasContextualQualifier } from "../src/score-evidence";
import {
  assertZdrPolicy,
  deidentifyWithDetector,
  deidentifyWithModel,
  makeModelRegistry,
  ModelRegistry,
  reidentifyText,
  refineLabLabels,
  extractReportLabs,
  RxProtocolPort,
  RxProtocolPortLive,
  RxSuggestionPipeline,
  RxSuggestionPipelineLive,
  ScorePipeline,
  scorePipelineLayer,
  selectWithDecisionModel,
  ScribeService,
  ScribeServiceLive,
  TranscriptionEngine,
  reconcileDiarization,
  transcriptionEngineLayer,
  type DecisionModel,
  type RecognizedTurn,
  withZdrTextPolicy,
} from "../src";

const encounterId = EncounterId.make("encounter-test");
const patientId = PatientId.make("patient-test");
const turnId = TranscriptTurnId.make("turn-test");
const date = "2026-06-13T12:00:00.000Z";
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};
const finishReason = { unified: "stop", raw: "stop" } as const;

function textResponse(text: string) {
  return { content: [{ type: "text", text } as const], finishReason, usage, warnings: [] };
}

function responses(...values: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: values.map((value) => textResponse(JSON.stringify(value))),
  });
}

const call = (toolName: string, input: unknown) => ({
  content: [
    {
      type: "tool-call" as const,
      toolCallId: crypto.randomUUID(),
      toolName,
      input: JSON.stringify(input),
    },
  ],
  finishReason: { unified: "tool-calls" as const, raw: "tool_calls" },
  usage,
  warnings: [],
});

test("experimental shared-context extraction validates each calculator and falls back on invalid IDs", async () => {
  const ids = ["curb-65", "nacional-para-alerta-precoce-2-news-2"];
  const inputs = ids.map((calculatorId) => ({
    calculatorId,
    fields: [
      { field: "ageYears", sourceIndex: 0, excerpt: "Idade 70", state: "Confirmed", value: 70 },
      { field: "respiratoryRate", sourceIndex: 0, excerpt: "FR 22", state: "Confirmed", value: 22 },
      { field: "heartRate", sourceIndex: 0, excerpt: "FR 22", state: "Confirmed", value: 22 },
    ],
  }));
  const adapter = createNativeLeanEngineAdapter();
  try {
    for (const [native, invalid] of [
      [true, null],
      [true, "duplicate"],
      [false, null],
      [false, "duplicate"],
      [false, "display-name"],
    ] as const) {
      const batch = {
        calculators:
          invalid === "duplicate"
            ? [inputs[0], inputs[0]]
            : invalid === "display-name"
              ? [{ ...inputs[0], calculatorId: "CURB-65" }, inputs[1]]
              : inputs,
      };
      const model = native
        ? new MockLanguageModelV4({
            doGenerate: [
              call("calculators", batch),
              ...(invalid
                ? ids.map((id, i) => call(calculatorToolName(id), { fields: inputs[i]!.fields }))
                : []),
            ],
          })
        : responses(batch, ...(invalid ? inputs.map(({ fields }) => ({ fields })) : []));
      const registry = Layer.succeed(
        ModelRegistry,
        makeModelRegistry(
          {},
          {
            models: { score_extractor: model },
            nativeCalculatorTools: native,
            experimentalCalculatorBatch: true,
          },
        ),
      );
      // eslint-disable-next-line no-await-in-loop -- Independent mock profiles share a native engine, not a model session.
      const cards = await Effect.runPromise(
        Effect.flatMap(ScorePipeline, (score) =>
          score.extractCalculators(
            {
              encounterId,
              patientId,
              sources: [
                {
                  sourceKind: "manual_note",
                  sourceId: "note",
                  text: "Idade 70; FR 22. FC ainda não aferida.",
                },
              ],
            },
            ids,
          ),
        ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
      );
      expect(cards.map((card) => card.calculatorId)).toEqual(
        ids.map((id) => CalculatorId.make(id)),
      );
      expect(cards.every((card) => card.fields.respiratoryRate?.state === "Confirmed")).toBe(true);
      expect(cards[1]?.fields.heartRate?.state).toBe("Missing");
      expect(model.doGenerateCalls).toHaveLength(invalid ? 3 : 1);
    }
  } finally {
    await adapter.dispose?.();
  }
});

test("exact evidence indexing is request-local and reparses changed source text", () => {
  const index = createScoreEvidenceTextIndex();
  const text = "PA: 120/80 mmHg; K: 4,2 mmol/L.";
  const first = index(text);
  expect(index(text)).toBe(first);
  expect(first.map((clause) => clause.numbers)).toEqual([[120, 80], [4.2]]);
  expect(index(text.replace("120", "150"))[0]?.numbers).toEqual([150, 80]);
  expect(createScoreEvidenceTextIndex()(text)).not.toBe(first);
});

test("complete numeric vital record uses native calculation without model; competing sources do not bypass extraction", async () => {
  const calculatorId = "pressao-arterial-media-pam";
  const vital = {
    sourceKind: "vital_sign" as const,
    sourceId: "current-vitals",
    observedAt: date,
    text: "PA: 120/80 mmHg\nFC: 72 bpm",
  };
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(ModelRegistry, makeModelRegistry({}));
    const direct = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (score) =>
        score.extractCalculators({ encounterId, patientId, sources: [vital] }, [calculatorId]),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(direct).toHaveLength(1);
    expect(direct[0]?.kind).toBe("computable");
    expect(direct[0]?.fields.systolicBpMmHg).toMatchObject({
      state: "Confirmed",
      value: 120,
      evidence: { sourceId: vital.sourceId, excerpt: "PA: 120/80 mmHg", observedAt: date },
    });
    expect(direct[0]?.fields.diastolicBpMmHg).toMatchObject({ state: "Confirmed", value: 80 });
    const separated = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (score) =>
        score.extractCalculators(
          { encounterId, patientId, sources: [{ ...vital, text: "PAS: 120 mmHg; PAD: 80 mmHg" }] },
          [calculatorId],
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(separated[0]?.kind).toBe("computable");
    expect(separated[0]?.fields.systolicBpMmHg).toMatchObject({
      state: "Confirmed",
      value: 120,
      evidence: { excerpt: "PAS: 120 mmHg" },
    });
    expect(separated[0]?.fields.diastolicBpMmHg).toMatchObject({
      state: "Confirmed",
      value: 80,
      evidence: { excerpt: "PAD: 80 mmHg" },
    });
    const model = responses({ fields: [] }, { fields: [] }, { fields: [] });
    const withModel = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    for (const sources of [
      [vital, { ...vital, sourceId: "other-vitals", text: "PA: 150/90 mmHg" }],
      [{ ...vital, text: "FC: 72 bpm" }],
      [{ ...vital, text: "PAS: 120 mmHg; PAD: 80 mmHg; medida anterior, desconsiderar." }],
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Compare independent snapshots using one mock model and engine.
      const cards = await Effect.runPromise(
        Effect.flatMap(ScorePipeline, (score) =>
          score.extractCalculators({ encounterId, patientId, sources }, [calculatorId]),
        ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(withModel)))),
      );
      expect(cards[0]?.kind).toBe("partial");
    }
    expect(model.doGenerateCalls).toHaveLength(3);
  } finally {
    await adapter.dispose?.();
  }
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
const contextPii = { patientNames: ["Ana Pessoa"], clinicianNames: ["Dra. Rita Gomes"] };
const privateEntities = [
  { text: "Ana Pessoa", category: "name" },
  { text: "Dra. Rita Gomes", category: "name" },
  { text: "123.456.789-00", category: "document_id" },
  { text: "54321098765", category: "document_id" },
  { text: "123 4567 8901 2345", category: "document_id" },
  { text: "12.345.678-X", category: "document_id" },
  { text: "+55 (11) 99876-5432", category: "phone" },
  { text: "ana@example.com", category: "email" },
  { text: "15/12/1993", category: "birth_date" },
  { text: "MED-1234", category: "record_id" },
  { text: "Avenida Brasil, 250, apto 18", category: "address" },
] satisfies readonly { text: string; category: PiiCategory }[];
const pii = privateEntities.map(({ text }) => text);
const privateText = [
  "Ana Pessoa e Dra. Rita Gomes",
  "123.456.789-00",
  "CPF: 54321098765",
  "CNS: 123 4567 8901 2345",
  "RG: 12.345.678-X",
  "+55 (11) 99876-5432",
  "ana@example.com",
  "Data de nascimento: 15/12/1993",
  "Prontuário: MED-1234",
  "Avenida Brasil, 250, apto 18",
].join("; ");

function detector(entities: readonly { text: string; category: PiiCategory }[]) {
  return new MockLanguageModelV4({
    doGenerate: async () => textResponse(JSON.stringify({ entities })),
  });
}

test("local inference does not invoke or require OpenMed, even when configured but unavailable", async () => {
  const local = responses({ text: "Resposta local" });
  const config = {
    kind: "local",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "synthetic",
  } as const;
  const registry = makeModelRegistry(
    { scribe: config, deidentifier: { kind: "openmed_pii" } },
    { models: { scribe: local } },
  );
  const model = await Effect.runPromise(registry.get("scribe"));
  await generateText({ model, prompt: "Paciente Sintético", maxRetries: 0 });
  expect(local.doGenerateCalls).toHaveLength(1);
  expect(() =>
    makeModelRegistry(
      { scribe: provider, deidentifier: { kind: "openmed_pii" } },
      { allowlist, models: { scribe: responses({}), deidentifier: detector([]) } },
    ),
  ).toThrow(ZdrPolicyViolationError);
});

test("direct ZDR text requires explicit route and credential authorization, and still rejects non-text", async () => {
  const direct = { ...provider, requireDeidentification: false };
  const approved = [{ ...allowlist[0]!, directTextCredentialRef: provider.apiKeyRef }];
  const local = detector(privateEntities);
  const cloud = responses({ text: "Resposta sintética" }, { text: "Resposta sintética 2" });
  expect(() =>
    makeModelRegistry({ scribe: direct }, { allowlist, models: { scribe: cloud } }),
  ).toThrow(ZdrPolicyViolationError);
  expect(() =>
    makeModelRegistry(
      { scribe: { ...direct, apiKeyRef: "other" } },
      { allowlist: approved, models: { scribe: cloud } },
    ),
  ).toThrow(ZdrPolicyViolationError);
  expect(() => assertZdrPolicy(direct, [approved[0]!, approved[0]!])).toThrow(
    ZdrPolicyViolationError,
  );
  expect(() => assertZdrPolicy(direct, [{ ...approved[0]!, models: ["other"] }])).toThrow(
    ZdrPolicyViolationError,
  );
  const registry = makeModelRegistry(
    { scribe: direct },
    { allowlist: approved, models: { scribe: cloud, deidentifier: local } },
  );
  const model = await Effect.runPromise(registry.get("scribe", contextPii));
  await generateText({ model, prompt: "Ana Pessoa: fadiga", maxRetries: 0 });
  expect(JSON.stringify(cloud.doGenerateCalls[0]?.prompt)).toContain("Ana Pessoa");
  expect(local.doGenerateCalls).toHaveLength(0);
  await expect(
    generateText({
      model,
      messages: [
        {
          role: "user",
          content: [{ type: "file", data: new Uint8Array([1, 2]), mediaType: "image/png" }],
        },
      ],
      maxRetries: 0,
    }),
  ).rejects.toBeInstanceOf(ZdrPolicyViolationError);
  expect(cloud.doGenerateCalls).toHaveLength(1);
  const withoutDetector = makeModelRegistry(
    { scribe: direct },
    { allowlist: approved, models: { scribe: cloud } },
  );
  await generateText({
    model: await Effect.runPromise(withoutDetector.get("scribe")),
    prompt: "Texto sintético",
    maxRetries: 0,
  });
  expect(cloud.doGenerateCalls).toHaveLength(2);
});

test("Cloud ZDR redacts spans, aliases, quoted names, IDs and split streams reversibly across concurrent calls", async () => {
  const original = `[PII_NAME_1] ${privateText}\nFC: 72 bpm. Peso: 54 kg.`;
  const local = detector([{ text: "Pessoa", category: "name" }, ...privateEntities]);
  const redacted = await deidentifyWithModel(original, local, contextPii);
  for (const value of pii) expect(redacted.text).not.toContain(value);
  expect(redacted.text).toStartWith("[PII_NAME_1] [PII_NAME_2]");
  for (const category of ["DOCUMENT", "PHONE", "EMAIL", "DOB", "MRN", "ADDRESS"]) {
    expect(redacted.text).toContain(`[PII_${category}_1]`);
  }
  expect(redacted.text).toEndWith("\nFC: 72 bpm. Peso: 54 kg.");
  expect(reidentifyText(redacted.text, redacted.map)).toBe(original);
  expect(await deidentifyWithModel(original, local, contextPii)).toEqual(redacted);

  const injectedMock = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const serialized = JSON.stringify(prompt);
      for (const value of pii) expect(serialized).not.toContain(value);
      expect(serialized).toContain("[PII_NAME_1]");
      expect(serialized).toContain("[PII_NAME_2]");
      return textResponse("[PII_NAME_1] e [PII_NAME_2].");
    },
  });
  const injectedRegistry = makeModelRegistry(
    { scribe: provider },
    { allowlist, models: { scribe: injectedMock, deidentifier: detector(privateEntities) } },
  );
  const wrappedModel = await Effect.runPromise(injectedRegistry.get("scribe", contextPii));
  const wrappedResult = await generateText({
    model: wrappedModel,
    system: "Revisão com Ana Pessoa.",
    messages: [
      { role: "user", content: privateText },
      { role: "assistant", content: "Dra. Rita Gomes." },
    ],
    maxRetries: 0,
  });
  expect(wrappedResult.text).toBe("Ana Pessoa e Dra. Rita Gomes.");
  expect(injectedMock.doGenerateCalls).toHaveLength(1);

  const uuidId = "aab85c45-1234-4494-9a6d-154b78396a9e";
  const twoLetterPrompt = `Li apresenta tosse. A referência interna é ${uuidId}.`;
  const twoLetterMock = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      expect(prompt[0]).toEqual({
        role: "user",
        content: [
          {
            type: "text",
            text: "[PII_NAME_1] apresenta tosse. A referência interna é [PII_MRN_1].",
          },
        ],
      });
      return textResponse("[PII_NAME_1] apresenta tosse. A referência interna é [PII_MRN_1].");
    },
  });
  const twoLetterModel = withZdrTextPolicy(twoLetterMock, provider, {
    allowlist,
    deidentifierModel: detector([
      { text: "Li", category: "name" },
      { text: uuidId, category: "record_id" },
    ]),
    contextPii: { patientNames: ["Li"], patientIdentifiers: { patientId: uuidId } },
  });
  expect(
    (await generateText({ model: twoLetterModel, prompt: twoLetterPrompt, maxRetries: 0 })).text,
  ).toBe(twoLetterPrompt);

  const particlesMock = new MockLanguageModelV4({
    doGenerate: async ({ prompt, responseFormat }) => {
      expect(prompt).toEqual([
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "[PII_NAME_1] relata dor dos dois lados. [PII_NAME_2] trouxe exames das mãos. [PII_NAME_3] retornará.",
            },
          ],
        },
      ]);
      expect(responseFormat).toMatchObject({
        type: "json",
        schema: { properties: { dos: { type: "string" }, das: { type: "string" } } },
      });
      return textResponse('{"dos":"[PII_NAME_2]","das":"[PII_NAME_3]"}');
    },
  });
  const particlesModel = withZdrTextPolicy(particlesMock, provider, {
    allowlist,
    deidentifierModel: detector(
      ["João dos Santos", "João", "Santos"].map((text) => ({ text, category: "name" })),
    ),
    contextPii: { patientNames: ["João dos Santos"] },
  });
  const particlesResult = await generateText({
    model: particlesModel,
    prompt:
      "João dos Santos relata dor dos dois lados. João trouxe exames das mãos. Santos retornará.",
    output: Output.object({
      schema: jsonSchema<{ dos: string; das: string }>({
        type: "object",
        properties: { dos: { type: "string" }, das: { type: "string" } },
        required: ["dos", "das"],
        additionalProperties: false,
      }),
    }),
    maxRetries: 0,
  });
  expect(particlesResult.output).toEqual({ dos: "João", das: "Santos" });
  expect(particlesMock.doGenerateCalls).toHaveLength(1);

  const quotedName = 'Ana "Nina" Pessoa';
  const quotedMock = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      expect(JSON.stringify(prompt)).toContain("[PII_NAME_1]");
      expect(JSON.stringify(prompt)).not.toContain("Nina");
      return textResponse(
        '{"sections":[{"section":"evolução","content":"[PII_NAME_1] relata melhora","citations":[{"turnIndex":0,"excerpt":"[PII_NAME_1] relata melhora"}]}]}',
      );
    },
  });
  const quotedRegistry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry(
      { scribe: provider },
      {
        allowlist,
        models: {
          scribe: quotedMock,
          deidentifier: detector([{ text: quotedName, category: "name" }]),
        },
      },
    ),
  );
  const quotedProposal = await Effect.runPromise(
    Effect.gen(function* () {
      const scribe = yield* ScribeService;
      return yield* scribe.draft({
        encounterId,
        patientId,
        manualSections: {},
        structuredChartSections: {},
        transcriptTurns: [{ turnId, text: `${quotedName} relata melhora`, startedAtMs: 5 }],
        contextPii: { patientNames: [quotedName] },
      });
    }).pipe(Effect.provide(ScribeServiceLive.pipe(Layer.provide(quotedRegistry)))),
  );
  expect(quotedProposal.sections["evolução"]).toBe(`${quotedName} relata melhora`);
  expect(quotedProposal.evidence[0]?.excerpt).toBe(`${quotedName} relata melhora`);

  const streamMock = new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const payload = JSON.stringify(prompt);
      expect(payload).not.toContain("Ana Pessoa");
      expect(payload).not.toContain("Bruna Santos");
      expect(payload).toContain("[PII_NAME_1]");
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-start", id: "answer" });
            for (const delta of ["Olá [P", "II_NAME_", "1]", "."]) {
              controller.enqueue({ type: "text-delta", id: "answer", delta });
            }
            controller.enqueue({ type: "text-end", id: "answer" });
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  });
  const streamModel = withZdrTextPolicy(streamMock, provider, {
    allowlist,
    deidentifierModel: detector(
      ["Ana Pessoa", "Bruna Santos"].map((text) => ({ text, category: "name" })),
    ),
    contextPii: { patientNames: ["Ana Pessoa", "Bruna Santos"] },
  });
  const streamed = await Promise.all(
    ["Ana Pessoa", "Bruna Santos"].map(async (prompt) => {
      const result = streamText({ model: streamModel, prompt, maxRetries: 0 });
      const chunks = [];
      for await (const chunk of result.textStream) chunks.push(chunk);
      return chunks.join("");
    }),
  );
  expect(streamed).toEqual(["Olá Ana Pessoa.", "Olá Bruna Santos."]);
});

test("Cloud ZDR fails closed on missing/remote deidentifiers, invalid responses, missed names, allowlist violations and audio", async () => {
  const cloud = responses({});
  for (const role of ["scribe", "score_router", "rx_selector"]) {
    expect(() =>
      makeModelRegistry({ [role]: provider }, { allowlist, models: { [role]: cloud } }),
    ).toThrow(ZdrPolicyViolationError);
  }
  expect(() => withZdrTextPolicy(cloud, provider, { allowlist })).toThrow(ZdrPolicyViolationError);
  expect(cloud.doGenerateCalls).toHaveLength(0);
  expect(cloud.doStreamCalls).toHaveLength(0);

  const remoteModels = { deidentifier: detector([]) };
  for (const deidentifier of [
    provider,
    { kind: "local", baseUrl: "https://other.example.invalid/v1", model: "offline" } as const,
  ]) {
    expect(() => makeModelRegistry({ deidentifier }, { allowlist, models: remoteModels })).toThrow(
      ZdrPolicyViolationError,
    );
  }
  expect(remoteModels.deidentifier.doGenerateCalls).toHaveLength(0);

  for (const text of [
    "invalid JSON",
    '{"entities":[{"text":"Ana Pessoa","category":"wrong"}]}',
    '{"entities":[],"extra":true}',
    '{"entities":[{"text":"","category":"name"}]}',
    undefined,
  ]) {
    const local = new MockLanguageModelV4({
      doGenerate: async () => {
        if (text === undefined) throw new Error("Modelo local indisponível.");
        return textResponse(text);
      },
    });
    const innerCloud = responses({});
    const model = withZdrTextPolicy(innerCloud, provider, {
      allowlist,
      deidentifierModel: local,
    });
    await expect(
      generateText({ model, prompt: "Ana Pessoa relata tosse." }),
    ).rejects.toBeInstanceOf(ZdrPolicyViolationError);
    expect(local.doGenerateCalls).toHaveLength(1);
    expect(innerCloud.doGenerateCalls).toHaveLength(0);
  }

  const missedCloud = responses({});
  const missedDetector = detector([]);
  const missedModel = withZdrTextPolicy(missedCloud, provider, {
    allowlist,
    contextPii: { patientNames: ["Ágata Pessoa"] },
    deidentifierModel: missedDetector,
  });
  await expect(
    generateText({ model: missedModel, prompt: "AGATA PESSOA relata tosse.", maxRetries: 0 }),
  ).rejects.toBeInstanceOf(ZdrPolicyViolationError);
  expect(missedDetector.doGenerateCalls).toHaveLength(1);
  const partialName = withZdrTextPolicy(missedCloud, provider, {
    allowlist,
    contextPii: { contactNames: ["Ágata Pessoa"] },
    deidentifierModel: detector([{ text: "Ágata", category: "name" }]),
  });
  await expect(
    generateText({ model: partialName, prompt: "Ágata Pessoa", maxRetries: 0 }),
  ).rejects.toBeInstanceOf(ZdrPolicyViolationError);
  expect(missedCloud.doGenerateCalls).toHaveLength(0);

  for (const patch of [
    { baseUrl: "https://unlisted.test/v1" },
    { baseUrl: "https://clinic.test/other" },
    { baseUrl: "https://clinic.test:9443/v1" },
    { baseUrl: "http://clinic.test/v1" },
    { zdrAllowlistId: "unknown" },
    { model: "unknown" },
    { baseUrl: "invalid URL" },
    { requireDeidentification: false },
  ]) {
    const unsafe = Object.assign({}, provider, patch);
    expect(() => assertZdrPolicy(unsafe, allowlist)).toThrow(ZdrPolicyViolationError);
    expect(() =>
      makeModelRegistry(
        { scribe: unsafe },
        { allowlist, models: { scribe: responses({}), deidentifier: detector([]) } },
      ),
    ).toThrow(ZdrPolicyViolationError);
  }

  const audioMock = responses({});
  const audioModel = withZdrTextPolicy(audioMock, provider, {
    allowlist,
    deidentifierModel: detector([]),
  });
  await expect(
    generateText({
      model: audioModel,
      maxRetries: 0,
      messages: [
        {
          role: "user",
          content: [{ type: "file", data: new Uint8Array([1, 2, 3]), mediaType: "audio/wav" }],
        },
      ],
    }),
  ).rejects.toBeInstanceOf(ZdrPolicyViolationError);
  expect(audioMock.doGenerateCalls).toHaveLength(0);
});

test("injected cloud models cannot bypass the ZDR route transform or managed authorization", () => {
  const openRouterProvider = {
    kind: "cloud_zdr",
    providerId: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "model/example",
    apiKeyRef: "TEST",
    zdrAllowlistId: "approved",
    requireDeidentification: true,
  } satisfies CloudZdrProvider;
  const openRouterAllowlist = [
    {
      id: "approved",
      providerId: "openrouter",
      baseUrl: openRouterProvider.baseUrl,
      models: ["model/example"],
      openRouter: {
        strictZdrVerified: true as const,
        approvedCredentialRef: "TEST",
        providers: ["approved/endpoint"],
      },
    },
  ];
  const cloud = responses({});
  expect(() =>
    makeModelRegistry(
      { scribe: openRouterProvider },
      {
        allowlist: openRouterAllowlist,
        models: { scribe: cloud, deidentifier: detector([]) },
      },
    ),
  ).toThrow(ZdrPolicyViolationError);
  expect(() =>
    makeModelRegistry(
      { scribe: provider },
      {
        allowlist,
        models: { scribe: cloud, deidentifier: detector([]) },
        authorizeCloudRequest: () => "",
      },
    ),
  ).toThrow(ZdrPolicyViolationError);
  expect(cloud.doGenerateCalls).toHaveLength(0);
  expect(cloud.doStreamCalls).toHaveLength(0);
});

test("reduced reasoning stays off unless an injected local model explicitly opts in", () => {
  expect(makeModelRegistry({}, {}).experimentalAdaptiveScoreReasoning).toBe(false);
  expect(
    makeModelRegistry({}, { experimentalAdaptiveScoreReasoning: true })
      .experimentalAdaptiveScoreReasoning,
  ).toBe(false);
  expect(
    makeModelRegistry(
      { scribe: provider },
      {
        allowlist,
        experimentalAdaptiveScoreReasoning: true,
        models: { scribe: responses({}), deidentifier: detector([]) },
      },
    ).experimentalAdaptiveScoreReasoning,
  ).toBe(false);
  expect(
    makeModelRegistry(
      { scribe: { kind: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "local-model" } },
      {
        experimentalAdaptiveScoreReasoning: true,
        models: { scribe: responses({}) },
      },
    ).experimentalAdaptiveScoreReasoning,
  ).toBe(true);
});

test("scribe writes grounded prose anamnesis, rejects uncited sections, preserves manual text and emits conflicts", async () => {
  const model = responses({
    sections: [
      {
        section: "sintoma",
        content: "Paciente refere dor intensa durante a avaliação.",
        citations: [{ turnIndex: 0, excerpt: "dor intensa" }],
      },
      {
        section: "adicional",
        content: "Seção sem evidência válida no áudio.",
        citations: [{ turnIndex: 1, excerpt: "texto inventado" }],
      },
      {
        section: "sinais",
        content: "Relata tosse no interrogatório sintomatológico.",
        citations: [{ turnIndex: 1, excerpt: "tosse" }],
      },
      {
        section: "História da doença atual",
        content: "Paciente refere tosse. Paciente refere tosse de início recente.",
        citations: [{ turnIndex: 1, excerpt: "Paciente refere tosse." }],
      },
    ],
  });
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { scribe: model } }),
  );
  const proposal = await Effect.runPromise(
    Effect.gen(function* () {
      const scribe = yield* ScribeService;
      return yield* scribe.draft({
        encounterId,
        patientId,
        manualSections: { sintoma: "  sem dor\n", sinais: "" },
        structuredChartSections: { sintoma: "dor leve", sinais: "febre" },
        templateSections: ["História da doença atual", "Conduta"],
        transcriptTurns: [
          { turnId, text: "Paciente refere dor intensa.", startedAtMs: 120, speaker: "patient" },
          {
            turnId: TranscriptTurnId.make("turn-test-two"),
            text: "Paciente refere tosse.",
            startedAtMs: 150,
            speaker: "patient",
          },
        ],
      });
    }).pipe(Effect.provide(ScribeServiceLive.pipe(Layer.provide(registry)))),
  );
  expect(Schema.is(ScribeDraftProposal)(proposal)).toBe(true);
  expect(proposal.sections).toEqual({
    sintoma: "  sem dor\n",
    sinais: "febre",
    "História da doença atual": "Paciente refere tosse.",
  });
  expect(proposal.grounding?.claims).toContainEqual(
    expect.objectContaining({
      status: "held",
      text: "Paciente refere tosse de início recente.",
      reason: "insufficient_support",
    }),
  );
  expect(proposal.sections["adicional"]).toBeUndefined();
  expect(
    proposal.conflicts.map(({ competingSource, competingValue, resolution }) => [
      competingSource,
      competingValue,
      resolution,
    ]),
  ).toEqual([
    ["structured_chart", "dor leve", "kept_manual"],
    ["audio_transcript", "Paciente refere dor intensa durante a avaliação.", "kept_manual"],
  ]);
  expect(proposal.conflicts[1]?.evidence).toEqual({
    sourceKind: "audio_transcript",
    sourceId: turnId,
    excerpt: "dor intensa",
    timestampMs: 120,
  });
  const request = model.doGenerateCalls[0]!;
  const prompt = JSON.stringify(request.prompt);
  expect(prompt.split("Paciente refere dor intensa.")).toHaveLength(2);
  expect(prompt.split("Paciente refere tosse.")).toHaveLength(2);
  expect(prompt).toContain("[T0P0]");
  expect(prompt).toContain("[T1P0]");
  expect(JSON.stringify(request.responseFormat)).not.toContain("pendingReview");
});

const openMedDetector = async (texts: readonly string[]) =>
  texts.some((item) => item.includes("Ana Pessoa"))
    ? [{ text: "Ana Pessoa", category: "name" as const }]
    : [];

test("OpenMed-PII detector and d1-2B decision model route scores, extract via scribe fallback, select Rx and protect Cloud ZDR", async () => {
  const redacted = await deidentifyWithDetector(
    "Paciente Ana Pessoa relata febre há 3 dias.",
    openMedDetector,
    { patientNames: ["Ana Pessoa"] },
  );
  expect(redacted.text).toBe("Paciente [PII_NAME_1] relata febre há 3 dias.");
  expect(reidentifyText(redacted.text, redacted.map)).toBe(
    "Paciente Ana Pessoa relata febre há 3 dias.",
  );

  const fullName = "Ana Pessoa Silva";
  const overlapping = await deidentifyWithDetector(fullName, async () => [
    { text: "Ana Pessoa", category: "name" },
    { text: "Pessoa Silva", category: "name" },
  ]);
  expect(overlapping.text).toBe("[PII_NAME_1]");
  expect(reidentifyText(overlapping.text, overlapping.map)).toBe(fullName);

  const boundary = await deidentifyWithDetector(
    "Anamnese da paciente Ana com análise de hemograma.",
    async () => [{ text: "Ana", category: "name" }],
  );
  expect(boundary.text).toBe("Anamnese da paciente [PII_NAME_1] com análise de hemograma.");
  expect(reidentifyText(boundary.text, boundary.map)).toBe(
    "Anamnese da paciente Ana com análise de hemograma.",
  );

  const cloudSpy = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      expect(JSON.stringify(prompt)).not.toContain("Ana Pessoa");
      return textResponse("Resumo para [PII_NAME_1].");
    },
  });
  const openMedRegistry = makeModelRegistry(
    { deidentifier: { kind: "openmed_pii" }, scribe: provider },
    { allowlist, openMedPiiDetector: openMedDetector, models: { scribe: cloudSpy } },
  );
  const wrapped = await Effect.runPromise(
    openMedRegistry.get("scribe", { patientNames: ["Ana Pessoa"] }),
  );
  expect((await generateText({ model: wrapped, prompt: "Ana Pessoa com tosse." })).text).toBe(
    "Resumo para Ana Pessoa.",
  );

  const decisionInputs: string[] = [];
  const d1Mock: DecisionModel = {
    decide: (state, questions) => {
      decisionInputs.push(state);
      return Effect.succeed(
        Object.fromEntries(
          Object.keys(questions).map((key) => [
            key,
            {
              type: "noul" as const,
              noul:
                key === "respiratory-oxygenation" ||
                key === "curb-65" ||
                key === "pneumonia-comunitaria" ||
                key === "outpatient:pneumologia"
                  ? 0.92
                  : 0.08,
            },
          ]),
        ),
      );
    },
  };
  const acousticInput = {
    sourceKind: "audio_transcript",
    sourceId: "recording",
    text: "Pneumonia. Tosse.",
    uncertainties: [
      {
        id: "u-cough-routing",
        kind: "substitution",
        surfaceText: "Tosse",
        alternatives: [{ text: "Dor", supportCount: 1, beamSize: 4, deltaScore: 0.01 }],
        wordConfidence: 0.88,
        triggerReasons: ["tight_beam_tie"],
        startMs: 0,
        endMs: 80,
        startChar: 11,
        endChar: 16,
      },
    ],
  } as const;
  const extractorMock = responses({
    fields: [
      { field: "mode", value: "curb-65", excerpt: "CURB-65", state: "Confirmed", sourceIndex: 0 },
      { field: "confusion", state: "ExplicitlyDenied", sourceIndex: 0, excerpt: "Nega confusão" },
      { field: "respiratoryRate", value: 24, excerpt: "FR 24", state: "Confirmed", sourceIndex: 0 },
      {
        field: "systolicBloodPressure",
        value: 110,
        excerpt: "PAS 110",
        state: "Confirmed",
        sourceIndex: 0,
      },
      {
        field: "diastolicBloodPressure",
        value: 70,
        excerpt: "PAD 70",
        state: "Confirmed",
        sourceIndex: 0,
      },
      { field: "ageYears", value: 72, excerpt: "idade 72", state: "Confirmed", sourceIndex: 0 },
      {
        field: "urea",
        value: { value: 5, unit: "mmol-l" },
        excerpt: "ureia 5 mmol/L",
        state: "Confirmed",
        sourceIndex: 0,
      },
    ],
  });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const decisionRegistry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry(
        { score_router: { kind: "d1_2b" }, rx_selector: { kind: "d1_2b" } },
        { d1DecisionModel: d1Mock, models: { scribe: extractorMock } },
      ),
    );
    const scoreLayer = scorePipelineLayer(adapter).pipe(Layer.provide(decisionRegistry));
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        return yield* score.propose({
          encounterId,
          patientId,
          sources: [
            {
              sourceKind: "manual_note",
              sourceId: "note",
              text: "Pneumonia. CURB-65. Nega confusão. FR 24; PAS 110; PAD 70; idade 72; ureia 5 mmol/L.",
            },
            acousticInput,
          ],
        });
      }).pipe(Effect.provide(scoreLayer)),
    );
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      calculatorId: "curb-65",
      kind: "computable",
      numericScore: 1,
    });
    expect(extractorMock.doGenerateCalls).toHaveLength(1);
    const extractionPrompt = JSON.stringify(extractorMock.doGenerateCalls[0]?.prompt);
    expect(extractionPrompt).toContain("<amb id=");
    expect(extractionPrompt).toContain("u-cough-routing");
    expect(decisionInputs).toHaveLength(2);
    expect(decisionInputs[0]).toContain("Fonte 1 (audio_transcript): Pneumonia. Tosse.");
    expect(decisionInputs.every((input) => !input.includes("<amb"))).toBe(true);

    const rxProposals = await Effect.runPromise(
      Effect.gen(function* () {
        const rx = yield* RxSuggestionPipeline;
        return yield* rx.propose({
          clinicalContext: "Tosse produtiva, febre e pneumonia comunitária.",
          patient: {
            patientId,
            encounterId,
            ageYears: 72,
            sex: "male",
            serumCreatinineMgDl: 0.9,
            activeAllergies: [],
            activeMedications: [],
          },
          now: date,
        });
      }).pipe(
        Effect.provide(
          RxSuggestionPipelineLive.pipe(
            Layer.provide(Layer.merge(decisionRegistry, RxProtocolPortLive)),
          ),
        ),
      ),
    );
    expect(rxProposals.map(({ protocolId }) => String(protocolId))).toEqual([
      "pneumonia-comunitaria",
    ]);
  } finally {
    await adapter.dispose?.();
  }
});

const confirmed = (field: string, value: unknown, excerpt: string) => ({
  field,
  value,
  excerpt,
  state: "Confirmed",
  sourceIndex: 0,
});

function voiceChoice(
  id: string,
  surfaceText: string,
  text: string,
  startChar: number,
): AcousticUncertainty {
  return {
    id,
    kind: surfaceText ? "substitution" : "deletion",
    surfaceText,
    alternatives: [{ text, supportCount: 1, beamSize: 4, deltaScore: 0.01 }],
    wordConfidence: surfaceText ? 0.92 : null,
    triggerReasons: [surfaceText ? "tight_beam_tie" : "gap_candidate"],
    startMs: 100,
    endMs: 200,
    startChar,
    endChar: startChar + surfaceText.length,
  };
}

test("ambiguous MedCalc measurements retain their source, missing gaps stay missing, and the physician's documented measurement takes precedence", async () => {
  const audio = {
    sourceKind: "audio_transcript" as const,
    sourceId: "turn-1",
    text: "FR 32.",
    uncertainties: [voiceChoice("u-resp", "32", "22", 3)],
  };
  const model = responses(
    { fields: [confirmed("respiratoryRate", 32, "FR 32")], resolvedByDoctorNoteIds: ["inventado"] },
    { fields: [] },
    { fields: [{ ...confirmed("respiratoryRate", 32, "FR 32"), sourceIndex: 1 }] },
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const [first, missing, noted] = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const get = (sources: Parameters<typeof score.extractCalculators>[0]["sources"]) =>
          score
            .extractCalculators({ encounterId, patientId, sources }, ["curb-65"])
            .pipe(Effect.map((cards) => cards[0]));
        return [
          yield* get([audio]),
          yield* get([
            { ...audio, text: "FR .", uncertainties: [voiceChoice("u-lacuna", "", "22", 3)] },
          ]),
          yield* get([audio, { sourceId: "nota", sourceKind: "manual_note", text: "FR 22." }]),
        ];
      }).pipe(
        Effect.provide(
          scorePipelineLayer(adapter).pipe(
            Layer.provide(
              Layer.succeed(
                ModelRegistry,
                makeModelRegistry({}, { models: { score_extractor: model } }),
              ),
            ),
          ),
        ),
      ),
    );
    expect(first?.fields.respiratoryRate).toMatchObject({
      state: "Confirmed",
      value: 32,
      evidence: { excerpt: "FR 32." },
      pendingReview: [{ uncertaintyId: "u-resp", targetPath: "fields.respiratoryRate" }],
    });
    expect(first?.pendingReview).toEqual(first?.fields.respiratoryRate?.pendingReview);
    expect(first?.resolvedByDoctorNoteIds ?? []).toEqual([]);
    expect(missing?.fields.respiratoryRate).toMatchObject({
      state: "Missing",
      pendingReview: [{ uncertaintyId: "u-lacuna" }],
    });
    expect(noted?.fields.respiratoryRate).toMatchObject({
      state: "Confirmed",
      value: 22,
      evidence: { sourceKind: "manual_note", sourceId: "nota" },
    });
    expect(noted?.pendingReview ?? []).toEqual([]);
    expect(noted?.resolvedByDoctorNoteIds).toEqual(["u-resp"]);
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("<amb");
  } finally {
    await adapter.dispose?.();
  }
});

test("reviewed calculator fields retain their units and categorical choices and reject an incompatible respiratory unit", async () => {
  const text = "CURB-65. FR 32. Ureia 7 mmol/L.";
  const fields = [
    confirmed("mode", "curb-65", "CURB-65"),
    confirmed("respiratoryRate", 32, "FR 32"),
    confirmed("urea", { value: 7, unit: "mmol-l" }, "Ureia 7 mmol/L"),
  ];
  const source = {
    sourceKind: "audio_transcript" as const,
    sourceId: "reviewed-source",
    text,
    uncertainties: [
      voiceChoice("mode", "CURB-65", "CRB-65", 0),
      voiceChoice("rr", "32", "22", text.indexOf("32")),
      voiceChoice("urea", "7", "4", text.indexOf("7")),
    ],
  };
  const adapter = createNativeLeanEngineAdapter();
  try {
    const updated = await Effect.runPromise(
      Effect.gen(function* () {
        const scores = yield* ScorePipeline;
        const [card] = yield* scores.extractCalculators(
          { patientId, encounterId, sources: [source] },
          ["curb-65"],
        );
        if (!card) throw new Error("Missing fixture proposal");
        expect(card.pendingReview?.map((item) => item.uncertaintyId).toSorted()).toEqual([
          "mode",
          "rr",
          "urea",
        ]);
        return yield* scores.recalculateReviewed(
          card,
          [
            {
              ...source,
              uncertainties: source.uncertainties.map((span) =>
                Object.assign({}, span, {
                  status: "edited_manual" as const,
                  chosenText: span.id === "rr" ? "22 bpm" : span.alternatives[0]!.text,
                }),
              ),
            },
          ],
          ProposalId.make("reviewed"),
        );
      }).pipe(
        Effect.provide(
          scorePipelineLayer(adapter).pipe(
            Layer.provide(
              Layer.succeed(
                ModelRegistry,
                makeModelRegistry({}, { models: { score_extractor: responses({ fields }) } }),
              ),
            ),
          ),
        ),
      ),
    );
    expect(updated).toMatchObject({
      kind: "partial",
      pendingReview: [],
      fields: {
        mode: { state: "Confirmed", value: "crb-65" },
        respiratoryRate: { state: "Missing" },
        urea: { state: "Confirmed", value: { value: 4, unit: "mmol-l" } },
      },
    });
    expect(updated).not.toHaveProperty("numericScore");
  } finally {
    await adapter.dispose?.();
  }
});

test("explicit calculator execution preserves missing/denied states, requires mode inputs and evaluates through MCP", async () => {
  const clinicalText =
    "CURB-65. Sem dispneia. Nega confusão. FR 22; PAS 120; PAD 70; idade 70; ureia 5 mmol/L. Sem dados sobre câncer ativo.";
  const model = responses(
    {
      fields: [
        confirmed("mode", "curb-65", "CURB-65"),
        { field: "confusion", state: "ExplicitlyDenied", sourceIndex: 0, excerpt: "Sem dispneia" },
        { field: "confusion", state: "ExplicitlyDenied", sourceIndex: 0, excerpt: "Nega confusão" },
        { ...confirmed("respiratoryRate", 32, "FR 32"), sourceIndex: 1 },
        confirmed("respiratoryRate", 22, "FR 22"),
        confirmed("systolicBloodPressure", 120, "PAS 120"),
        confirmed("diastolicBloodPressure", 70, "PAD 70"),
        confirmed("ageYears", 70, "idade 70"),
        confirmed("urea", { value: 5, unit: "mmol-l" }, "ureia 5 mmol/L"),
      ],
    },
    { fields: [confirmed("troponin", 2, "troponina 2"), confirmed("age", 2, "idade 70")] },
    {
      fields: [
        {
          field: "activeCancer",
          state: "ExplicitlyDenied",
          sourceIndex: 0,
          excerpt: "Sem dados sobre câncer ativo",
        },
      ],
    },
    { fields: [] },
    { fields: [confirmed("mode", "curb-65", "CURB-65")] },
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        return yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              { sourceKind: "audio_transcript", sourceId: "turn", text: "FR 32." },
              { sourceKind: "manual_note", sourceId: "note", text: clinicalText },
            ],
          },
          ["curb-65", "heart-score", "padua", "qtc"],
        );
      }).pipe(Effect.provide(layer)),
    );
    expect(cards.map(({ calculatorId }) => String(calculatorId))).toEqual([
      "curb-65",
      "heart-score",
      "padua",
      "qtc",
    ]);
    expect(model.doGenerateCalls).toHaveLength(4);
    const [curb, heart, padua] = cards;
    expect(Schema.is(ComputableScoreCard)(curb)).toBe(true);
    expect(curb).toMatchObject({
      kind: "computable",
      scoreDisplay: "1",
      numericScore: 1,
      severity: "low",
      engineStamp: { engine: "medcalc-lean" },
    });
    if (curb?.kind !== "computable" || heart?.kind !== "partial" || padua?.kind !== "partial") {
      throw new Error("Unexpected score cards");
    }
    expect(curb.references.some(({ citation }) => citation.includes("Lim WS"))).toBe(true);
    expect(curb.fields["confusion"]).toMatchObject({
      state: "ExplicitlyDenied",
      evidence: { excerpt: "Nega confusão." },
    });
    expect(curb.fields["respiratoryRate"]).toMatchObject({
      state: "Confirmed",
      value: 22,
      evidence: { sourceKind: "manual_note" },
    });
    expect(Schema.is(PartialScoreCard)(heart)).toBe(true);
    expect(heart.missingFieldIds).toContain("troponin");
    expect(heart.fields["troponin"]).toEqual({
      state: "Missing",
      evidence: {
        sourceKind: "manual_note",
        sourceId: null,
        checkedSources: ["manual_note:note", "audio_transcript:turn"],
      },
    });
    expect(heart.fields.troponin?.state).toBe("Missing");
    expect(padua.fields.activeCancer?.state).toBe("Missing");

    const partialCards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        return yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [{ sourceKind: "manual_note", sourceId: "note", text: "Solicitado CURB-65." }],
          },
          ["curb-65"],
        );
      }).pipe(Effect.provide(layer)),
    );
    expect(partialCards[0]).toMatchObject({
      kind: "partial",
      fields: { urea: { state: "Missing" } },
    });
    expect(partialCards[0]?.kind === "partial" && partialCards[0].missingFieldIds).toContain(
      "urea",
    );
  } finally {
    await adapter.dispose?.();
  }
});

test("score evidence identifies the specific field, measurement and unit before native evaluation", async () => {
  const routine = "Consulta de rotina";
  const text =
    "Consulta de rotina. Tosse. Nega confusão. FC: 24 bpm. Glicemia: 5 mmol/L. Ureia: 9 mg/dL. PA: 110/70 mmHg. Paciente de 78 anos com tosse.";
  const model = responses(
    {
      fields: ["cutDown", "annoyed", "guilty", "eyeOpener"].map((id) =>
        confirmed(id, true, routine),
      ),
    },
    {
      fields: [
        confirmed("confusion", true, "Tosse"),
        confirmed("confusion", true, "confusão"),
        confirmed("respiratoryRate", 24, "FC: 24 bpm"),
        confirmed("urea", { value: 5, unit: "mmol-l" }, "Glicemia: 5 mmol/L"),
        confirmed("urea", { value: 9, unit: "mmol-l" }, "Ureia: 9 mg/dL"),
        confirmed("ageYears", 78, "78 anos"),
        confirmed("systolicBloodPressure", 70, "PA: 110/70 mmHg"),
        confirmed("diastolicBloodPressure", 70, "PA: 110/70 mmHg"),
      ],
    },
    { fields: [] },
    {
      fields: [
        confirmed(
          "shopping",
          "small-purchases-independent",
          "Compras: Faz pequenas compras sem ajuda.",
        ),
        confirmed("laundry", "small-items-only", "Compras: Faz pequenas compras sem ajuda."),
      ],
    },
    {
      fields: [
        confirmed("hasBsymptoms", true, "Apresenta esplenomegalia sintomática."),
        confirmed("hasSymptomaticSplenomegaly", true, "Apresenta esplenomegalia sintomática."),
      ],
    },
    {
      fields: [
        confirmed("qtMs", 410, "QT: 410 segundos."),
        confirmed("rrMs", 420, "QT: 420 ms."),
        confirmed("qtMs", 420, "QT: 420 ms."),
      ],
    },
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const [cage, curb, cam] = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [{ sourceKind: "manual_note", sourceId: "note", text }],
          },
          ["cage", "curb-65", "cam-icu-delirium"],
        );
        expect(cage?.kind === "partial" && cage.knownFields).toEqual({});
        expect(curb?.kind).toBe("partial");
        expect(curb?.fields).toMatchObject({
          ageYears: { state: "Confirmed", value: 78 },
          diastolicBloodPressure: { state: "Confirmed", value: 70 },
          systolicBloodPressure: { state: "Confirmed", value: 110 },
          respiratoryRate: { state: "Missing" },
          confusion: { state: "ExplicitlyDenied" },
          urea: { state: "Confirmed", value: { value: 9, unit: "mg-dl" } },
        });
        if (cam?.kind !== "partial") throw new Error("Expected a partial CAM-ICU");
        const evidence = { sourceKind: "clinician_input", sourceId: cam.proposalId } as const;
        const complete = (rassScore: number) =>
          score.complete(cam, {
            rassScore: { state: "Confirmed", value: rassScore, evidence },
          });
        expect((yield* Effect.result(complete(-3)))._tag).toBe("Failure");
        const unassessable = yield* complete(-5);
        expect(unassessable.interpretation).toMatch(/não avaliável/iu);
        expect(unassessable.fields["hasAcuteChangeOrFluctuation"]?.state).toBe("Missing");
        const [lawton, gelf, qtc] = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note",
                text: "Compras: Faz pequenas compras sem ajuda. Apresenta esplenomegalia sintomática. QT: 410 segundos. QT: 420 ms.",
              },
            ],
          },
          ["lawton", "criterios-gelf-linfoma-folicular", "qtc"],
        );
        expect(lawton?.kind === "partial" && Object.keys(lawton.knownFields)).toEqual(["shopping"]);
        expect(gelf?.kind === "partial" && Object.keys(gelf.knownFields)).toEqual([
          "hasSymptomaticSplenomegaly",
        ]);
        expect(qtc?.kind === "partial" && Object.keys(qtc.knownFields)).toEqual(["qtMs"]);
        expect(qtc?.fields["qtMs"]).toMatchObject({ value: 420 });
      }).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
  } finally {
    await adapter.dispose?.();
  }
});

test.each(["chat", "d1"] as const)(
  "%s routing retains the acoustic allergy review on a renal block",
  async (selector) => {
    const model = responses(
      { ids: ["outpatient:pneumologia"] },
      { ids: ["pneumonia-comunitaria"] },
    );
    const d1DecisionModel: DecisionModel = {
      decide: (context, questions) => {
        const scores: Readonly<Record<string, number>> = {
          "outpatient:pneumologia": 0.82,
          "pneumonia-comunitaria":
            context.startsWith("Pneumonia adquirida na comunidade.") && context.includes("<amb ")
              ? 0.92
              : 0.59,
        };
        return Effect.succeed(
          Object.fromEntries(
            Object.keys(questions).map((id) => [
              id,
              { type: "noul" as const, noul: scores[id] ?? 0 },
            ]),
          ),
        );
      },
    };
    const registry = Layer.succeed(
      ModelRegistry,
      selector === "d1"
        ? makeModelRegistry({ rx_selector: { kind: "d1_2b" } }, { d1DecisionModel })
        : makeModelRegistry({}, { models: { rx_selector: model } }),
    );
    const proposals = await Effect.runPromise(
      Effect.gen(function* () {
        const rx = yield* RxSuggestionPipeline;
        return yield* rx.propose({
          clinicalContext: "Pneumonia adquirida na comunidade",
          sources: [
            {
              sourceKind: "manual_note",
              sourceId: "nota",
              text: "Pneumonia adquirida na comunidade.",
            },
            {
              sourceKind: "audio_transcript",
              sourceId: "audio",
              text: "Relata alergia a amoxicilina.",
              uncertainties: [voiceChoice("u-alergia", "amoxicilina", "amitriptilina", 17)],
            },
          ],
          patient: {
            patientId,
            encounterId,
            pregnant: false,
            activeAllergies: [],
            activeMedications: [],
          },
          now: date,
        });
      }).pipe(
        Effect.provide(
          RxSuggestionPipelineLive.pipe(Layer.provide(Layer.merge(registry, RxProtocolPortLive))),
        ),
      ),
    );
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      protocolId: "pneumonia-comunitaria",
      blocked: true,
      medications: [],
      alerts: expect.arrayContaining([
        expect.objectContaining({ severity: "blocking", code: "renal_data_missing" }),
      ]),
      pendingReview: [
        { uncertaintyId: "u-alergia", targetPath: "protocolId", targetDomain: "prescription" },
      ],
    });
  },
);

test("Rx selection evaluates catalog IDs and live protocols enforce allergy, renal and dose rules", async () => {
  const protocolId = ProtocolId.make("rx-test");
  const protocol: RxProtocol = {
    protocolId,
    name: "Protocolo de teste",
    protocolKind: "outpatient_prescription",
    careSetting: "outpatient",
    specialties: ["Teste"],
    keywords: ["teste"],
    indications: "clinical test",
    auditStatus: "legacy_review",
    issuanceEligible: true,
    version: "1.0.0",
    references: [],
    drugs: [
      {
        dcb: "Teste",
        renameSus: false,
        dose: { value: 1, unit: "mg" },
        route: "teste",
        frequency: "teste",
        duration: "teste",
        renalAdjustments: [],
      },
    ],
  };
  const patient = { patientId, encounterId, activeAllergies: [], activeMedications: [] };
  const proposal: PrescriptionProposal = {
    protocolId,
    patientId,
    encounterId,
    approvalRequired: true,
    blocked: true,
    medications: [],
    proposalId: ProposalId.make("rx-proposal"),
    createdAt: date,
    alerts: [{ code: "TEST", severity: "blocking", message: "Teste" }],
    engineStamp: { engine: "rx-protocols", engineVersion: "1.0.0", computedAt: date },
  };
  const delegated: unknown[] = [];
  const port = Layer.succeed(RxProtocolPort, {
    listProtocols: () => [protocol],
    getProtocol: (id) => (id === protocolId ? protocol : undefined),
    findCandidateProtocols: () => [protocol],
    evaluateProtocol(input) {
      delegated.push(input);
      return Effect.succeed(proposal);
    },
  });
  const model = responses(
    { ids: ["invalid", "outpatient:teste"] },
    { ids: ["invalid", protocolId, protocolId, "ref-anafilaxia"] },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { rx_selector: model } }),
  );
  const proposals = await Effect.runPromise(
    Effect.gen(function* () {
      const rx = yield* RxSuggestionPipeline;
      return yield* rx.propose({ patient, clinicalContext: "Revisão de teste", now: date });
    }).pipe(
      Effect.provide(RxSuggestionPipelineLive.pipe(Layer.provide(Layer.merge(registry, port)))),
    ),
  );
  expect(delegated).toEqual([{ protocolId, patient, now: date }]);
  expect(proposals).toEqual([proposal]);
  expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).not.toContain(patientId);

  const drug = {
    dcb: "hidroxizina",
    renameSus: false,
    dose: { value: 25, unit: "mg" as const },
    route: "oral",
    frequency: "sintética",
    duration: "sintética",
  };
  const audio = {
    sourceKind: "audio_transcript" as const,
    sourceId: "audio",
    text: "Usa hidralazina 25 mg.",
    uncertainties: [voiceChoice("u-droga", "hidralazina", "hidroxizina", 4)],
  };
  const contexts: string[] = [];
  const selector: DecisionModel = {
    decide: (context, questions) => {
      contexts.push(context);
      return Effect.succeed(
        Object.fromEntries(
          Object.keys(questions).map((id) => [id, { type: "noul" as const, noul: 0.99 }]),
        ),
      );
    },
  };
  const decision = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({ rx_selector: { kind: "d1_2b" } }, { d1DecisionModel: selector }),
  );
  const prescriptionFixture = Layer.succeed(RxProtocolPort, {
    listProtocols: () => [protocol],
    findCandidateProtocols: () => [protocol],
    getProtocol: () => protocol,
    evaluateProtocol: () =>
      Effect.succeed({ ...proposal, medications: [drug], alerts: [], blocked: false }),
  });
  const [ambiguous, resolved] = await Effect.runPromise(
    Effect.gen(function* () {
      const rx = yield* RxSuggestionPipeline;
      const get = (notes: string) =>
        rx
          .propose({
            patient,
            clinicalContext: audio.text,
            sources: [
              audio,
              {
                sourceKind: "audio_transcript",
                sourceId: "outro",
                text: "Idade 25 anos.",
                uncertainties: [voiceChoice("u-idade", "25", "35", 6)],
              },
              { sourceKind: "manual_note", sourceId: "nota", text: notes },
            ],
          })
          .pipe(Effect.map((cards) => cards[0]));
      return [yield* get(""), yield* get("Usa hidroxizina 25 mg.")];
    }).pipe(
      Effect.provide(
        RxSuggestionPipelineLive.pipe(Layer.provide(Layer.merge(decision, prescriptionFixture))),
      ),
    ),
  );
  expect(ambiguous?.medications[0]).toMatchObject({
    ...drug,
    pendingReview: [
      { uncertaintyId: "u-droga", targetDomain: "prescription", targetPath: "medications.0" },
    ],
  });
  expect(ambiguous?.pendingReview).toEqual(ambiguous?.medications[0]?.pendingReview);
  expect(resolved?.medications).toEqual([drug]);
  expect(resolved?.pendingReview ?? []).toEqual([]);
  expect(resolved?.resolvedByDoctorNoteIds).toEqual(["u-droga"]);
  expect(contexts[0]).toContain("hidralazina");
  expect(contexts.at(-1)).toContain("Usa hidroxizina 25 mg.");
  expect(contexts.at(-1)).not.toContain("hidralazina");

  for (const fixture of [
    {
      protocolId: "faringoamigdalite-estreptococica",
      clinicalContext: "Faringite",
      creatinine: 0.8,
      activeAllergies: [{ substance: "Beta-lactâmicos" }],
      blockingCode: "cross_reactive_allergy",
    },
    {
      protocolId: "diabetes-tipo-2-inicial",
      clinicalContext: "Diabetes",
      creatinine: 2.5,
      activeAllergies: [],
      blockingCode: "renal_block",
    },
    {
      protocolId: "diabetes-tipo-2-inicial",
      clinicalContext: "Diabetes",
      creatinine: 0.8,
      activeAllergies: [],
      blockingCode: null,
    },
  ]) {
    const group =
      fixture.protocolId === "faringoamigdalite-estreptococica"
        ? "outpatient:otorrinolaringologia-e-oftalmologia"
        : "outpatient:endocrinologia-e-eletrolitos";
    const liveModel = responses({ ids: [group] }, { ids: [fixture.protocolId] });
    const liveRegistry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { rx_selector: liveModel } }),
    );
    const liveProposals = await Effect.runPromise(
      Effect.gen(function* () {
        const rx = yield* RxSuggestionPipeline;
        return yield* rx.propose({
          clinicalContext: fixture.clinicalContext,
          patient: {
            patientId,
            encounterId,
            ageYears: 65,
            sex: "female",
            pregnant: false,
            unstableCreatinine: false,
            kidneyReplacementTherapy: false,
            serumCreatinineMgDl: fixture.creatinine,
            ...(fixture.protocolId === "faringoamigdalite-estreptococica" && {
              egfrMlMin173m2: 80,
              weightKg: 65,
              heightCm: 165,
            }),
            activeAllergies: fixture.activeAllergies,
            activeMedications: [],
          },
          now: date,
        });
      }).pipe(
        Effect.provide(
          RxSuggestionPipelineLive.pipe(
            Layer.provide(Layer.merge(liveRegistry, RxProtocolPortLive)),
          ),
        ),
      ),
    );
    expect(JSON.stringify(liveModel.doGenerateCalls[1]?.prompt)).toContain(
      `Correspondências preliminares: ${fixture.protocolId}`,
    );
    expect(liveProposals).toHaveLength(1);
    const [liveProposal] = liveProposals;
    expect(liveProposal).toMatchObject({
      protocolId: fixture.protocolId,
      patientId,
      encounterId,
      blocked: fixture.blockingCode !== null,
      approvalRequired: true,
      engineStamp: { engine: "medcalc-lean", computedAt: date },
    });
    expect(
      liveProposal?.alerts
        .filter(({ severity }) => severity === "blocking")
        .map(({ code }) => code),
    ).toEqual(fixture.blockingCode ? [fixture.blockingCode] : []);
    expect(liveProposal?.medications.map(({ dcb }) => dcb)).toEqual(
      fixture.blockingCode ? [] : ["cloridrato de metformina"],
    );
  }
});

test("transcription streams previews and a stable final turn, then reconciles speaker asynchronously", async () => {
  const streamId = AudioStreamId.make("audio-test");
  const frames = Stream.succeed(new Uint8Array([3, 7]));
  const layer = transcriptionEngineLayer({
    recognize: (input) =>
      input.frames.pipe(
        Stream.flatMap((frame) => {
          expect([...frame]).toEqual([3, 7]);
          const updates: RecognizedTurn[] = [
            { kind: "interim", text: "Olá", speaker: "unknown", startedAtMs: 0, updatedAtMs: 20 },
            {
              kind: "interim",
              text: "Olá, tudo",
              speaker: "unknown",
              startedAtMs: 0,
              updatedAtMs: 50,
            },
            {
              kind: "final",
              text: "Olá, tudo bem?",
              speaker: "unknown",
              startedAtMs: 0,
              endedAtMs: 70,
            },
          ];
          return Stream.fromIterable(updates);
        }),
      ),
  });
  const program = Effect.gen(function* () {
    const engine = yield* TranscriptionEngine;
    return yield* Stream.runCollect(
      engine.transcribe({ streamId, encounterId, patientId, frames }),
    );
  }).pipe(Effect.provide(layer));
  const events = [...(await Effect.runPromise(program))];
  expect(events.map(({ kind, sequence }) => [kind, sequence])).toEqual([
    ["interim", 0],
    ["interim", 0],
    ["final", 0],
  ]);
  const final = events.find((event) => event.kind === "final");
  if (!final) throw new Error("Missing consolidated turn");
  expect(final.turnId).toBe(TranscriptTurnId.make("audio-test:0"));
  const reconciled = await Effect.runPromise(
    reconcileDiarization([final], async ([turn]) => {
      await Promise.resolve();
      return turn ? new Map([[turn.turnId, "patient"]]) : new Map();
    }),
  );
  expect(reconciled).toEqual([{ ...final, speaker: "patient", diarizationReconciled: true }]);
  expect(final).toMatchObject({ speaker: "unknown", diarizationReconciled: false });
});

test("OCR refinement sends de-identified labels and reads values only from the original line", async () => {
  const report = {
    pages: [{ page: 1, text: "CREA Ana Pessoa: 1,79 mg/dL\nResultado ausente: <0,8", blocks: [] }],
  } as const;
  const cloud = new MockLanguageModelV4({
    doGenerate: async ({ prompt }) => {
      const sent = JSON.stringify(prompt);
      expect(sent).toContain("[PII_NAME_1]");
      expect(sent).not.toMatch(/Ana Pessoa|1,79|mg\/dL|0,8/u);
      return textResponse(
        JSON.stringify({
          choices: [
            { index: 0, analyte: "creatinine" },
            { index: 12, analyte: "potassium" },
          ],
        }),
      );
    },
  });
  const registry = makeModelRegistry(
    { scribe: provider },
    {
      allowlist,
      models: { scribe: cloud, deidentifier: detector([{ text: "Ana Pessoa", category: "name" }]) },
    },
  );
  const labels = await Effect.runPromise(
    refineLabLabels(report, contextPii).pipe(Effect.provideService(ModelRegistry, registry)),
  );
  const { rows } = extractReportLabs(report, "sample", labels);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    analyte: "creatinine",
    value: 1.79,
    unit: "mg/dL",
    collectionDate: null,
    evidence: { page: 1, excerpt: "CREA Ana Pessoa: 1,79 mg/dL" },
  });
});

test("unambiguous electrolyte aliases retain original units and avoid unnecessary AI classification", async () => {
  const report = {
    pages: [
      {
        page: 1,
        text: "Data da coleta: 15/01/2026\nK sérico: 4,2 mmol/L\nNa sérico: 138 mmol/L\nReferência: 3,5 mmol/L",
        blocks: [],
      },
    ],
  } as const;
  const model = responses({ choices: [] });
  const registry = makeModelRegistry({}, { models: { scribe: model } });
  const aliases = await Effect.runPromise(
    refineLabLabels(report, {}).pipe(Effect.provideService(ModelRegistry, registry)),
  );
  expect(model.doGenerateCalls).toHaveLength(0);
  expect(
    extractReportLabs(report, "synthetic-lab", aliases).rows.map(({ analyte, value, unit }) => ({
      analyte,
      value,
      unit,
    })),
  ).toEqual([
    { analyte: "potassium", value: 4.2, unit: "mmol/L" },
    { analyte: "sodium", value: 138, unit: "mmol/L" },
  ]);
});

test("exact clinician observations recover omitted score inputs but same-authority disagreements remain missing", async () => {
  const model = responses({ fields: [] }, { fields: [confirmed("respiratoryRate", 22, "FR 22")] });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const base = { encounterId, patientId };
        const first = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note",
                text: "CURB-65. Idade 70; FR 22; PAS 120; PAD 70; nega confusão; ureia 5 mmol/L.",
              },
              {
                sourceKind: "audio_transcript",
                sourceId: "audio",
                text: "FR 32; ureia 15 mmol/L.",
              },
            ],
          },
          ["curb-65"],
        );
        const second = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              { sourceKind: "manual_note", sourceId: "note", text: "FR 22." },
              { sourceKind: "manual_note", sourceId: "another", text: "FR 32." },
            ],
          },
          ["curb-65"],
        );
        return [first[0], second[0]];
      }).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(cards[0]).toMatchObject({
      kind: "computable",
      numericScore: 1,
      fields: {
        respiratoryRate: { state: "Confirmed", value: 22 },
        urea: { state: "Confirmed", value: { value: 5, unit: "mmol-l" } },
      },
    });
    expect(cards[1]).toMatchObject({
      kind: "partial",
      fields: { respiratoryRate: { state: "Missing" } },
    });
  } finally {
    await adapter.dispose?.();
  }
});

test("registered identifiers split across whitespace fail closed even if the detector misses them", async () => {
  for (const text of ["Pessoa\nInventada", String.raw`Pessoa\nInventada`, "PESSOA   INVENTADA"]) {
    const context = { patientNames: ["Pessoa Inventada"] };
    await expect(deidentifyWithDetector(text, async () => [], context)).rejects.toBeInstanceOf(
      ZdrPolicyViolationError,
    );
    const result = await deidentifyWithDetector(
      text,
      async () => [{ text, category: "name" }],
      context,
    );
    expect(result.text).toBe("[PII_NAME_1]");
    expect(reidentifyText(result.text, result.map)).toBe(text);
  }
});

test("calculator evidence preserves complete cited clauses, known structured results and partial PHQ item-nine warnings", async () => {
  const model = responses({ fields: [] }, { fields: [] }, { fields: [] }, { fields: [] });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const base = { encounterId, patientId };
        const gcs = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "gcs",
                text: "Glasgow: abertura ocular 3; resposta motora 6; resposta verbal não testável por intubação.",
              },
            ],
          },
          ["gcs"],
        );
        const a1c = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              { sourceKind: "lab_result", sourceId: "lab", text: "HbA1c atual: 6,4%." },
              { sourceKind: "audio_transcript", sourceId: "old", text: "No ano passado foi 9,4%." },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        );
        const qtc = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note",
                text: "QT: 442 ms; duração do QRS 92 ms. FC e RR não aferidos.",
              },
            ],
          },
          ["qtc"],
        );
        const phq = yield* score.extractCalculators(
          {
            ...base,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "form",
                text: "Pouco interesse ou prazer em fazer as coisas: Vários dias; Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
              },
            ],
          },
          ["phq-9"],
        );
        return [gcs[0], a1c[0], qtc[0], phq[0]];
      }).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(cards[0]?.fields).toMatchObject({
      eye: { state: "Confirmed", value: 3 },
      motor: { state: "Confirmed", value: 6 },
      verbal: { state: "Confirmed", value: "intubated" },
    });
    expect(cards[1]?.fields.hba1cPercent).toMatchObject({
      state: "Confirmed",
      value: 6.4,
      evidence: { sourceKind: "lab_result" },
    });
    expect(cards[2]?.fields.qrsDurationMs).toMatchObject({ state: "Confirmed", value: 92 });
    expect(cards[2]?.kind).toBe("partial");
    expect(cards[3]?.kind).toBe("partial");
    expect(cards[3]).not.toHaveProperty("numericScore");
    expect(cards[3]).not.toHaveProperty("scoreDisplay");
    expect(cards[3]?.fields.interest).toMatchObject({ state: "Confirmed", value: 1 });
    expect(cards[3]?.fields.selfHarm).toMatchObject({ state: "Confirmed", value: 1 });
    expect(
      cards[3]?.kind === "partial" &&
        cards[3].interimInterpretation?.warnings?.some((w) => w.level === "danger"),
    ).toBe(true);
  } finally {
    await adapter.dispose?.();
  }
});

test("automatic calculator selection never invokes a generative model without a decision model", async () => {
  const model = responses({ ids: ["curb-65"] });
  const layer = scorePipelineLayer().pipe(
    Layer.provide(
      Layer.succeed(
        ModelRegistry,
        makeModelRegistry({}, { models: { score_router: model, scribe: model } }),
      ),
    ),
  );
  const result = Effect.runPromise(
    Effect.gen(function* () {
      const score = yield* ScorePipeline;
      return yield* score.propose({
        encounterId,
        patientId,
        sources: [{ sourceKind: "manual_note", sourceId: "note", text: "Pneumonia. CURB-65." }],
      });
    }).pipe(Effect.provide(layer)),
  );
  await expect(result).rejects.toThrow("modelo de decisão");
  expect(model.doGenerateCalls).toHaveLength(0);
});

test("dated distinct observations retain the cited measurement and its source provenance", async () => {
  const model = responses({ fields: [confirmed("hba1cPercent", 6.4, "HbA1c: 6,4%")] });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const layer = scorePipelineLayer(adapter).pipe(
      Layer.provide(
        Layer.succeed(ModelRegistry, makeModelRegistry({}, { models: { score_extractor: model } })),
      ),
    );
    const cards = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "lab_result",
                sourceId: "current",
                text: "HbA1c: 6,4%",
                observedAt: "2026-06-13",
              },
              {
                sourceKind: "lab_result",
                sourceId: "older",
                text: "HbA1c: 9,4%",
                observedAt: "2025-06-13",
              },
              {
                sourceKind: "audio_transcript",
                sourceId: "speaker",
                text: "Meu irmão tinha HbA1c 10%.",
                speaker: "companion",
                observedAt: date,
                timestampMs: 300,
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        ),
      ).pipe(Effect.provide(layer)),
    );
    expect(cards[0]?.fields.hba1cPercent).toMatchObject({
      state: "Confirmed",
      value: 6.4,
      evidence: { sourceId: "current", observedAt: "2026-06-13" },
    });
    expect(cards[0]).toHaveProperty("engineResult");
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("falante=companion");
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("data=2025-06-13");
  } finally {
    await adapter.dispose?.();
  }
});

test("a broad quote is reduced to the actual supporting clause and cannot change measurement units", async () => {
  const text = "Consulta de rotina; FR 22 irpm; Ureia: 9 mg/dL; FC 78 bpm.";
  const model = responses({
    fields: [
      confirmed("respiratoryRate", 22, text),
      confirmed("urea", { value: 9, unit: "mmol-l" }, text),
      confirmed("confusion", true, text),
    ],
  });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const cards = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [{ sourceKind: "audio_transcript", sourceId: "turn", text }],
          },
          ["curb-65"],
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(cards[0]?.fields.respiratoryRate).toMatchObject({
      state: "Confirmed",
      value: 22,
      evidence: { excerpt: "FR 22 irpm" },
    });
    expect(cards[0]?.fields.urea?.state).toBe("Missing");
    expect(cards[0]?.fields.confusion?.state).toBe("Missing");
  } finally {
    await adapter.dispose?.();
  }
});

test("an unavailable PHQ-9 interim engine result leaves a visible partial card without a score", async () => {
  const native = createNativeLeanEngineAdapter();
  const adapter = {
    ...native,
    evaluate: async () => {
      throw new Error("Engine unavailable");
    },
  };
  const model = responses({ fields: [] });
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const cards = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note",
                text: "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
              },
            ],
          },
          ["phq-9"],
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(cards[0]).toMatchObject({
      kind: "partial",
      interimUnavailable: true,
      fields: { selfHarm: { state: "Confirmed", value: 1 } },
    });
    expect(cards[0]).not.toHaveProperty("numericScore");
    expect(cards[0]).not.toHaveProperty("interimInterpretation");
  } finally {
    await native.dispose?.();
  }
});

test("semantic Scribe maps lab and vital conflicts to structured_chart and keys conflicts by field key", async () => {
  const fieldKey = "Pressão arterial [campo:12345678-1234-4123-8123-123456789012]";
  const labFieldKey = "Creatinina [campo:22345678-1234-4123-8123-123456789012]";
  const model = responses(
    {
      fields: [
        { id: 1, status: "filled", text: "120/80 mmHg", sources: [1] },
        { id: 2, status: "filled", text: "1,1 mg/dL", sources: [1] },
      ],
    },
    {
      fields: [
        {
          id: 1,
          status: "filled",
          fulfillment: "complete",
          text: "120/80 mmHg",
          sources: [1],
          reason: "Anotação manual prevalece sobre sinal vital.",
          conflicts: [{ preferred: 1, competing: 2 }],
          uncertainties: [],
        },
        {
          id: 2,
          status: "filled",
          fulfillment: "complete",
          text: "1,1 mg/dL",
          sources: [1],
          reason: "Anotação manual prevalece sobre exame laboratorial.",
          conflicts: [{ preferred: 1, competing: 3 }],
          uncertainties: [],
        },
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { scribe: model } }),
  );
  const proposal = await Effect.runPromise(
    Effect.flatMap(ScribeService, (s) =>
      s.draft({
        encounterId,
        patientId,
        manualSections: { nota: "PA 120/80 mmHg; creatinina 1,1 mg/dL." },
        structuredChartSections: {},
        structuredSources: [
          {
            title: "Sinais vitais",
            text: "PA 160/100 mmHg",
            ref: { sourceKind: "vital_sign", sourceId: "vital-1", excerpt: "PA 160/100 mmHg" },
          },
          {
            title: "Exame laboratorial",
            text: "Creatinina 1,9 mg/dL",
            ref: { sourceKind: "lab_result", sourceId: "lab-1", excerpt: "Creatinina 1,9 mg/dL" },
          },
        ],
        transcriptTurns: [],
        templateSections: [],
        templateFieldInstructions: {
          [fieldKey]: "Registre a pressão arterial atual.",
          [labFieldKey]: "Registre a creatinina atual.",
        },
      }),
    ).pipe(Effect.provide(ScribeServiceLive.pipe(Layer.provide(registry)))),
  );
  expect(proposal.conflicts).toEqual([
    {
      field: fieldKey,
      manualValue: "PA 120/80 mmHg; creatinina 1,1 mg/dL.",
      competingValue: "PA 160/100 mmHg",
      competingSource: "structured_chart",
      resolution: "kept_manual",
      evidence: { sourceKind: "vital_sign", sourceId: "vital-1", excerpt: "PA 160/100 mmHg" },
    },
    {
      field: labFieldKey,
      manualValue: "PA 120/80 mmHg; creatinina 1,1 mg/dL.",
      competingValue: "Creatinina 1,9 mg/dL",
      competingSource: "structured_chart",
      resolution: "kept_manual",
      evidence: { sourceKind: "lab_result", sourceId: "lab-1", excerpt: "Creatinina 1,9 mg/dL" },
    },
  ]);
});

test("score evidence keeps a complete observation list and rejects ambiguous values, units and attribution", async () => {
  const observation = "Sexo masculino, 46 anos, creatinina sérica de 1,4 mg/dL no exame de hoje.";
  const notes = [
    observation,
    "46 anos, sexo masculino, creatinina 1.4 mg/dL.",
    "Exame da mãe: " + observation,
    "Resultado antigo. " + observation,
    "Hipótese: " + observation,
    "Sexo masculino, 46 anos, creatinina 1,4 mmol/L.",
    "Sexo masculino, 46 anos, creatinina 1,4 mg/dL, creatinina 2,4 mg/dL.",
    "Sexo masculino, 46 anos, nega creatinina 1,4 mg/dL.",
    "Sexo masculino, 46 anos, creatinina 1,4 mg/dL ou 2,4 mg/dL.",
  ];
  const model = responses(
    ...notes.map((text) => ({
      fields: [
        confirmed("ageYears", 46, text),
        confirmed("sex", "male", text),
        confirmed("serumCreatinineMgDl", 1.4, text),
        confirmed("isPregnant", true, text),
      ],
    })),
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const results = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (pipeline) =>
        Effect.forEach(notes, (text) =>
          pipeline.extractCalculators(
            {
              encounterId,
              patientId,
              sources: [{ sourceKind: "manual_note", sourceId: "assessment", text }],
            },
            ["clearance-de-creatinina-ckd-epi"],
          ),
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    for (const [index, [card]] of results.entries()) {
      expect(card?.kind).toBe("partial");
      expect(card?.fields.isPregnant?.state).toBe("Missing");
      expect(card?.fields.hasUnstableCreatinine?.state).toBe("Missing");
      if (index < 2) {
        expect(card?.fields.ageYears).toMatchObject({ state: "Confirmed", value: 46 });
        expect(card?.fields.sex).toMatchObject({ state: "Confirmed", value: "male" });
        expect(card?.fields.serumCreatinineMgDl).toMatchObject({
          state: "Confirmed",
          value: 1.4,
          evidence: { sourceKind: "manual_note", sourceId: "assessment", excerpt: notes[index] },
        });
      } else {
        expect(card?.fields.serumCreatinineMgDl?.state).toBe("Missing");
      }
    }
  } finally {
    await adapter.dispose?.();
  }
});

test("score reconciliation does not inject omitted third-party or invalidated outdated observations", async () => {
  const model = responses({ fields: [] }, { fields: [] });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
    const [thirdParty, outdated] = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const a = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-third-party",
                text: "Mãe: HbA1c 9,2%. Exame do acompanhante, não do paciente.",
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        );
        const b = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-outdated",
                text: "HbA1c antiga está desatualizada; aguardando nova coleta.",
              },
              {
                sourceKind: "lab_result",
                sourceId: "lab-old",
                text: "HbA1c: 9,4%",
                observedAt: "2024-06-13",
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        );
        return [a[0], b[0]];
      }).pipe(Effect.provide(layer)),
    );
    expect(thirdParty?.kind).toBe("partial");
    expect(thirdParty?.fields.hba1cPercent?.state).toBe("Missing");
    expect(outdated?.kind).toBe("partial");
    expect(outdated?.fields.hba1cPercent?.state).toBe("Missing");
  } finally {
    await adapter.dispose?.();
  }
});

test("score reconciliation rejects explicitly selected third-party or invalidated outdated observations", async () => {
  const model = responses(
    { fields: [confirmed("hba1cPercent", 9.2, "HbA1c 9,2%")] },
    { fields: [{ ...confirmed("hba1cPercent", 9.4, "HbA1c: 9,4%"), sourceIndex: 1 }] },
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
    const [thirdParty, outdated] = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const a = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-third-party",
                text: "Mãe: HbA1c 9,2%. Exame do acompanhante, não do paciente.",
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        );
        const b = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-outdated",
                text: "HbA1c antiga está desatualizada; aguardando nova coleta.",
              },
              {
                sourceKind: "lab_result",
                sourceId: "lab-old",
                text: "HbA1c: 9,4%",
                observedAt: "2024-06-13",
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        );
        return [a[0], b[0]];
      }).pipe(Effect.provide(layer)),
    );
    expect(thirdParty?.kind).toBe("partial");
    expect(thirdParty?.fields.hba1cPercent?.state).toBe("Missing");
    expect(outdated?.kind).toBe("partial");
    expect(outdated?.fields.hba1cPercent?.state).toBe("Missing");
  } finally {
    await adapter.dispose?.();
  }
});

test("selectWithDecisionModel enforces hierarchical thresholds, direct mode, limit, and catalog filtering", async () => {
  const adapter = createNativeLeanEngineAdapter();
  try {
    const calls: string[][] = [];
    const decisionModel: DecisionModel = {
      decide: (_context, questions) => {
        const keys = Object.keys(questions);
        calls.push(keys);
        return Effect.succeed(
          Object.fromEntries(
            keys.map((key) => {
              const p =
                key === "respiratory-oxygenation"
                  ? 0.9
                  : key === "neurology-stroke-coma"
                    ? 0.8
                    : key === "thrombosis-bleeding"
                      ? 0.7
                      : key === "renal-electrolytes-acid-base"
                        ? 0.6
                        : key === "gold-abe"
                          ? 0.92
                          : key === "gcs"
                            ? 0.85
                            : key === "aims65"
                              ? 0.75
                              : key === "abcd2-ait"
                                ? 0.54
                                : 0.1;
              return [key, { type: "noul" as const, noul: p }];
            }),
          ),
        );
      },
    };
    const hierarchical = await Effect.runPromise(
      selectWithDecisionModel(decisionModel, "Paciente com dispneia e confusão.", adapter, {
        strategy: "hierarchical",
        limit: 2,
      }),
    );
    expect(calls).toHaveLength(2);
    expect(calls[1]).not.toContain("acid-base-electrolytes");
    expect(hierarchical.map((entry) => entry.id)).toEqual(["gold-abe", "gcs"]);

    calls.length = 0;
    const filteredAdapter = {
      ...adapter,
      getCatalog: async () => {
        const full = await adapter.getCatalog();
        if (
          !full ||
          typeof full !== "object" ||
          !("calculators" in full) ||
          !Array.isArray(full.calculators)
        )
          return full;
        const calculators = full.calculators.filter(
          (item: unknown) =>
            !(item && typeof item === "object" && "id" in item && item.id === "gold-abe"),
        );
        return {
          ...full,
          count: calculators.length,
          calculators,
        };
      },
    };
    const direct = await Effect.runPromise(
      selectWithDecisionModel(decisionModel, "Paciente com dispneia e confusão.", filteredAdapter, {
        strategy: "direct",
        limit: null,
      }),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("gold-abe");
    expect(direct.map((entry) => entry.id)).toEqual(["gcs", "aims65"]);
    expect(direct.map((entry) => entry.id)).not.toContain("abcd2-ait");
  } finally {
    await adapter.dispose?.();
  }
});

test("discovery policy prevents requests for excluded instruments and permits explicit manual calculation", async () => {
  const adapter = createNativeLeanEngineAdapter();
  try {
    const calls: string[][] = [];
    const decisionModel: DecisionModel = {
      decide: (_context, questions) => {
        const keys = Object.keys(questions);
        calls.push(keys);
        return Effect.succeed(
          Object.fromEntries(
            keys.map((key) => [
              key,
              {
                type: "noul" as const,
                noul: key === "respiratory-oxygenation" || key === "curb-65" ? 0.99 : 0.1,
              },
            ]),
          ),
        );
      },
    };
    const model = responses({ fields: [] });
    const layer = scorePipelineLayer(adapter).pipe(
      Layer.provide(
        Layer.succeed(
          ModelRegistry,
          makeModelRegistry(
            {},
            { models: { score_extractor: model }, decisionModels: { score_router: decisionModel } },
          ),
        ),
      ),
    );
    const input = {
      encounterId,
      patientId,
      sources: [
        {
          sourceKind: "manual_note" as const,
          sourceId: "note",
          text: "Pneumonia. Avaliar CURB-65.",
        },
      ],
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const scores = yield* ScorePipeline;
        expect(
          yield* scores.propose({ ...input, discovery: { enabled: false, excludedIds: [] } }),
        ).toEqual([]);
        expect(calls).toHaveLength(0);
        expect(model.doGenerateCalls).toHaveLength(0);
        expect(
          yield* scores.selectCalculators({
            ...input,
            discovery: { enabled: true, excludedIds: ["curb-65"] },
          }),
        ).toEqual([]);
        expect(calls.length).toBeGreaterThan(0);
        expect(calls.flat()).not.toContain("curb-65");
        expect(model.doGenerateCalls).toHaveLength(0);
        const explicit = yield* scores.extractCalculators(
          { ...input, discovery: { enabled: false, excludedIds: ["curb-65"] } },
          ["curb-65"],
        );
        expect(String(explicit[0]?.calculatorId)).toBe("curb-65");
        expect(model.doGenerateCalls).toHaveLength(1);
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await adapter.dispose?.();
  }
});

test("cancelling local PII detection aborts the detector and never sends the request to Cloud ZDR", async () => {
  const entered = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const controller = new AbortController();
  const cloud = responses({});
  const model = withZdrTextPolicy(cloud, provider, {
    allowlist,
    deidentifierDetector: (_texts, _context, signal) =>
      new Promise((_resolve, reject) => {
        const abort = () => {
          stopped.resolve();
          reject(signal?.reason ?? new Error("cancelled"));
        };
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
        entered.resolve();
      }),
  });
  const pending = generateText({
    model,
    prompt: "Dados clínicos sintéticos.",
    abortSignal: controller.signal,
    maxRetries: 0,
  });
  const rejected = pending.then(
    () => false,
    () => true,
  );
  await entered.promise;
  controller.abort();
  expect(await rejected).toBe(true);
  await stopped.promise;
  expect(cloud.doGenerateCalls).toHaveLength(0);
  expect(cloud.doStreamCalls).toHaveLength(0);
});

test("incomplete PHQ-9 exposes only the formal item-nine safety assessment, never a screening result", async () => {
  const adapter = createNativeLeanEngineAdapter();
  try {
    const model = responses({ fields: [] }, { fields: [] }, { fields: [] });
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const inputs = [
      "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
      "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Nenhum dia.",
      "PHQ-9 ainda não respondido.",
    ];
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const scores = yield* ScorePipeline;
        return yield* Effect.forEach(inputs, (text) =>
          scores.extractCalculators(
            {
              encounterId,
              patientId,
              sources: [{ sourceKind: "manual_note", sourceId: "form", text }],
            },
            ["phq-9"],
          ),
        );
      }).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    const levels = cards.map(([card]) => {
      expect(card?.kind).toBe("partial");
      expect(card).not.toHaveProperty("numericScore");
      expect(card).not.toHaveProperty("scoreDisplay");
      expect(card).not.toHaveProperty("engineResult");
      if (card?.kind !== "partial") throw new Error("Expected partial");
      expect(card.interimInterpretation?.summary).toBe(
        "Responda aos nove itens para obter o escore e o resultado de rastreio.",
      );
      return card.interimInterpretation?.warnings?.[0]?.level;
    });
    expect(levels).toEqual(["danger", "info", "caution"]);
  } finally {
    await adapter.dispose?.();
  }
});

test("shared structured calculator schema keeps each instrument's field boundary", async () => {
  const ids = ["curb-65", "nacional-para-alerta-precoce-2-news-2"];
  const model = responses(
    {
      fields: [
        { field: "ageYears", sourceIndex: 0, excerpt: "Idade 70", state: "Confirmed", value: 70 },
        {
          field: "heartRate",
          sourceIndex: 0,
          excerpt: "FC 88 bpm",
          state: "Confirmed",
          value: 88,
        },
      ],
    },
    {
      fields: [
        {
          field: "urea",
          sourceIndex: 0,
          excerpt: "Ureia 7 mmol/L",
          state: "Confirmed",
          value: { value: 7, unit: "mmol-l" },
        },
        {
          field: "heartRate",
          sourceIndex: 0,
          excerpt: "FC 88 bpm",
          state: "Confirmed",
          value: 88,
        },
        { field: "ageYears", sourceIndex: 0, excerpt: "Idade 70", state: "Confirmed", value: 70 },
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry(
      {},
      {
        models: { score_extractor: model },
        experimentalSharedScoreSchema: true,
        nativeCalculatorTools: false,
      },
    ),
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const input = {
      encounterId,
      patientId,
      sources: [
        {
          sourceKind: "manual_note" as const,
          sourceId: "note",
          text: "Idade 70; FC 88 bpm; Ureia 7 mmol/L.",
        },
      ],
    };
    const cards = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (score) => score.extractCalculators(input, ids)).pipe(
        Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry))),
      ),
    );
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(model.doGenerateCalls[0]?.responseFormat).toEqual(
      model.doGenerateCalls[1]?.responseFormat,
    );
    expect(cards[0]?.fields.ageYears?.state).toBe("Confirmed");
    expect(cards[0]?.fields.heartRate).toBeUndefined();
    expect(cards[1]?.fields.heartRate?.state).toBe("Confirmed");
    expect(cards[1]?.fields.ageYears?.state).toBe("Confirmed");
    expect(cards[1]?.fields.urea).toBeUndefined();
  } finally {
    await adapter.dispose?.();
  }
});

test("a score cannot treat a detection threshold or the superseded exact measurement as current", async () => {
  const fields = [
    confirmed("hba1cPercent", 6.4, "HbA1c: 6,4%"),
    { ...confirmed("hba1cPercent", 5, "HbA1c: <5%"), sourceIndex: 1 },
  ];
  const model = responses({ fields });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const [card] = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "lab_result",
                sourceId: "older",
                text: "HbA1c: 6,4%",
                observedAt: "2026-01-05",
                exactScoreEvidence: false,
              },
              {
                sourceKind: "lab_result",
                sourceId: "newer",
                text: "HbA1c: <5%",
                observedAt: "2026-04-01",
                exactScoreEvidence: false,
              },
            ],
          },
          ["glicemia-media-estimada-pela-hba1c"],
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(card?.fields.hba1cPercent?.state).toBe("Missing");
    expect(card).not.toHaveProperty("engineResult");
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("HbA1c: <5%");
  } finally {
    await adapter.dispose?.();
  }
});

test("QTc extraction holds conflicting FC+RR alternatives for explicit clinician choice and complete rejects both or stale versions", async () => {
  const fields = [
    confirmed("ageYears", 54, "Idade: 54 anos"),
    confirmed("qtMs", 420, "QT: 420 ms"),
    confirmed("qrsDurationMs", 90, "QRS: 90 ms"),
    confirmed("rhythmContext", "regular-unpaced", "rhythmContext: regular-unpaced"),
    confirmed("sex", "male", "Sexo: masculino"),
    confirmed("heartRate", 72, "FC: 72 bpm"),
    confirmed("rrMs", 833, "RR: 833 ms"),
  ];
  const model = responses({ fields });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model } }),
    );
    const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
    const [card] = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-qtc",
                text: "Idade: 54 anos; Sexo: masculino; rhythmContext: regular-unpaced; QT: 420 ms; QRS: 90 ms; FC: 72 bpm; RR: 833 ms.",
              },
            ],
          },
          ["qtc"],
        ),
      ).pipe(Effect.provide(layer)),
    );
    expect(card?.kind).toBe("partial");
    expect(card?.fields.ageYears?.state).toBe("Confirmed");
    expect(card?.fields.qtMs?.state).toBe("Confirmed");
    expect(card?.fields.qrsDurationMs?.state).toBe("Confirmed");
    expect(card?.fields.rhythmContext?.state).toBe("Confirmed");
    expect(card?.fields.sex?.state).toBe("Confirmed");
    expect(card?.fields.heartRate?.state).toBe("Missing");
    expect(card?.fields.rrMs?.state).toBe("Missing");
    if (card?.kind !== "partial") throw new Error("Expected partial QTc card");

    const ev = { sourceKind: "clinician_input" as const, sourceId: card.proposalId };
    const bothResult = await Effect.runPromise(
      Effect.result(
        Effect.flatMap(ScorePipeline, (s) =>
          s.complete(card, {
            ...card.fields,
            heartRate: { state: "Confirmed", value: 72, evidence: ev },
            rrMs: { state: "Confirmed", value: 833, evidence: ev },
          }),
        ).pipe(Effect.provide(layer)),
      ),
    );
    expect(bothResult._tag).toBe("Failure");

    const staleResult = await Effect.runPromise(
      Effect.result(
        Effect.flatMap(ScorePipeline, (s) =>
          s.complete(
            { ...card, calculatorVersion: "0.0.1-stale" },
            {
              ...card.fields,
              heartRate: { state: "Confirmed", value: 72, evidence: ev },
            },
          ),
        ).pipe(Effect.provide(layer)),
      ),
    );
    expect(staleResult._tag).toBe("Failure");

    const validResult = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.complete(card, {
          ...card.fields,
          rrMs: { state: "Confirmed", value: 833, evidence: ev },
        }),
      ).pipe(Effect.provide(layer)),
    );
    expect(validResult.kind).toBe("computable");
    expect(String(validResult.calculatorId)).toBe("qtc");
  } finally {
    await adapter.dispose?.();
  }
});

test("score extraction ignores emitted Missing rows and null ExplicitlyDenied values while keeping fail-closed missing evidence", async () => {
  const model = responses({
    fields: [
      { field: "ageYears", sourceIndex: 0, excerpt: "Idade 70", state: "Confirmed", value: 70 },
      {
        field: "confusion",
        sourceIndex: 0,
        excerpt: "Nega confusão mental",
        state: "ExplicitlyDenied",
        value: null,
      },
      { field: "urea", sourceIndex: 0, excerpt: "não coletada", state: "Missing", value: null },
    ],
  });
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
    );
    const [card] = await Effect.runPromise(
      Effect.flatMap(ScorePipeline, (s) =>
        s.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-1",
                text: "Idade 70. Nega confusão mental. Ureia não coletada.",
              },
            ],
          },
          ["curb-65"],
        ),
      ).pipe(Effect.provide(scorePipelineLayer(adapter).pipe(Layer.provide(registry)))),
    );
    expect(card?.kind).toBe("partial");
    expect(card?.fields.ageYears).toMatchObject({ state: "Confirmed", value: 70 });
    expect(card?.fields.confusion).toMatchObject({ state: "ExplicitlyDenied" });
    expect(card?.fields.urea).toMatchObject({
      state: "Missing",
      evidence: { sourceId: null, checkedSources: ["manual_note:note-1"] },
    });
  } finally {
    await adapter.dispose?.();
  }
});

test("hybrid score evidence accepts natural Portuguese prose and scopes manual invalidations without wiping unrelated vitals", async () => {
  const model = responses(
    {
      fields: [
        confirmed("hypertension", true, "Hipertensão, diabetes tipo 2 e infarto prévio."),
        confirmed("diabetes", true, "Hipertensão, diabetes tipo 2 e infarto prévio."),
        confirmed("vascularDisease", true, "Hipertensão, diabetes tipo 2 e infarto prévio."),
        {
          field: "congestiveHeartFailure",
          sourceIndex: 0,
          excerpt: "Nega insuficiência cardíaca.",
          state: "ExplicitlyDenied",
        },
        {
          field: "strokeTia",
          sourceIndex: 0,
          excerpt: "Nega AVC ou AIT.",
          state: "ExplicitlyDenied",
        },
        { ...confirmed("ageGroup", "65-74", "idade setenta e dois anos"), sourceIndex: 1 },
        { ...confirmed("sex", "male", "sexo masculino"), sourceIndex: 1 },
      ],
    },
    {
      fields: [
        {
          ...confirmed("systolicBpMmHg", 118, "Pressão arterial sistólica 118 mmHg"),
          sourceIndex: 1,
        },
        {
          ...confirmed("diastolicBpMmHg", 74, "pressão arterial diastólica 74 mmHg."),
          sourceIndex: 1,
        },
      ],
    },
  );
  const adapter = createNativeLeanEngineAdapter();
  try {
    const registry = Layer.succeed(
      ModelRegistry,
      makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
    );
    const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
    const [chads, pam] = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const a = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "avaliacao",
                text: "Fibrilação atrial não valvar. Hipertensão, diabetes tipo 2 e infarto prévio. Nega insuficiência cardíaca. Nega AVC ou AIT.",
              },
              {
                sourceKind: "audio_transcript",
                sourceId: "turn-1",
                text: "Para os escores: idade setenta e dois anos; sexo masculino.",
              },
            ],
          },
          ["chads-vasc"],
        );
        const b = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "contato",
                text: "E-mail enzo.exemplo@example.invalid para resultado de exame.",
              },
              {
                sourceKind: "vital_sign",
                sourceId: "vital-pa",
                text: "Pressão arterial sistólica 118 mmHg; pressão arterial diastólica 74 mmHg.",
                observedAt: "2026-06-03",
              },
            ],
          },
          ["pressao-arterial-media-pam"],
        );
        return [a[0], b[0]];
      }).pipe(Effect.provide(layer)),
    );
    expect(chads?.kind).toBe("computable");
    expect(chads?.kind === "computable" && chads.numericScore).toBe(4);
    expect(pam?.kind).toBe("computable");
    expect(pam?.fields.systolicBpMmHg).toMatchObject({ state: "Confirmed", value: 118 });
    expect(pam?.fields.diastolicBpMmHg).toMatchObject({ state: "Confirmed", value: 74 });
  } finally {
    await adapter.dispose?.();
  }
});

test("prescription routing shares an identical system prompt and leading context across group and protocol stages", async () => {
  const model = responses(
    { ids: ["outpatient:endocrinologia-e-eletrolitos"] },
    { ids: ["diabetes-tipo-2-inicial"] },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { rx_selector: model } }),
  );
  const proposals = await Effect.runPromise(
    Effect.flatMap(RxSuggestionPipeline, (rx) =>
      rx.propose({
        clinicalContext: "Paciente com diabetes tipo 2 recém-diagnosticado em ambulatório.",
        patient: {
          patientId,
          encounterId,
          ageYears: 52,
          sex: "male",
          serumCreatinineMgDl: 0.9,
          activeAllergies: [],
          activeMedications: [],
        },
        now: date,
      }),
    ).pipe(
      Effect.provide(
        RxSuggestionPipelineLive.pipe(Layer.provide(RxProtocolPortLive), Layer.provide(registry)),
      ),
    ),
  );
  expect(proposals.map((p) => p.protocolId)).toEqual([ProtocolId.make("diabetes-tipo-2-inicial")]);
  expect(model.doGenerateCalls).toHaveLength(2);
  const [stage1, stage2] = model.doGenerateCalls;
  expect(stage1?.prompt[0]).toEqual(stage2?.prompt[0]);
  const user1 =
    stage1?.prompt[1]?.role === "user" && stage1.prompt[1].content[0]?.type === "text"
      ? stage1.prompt[1].content[0].text
      : "";
  const user2 =
    stage2?.prompt[1]?.role === "user" && stage2.prompt[1].content[0]?.type === "text"
      ? stage2.prompt[1].content[0].text
      : "";
  const prefix = user1.slice(0, user1.indexOf("\nTarefa: "));
  expect(prefix).toBe("Paciente com diabetes tipo 2 recém-diagnosticado em ambulatório.");
  expect(user2.startsWith(prefix + "\nTarefa: ")).toBe(true);
});

test("semantic Scribe preserves custom manualSources IDs in proposal evidence", async () => {
  const model = responses(
    { fields: [{ id: 1, status: "filled", text: "Pneumonia estável.", sources: [1] }] },
    {
      fields: [
        {
          id: 1,
          status: "filled",
          text: "Pneumonia comunitária estável.",
          sources: [1],
          fulfillment: "complete",
          reason: "Anotação manual direta.",
          conflicts: [],
          uncertainties: [],
        },
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { scribe: model } }),
  );
  const proposal = await Effect.runPromise(
    Effect.flatMap(ScribeService, (scribe) =>
      scribe.draft({
        encounterId,
        patientId,
        manualSections: { Avaliação: "Pneumonia comunitária estável." },
        manualSources: [
          {
            title: "Avaliação médica manual",
            text: "Pneumonia comunitária estável.",
            ref: {
              sourceKind: "manual_note",
              sourceId: "custom-manual-avaliacao-id",
              excerpt: "Pneumonia comunitária estável.",
            },
          },
        ],
        structuredChartSections: {},
        transcriptTurns: [],
        templateSections: ["diagnostico"],
        templateFieldInstructions: { diagnostico: "Diagnóstico provável" },
      }),
    ).pipe(Effect.provide(ScribeServiceLive.pipe(Layer.provide(registry)))),
  );
  expect(proposal.evidence.map((ref) => ref.sourceId)).toEqual(["custom-manual-avaliacao-id"]);
});

test("ScorePipeline prioritizes higher-authority QTc FC over audio RR, holds same-priority FC+RR as partial, and verifies registration demographics", async () => {
  const adapter = createNativeLeanEngineAdapter();
  const model = responses(
    {
      fields: [
        {
          field: "ageYears",
          state: "Confirmed",
          value: 59,
          sourceIndex: 0,
          excerpt: "Idade: 59 anos",
        },
        {
          field: "sex",
          state: "Confirmed",
          value: "male",
          sourceIndex: 0,
          excerpt: "Sexo: masculino",
        },
        { field: "qtMs", state: "Confirmed", value: 480, sourceIndex: 1, excerpt: "QT 480 ms" },
        {
          field: "qrsDurationMs",
          state: "Confirmed",
          value: 110,
          sourceIndex: 1,
          excerpt: "QRS 110 ms",
        },
        { field: "heartRate", state: "Confirmed", value: 42, sourceIndex: 1, excerpt: "FC 42 bpm" },
        { field: "rrMs", state: "Confirmed", value: 1428, sourceIndex: 2, excerpt: "RR 1428 ms" },
        {
          field: "rhythmContext",
          state: "Confirmed",
          value: "regular-unpaced",
          sourceIndex: 1,
          excerpt: "ritmo regular sem marca-passo",
        },
      ],
    },
    {
      fields: [
        {
          field: "ageYears",
          state: "Confirmed",
          value: 59,
          sourceIndex: 0,
          excerpt: "Idade: 59 anos",
        },
        {
          field: "sex",
          state: "Confirmed",
          value: "male",
          sourceIndex: 0,
          excerpt: "Sexo: masculino",
        },
        { field: "qtMs", state: "Confirmed", value: 480, sourceIndex: 1, excerpt: "QT 480 ms" },
        {
          field: "qrsDurationMs",
          state: "Confirmed",
          value: 110,
          sourceIndex: 1,
          excerpt: "QRS 110 ms",
        },
        {
          field: "heartRate",
          state: "Confirmed",
          value: 120,
          sourceIndex: 1,
          excerpt: "FC 120 bpm",
        },
        { field: "rrMs", state: "Confirmed", value: 1428, sourceIndex: 1, excerpt: "RR 1428 ms" },
        {
          field: "rhythmContext",
          state: "Confirmed",
          value: "regular-unpaced",
          sourceIndex: 1,
          excerpt: "ritmo regular sem marca-passo",
        },
      ],
    },
    {
      fields: [
        {
          field: "ageYears",
          state: "Confirmed",
          value: 72,
          sourceIndex: 0,
          excerpt: "Idade: 72 anos",
        },
        {
          field: "sex",
          state: "Confirmed",
          value: "female",
          sourceIndex: 0,
          excerpt: "Sexo: feminino",
        },
        {
          field: "isPregnant",
          state: "ExplicitlyDenied",
          value: null,
          sourceIndex: 0,
          excerpt: "Gestante: não",
        },
        {
          field: "hasUnstableCreatinine",
          state: "ExplicitlyDenied",
          value: null,
          sourceIndex: 0,
          excerpt: "Creatinina instável: não",
        },
        {
          field: "serumCreatinineMgDl",
          state: "Confirmed",
          value: 1.0,
          sourceIndex: 1,
          excerpt: "Creatinina sérica: 1,0 mg/dL",
        },
      ],
    },
    {
      fields: [
        {
          field: "ageOver65",
          state: "Confirmed",
          value: true,
          sourceIndex: 0,
          excerpt: "Idade: 72 anos",
        },
      ],
    },
    {
      fields: [
        {
          field: "ageOver65",
          state: "Confirmed",
          value: true,
          sourceIndex: 0,
          excerpt: "Idade: 65 anos",
        },
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
  );
  const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
  try {
    const [qtcOk, qtcConflict, ckd, hbOver, hbBoundary] = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const reg59 = {
          sourceKind: "structured_chart" as const,
          sourceId: "reg-59",
          text: "Idade: 59 anos\nSexo: masculino",
        };
        const a = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              reg59,
              {
                sourceKind: "structured_chart",
                sourceId: "ecg-ok",
                text: "QT 480 ms; QRS 110 ms; FC 42 bpm; ritmo regular sem marca-passo.",
              },
              {
                sourceKind: "audio_transcript",
                sourceId: "turn-rr",
                text: "RR 1428 ms.",
              },
            ],
          },
          ["qtc"],
        );
        const b = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              reg59,
              {
                sourceKind: "structured_chart",
                sourceId: "ecg-bad",
                text: "QT 480 ms; QRS 110 ms; FC 120 bpm; RR 1428 ms; ritmo regular sem marca-passo.",
              },
            ],
          },
          ["qtc"],
        );
        const reg72 = {
          sourceKind: "structured_chart" as const,
          sourceId: "reg-72",
          text: "Idade: 72 anos\nSexo: feminino\nGestante: não\nCreatinina instável: não",
        };
        const c = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              reg72,
              {
                sourceKind: "lab_result",
                sourceId: "lab-cr",
                text: "Creatinina sérica: 1,0 mg/dL.",
              },
            ],
          },
          ["clearance-de-creatinina-ckd-epi"],
        );
        const d = yield* score.extractCalculators({ encounterId, patientId, sources: [reg72] }, [
          "has-bled",
        ]);
        const e = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              { sourceKind: "structured_chart", sourceId: "reg-65", text: "Idade: 65 anos" },
            ],
          },
          ["has-bled"],
        );
        return [a[0], b[0], c[0], d[0], e[0]];
      }).pipe(Effect.provide(layer)),
    );
    expect(qtcOk?.kind).toBe("computable");
    expect(qtcOk?.fields.heartRate).toMatchObject({ state: "Confirmed", value: 42 });
    expect(qtcOk?.fields.rrMs).toMatchObject({ state: "Missing" });
    expect(qtcConflict?.kind).toBe("partial");
    expect(qtcConflict?.kind === "partial" && qtcConflict.missingFields).toEqual([
      "heartRate",
      "rrMs",
    ]);
    expect(ckd?.kind).toBe("computable");
    expect(ckd?.fields.isPregnant).toMatchObject({ state: "ExplicitlyDenied" });
    expect(hbOver?.fields.ageOver65).toMatchObject({ state: "Confirmed", value: true });
    // Strictly > 65: age 65 cannot be confirmed as ageOver65=true
    expect(hbBoundary?.fields.ageOver65).toMatchObject({ state: "Missing" });
  } finally {
    await adapter.dispose?.();
  }
});

test("discrete scales and structured SOFA objects require value-specific evidence and fail closed", async () => {
  const adapter = createNativeLeanEngineAdapter();
  const model = responses(
    // PHQ-9 selfHarm: denial rejects 3, accepts 0
    {
      fields: [confirmed("selfHarm", 3, "Nega ideação suicida.")],
    },
    {
      fields: [confirmed("selfHarm", 0, "Nega ideação suicida.")],
    },
    // ECOG: explicit ECOG 1 rejects score "4", accepts "1"
    {
      fields: [confirmed("score", "4", "ECOG 1, realiza atividades leves.")],
    },
    {
      fields: [confirmed("score", "1", "ECOG 1, realiza atividades leves.")],
    },
    // NEWS2 consciousness: alerta rejects unresponsive, accepts alert; não está alerta rejects alert, accepts new-confusion
    {
      fields: [confirmed("consciousness", "unresponsive", "Paciente alerta e orientado.")],
    },
    {
      fields: [confirmed("consciousness", "alert", "Paciente alerta e orientado.")],
    },
    {
      fields: [confirmed("consciousness", "alert", "Paciente não está alerta.")],
    },
    {
      fields: [confirmed("consciousness", "new-confusion", "Paciente não está alerta.")],
    },
    // HEART: missing troponin and "Idade: 2 anos" rejected; >= 3x LSN and 70 anos accepted
    {
      fields: [
        confirmed("troponin", 2, "Troponina não coletada."),
        confirmed("age", 2, "Idade: 2 anos."),
      ],
    },
    {
      fields: [
        confirmed("troponin", 2, "Troponina >= 3x LSN."),
        confirmed("age", 2, "Idade: 70 anos."),
      ],
    },
    // SOFA cardiovascular: PAM alone cannot confirm dobutamine.inUse=true or vasoactiveStatus=none
    {
      fields: [
        confirmed(
          "cardiovascular",
          {
            map: 80,
            vasoactiveStatus: "none",
            dopamine: { inUse: false },
            dobutamine: { inUse: true },
            epinephrine: { inUse: false },
            norepinephrine: { inUse: false },
          },
          "PAM 80 mmHg.",
        ),
      ],
    },
    {
      fields: [
        confirmed(
          "cardiovascular",
          {
            map: 80,
            vasoactiveStatus: "none",
            dopamine: { inUse: false },
            dobutamine: { inUse: false },
            epinephrine: { inUse: false },
            norepinephrine: { inUse: false },
          },
          "PAM 80 mmHg.",
        ),
      ],
    },
    {
      fields: [
        confirmed(
          "cardiovascular",
          {
            map: 80,
            vasoactiveStatus: "none",
            dopamine: { inUse: false },
            dobutamine: { inUse: false },
            epinephrine: { inUse: false },
            norepinephrine: { inUse: false },
          },
          "PAM 80 mmHg, sem drogas vasoativas.",
        ),
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
  );
  const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
  try {
    const cards = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const run = (calcId: string, text: string) =>
          score
            .extractCalculators(
              {
                encounterId,
                patientId,
                sources: [{ sourceKind: "manual_note", sourceId: "n", text }],
              },
              [calcId],
            )
            .pipe(Effect.map((list) => list[0]));
        return {
          phqBad: yield* run("phq-9", "Nega ideação suicida."),
          phqGood: yield* run("phq-9", "Nega ideação suicida."),
          ecogBad: yield* run("performance-ecog", "ECOG 1, realiza atividades leves."),
          ecogGood: yield* run("performance-ecog", "ECOG 1, realiza atividades leves."),
          newsBad: yield* run(
            "nacional-para-alerta-precoce-2-news-2",
            "Paciente alerta e orientado.",
          ),
          newsGood: yield* run(
            "nacional-para-alerta-precoce-2-news-2",
            "Paciente alerta e orientado.",
          ),
          newsNegBad: yield* run(
            "nacional-para-alerta-precoce-2-news-2",
            "Paciente não está alerta.",
          ),
          newsNegGood: yield* run(
            "nacional-para-alerta-precoce-2-news-2",
            "Paciente não está alerta.",
          ),
          heartBad: yield* run("heart-score", "Troponina não coletada. Idade: 2 anos."),
          heartGood: yield* run("heart-score", "Troponina >= 3x LSN. Idade: 70 anos."),
          sofaDobutBad: yield* run("sofa", "PAM 80 mmHg."),
          sofaNoneBad: yield* run("sofa", "PAM 80 mmHg."),
          sofaGood: yield* run("sofa", "PAM 80 mmHg, sem drogas vasoativas."),
        };
      }).pipe(Effect.provide(layer)),
    );
    expect(cards.phqBad?.fields.selfHarm?.state).toBe("Missing");
    expect(cards.phqGood?.fields.selfHarm).toMatchObject({ state: "Confirmed", value: 0 });
    expect(cards.ecogBad?.fields.score?.state).toBe("Missing");
    expect(cards.ecogGood?.fields.score).toMatchObject({ state: "Confirmed", value: "1" });
    expect(cards.newsBad?.fields.consciousness?.state).toBe("Missing");
    expect(cards.newsGood?.fields.consciousness).toMatchObject({
      state: "Confirmed",
      value: "alert",
    });
    expect(cards.newsNegBad?.fields.consciousness?.state).toBe("Missing");
    expect(cards.newsNegGood?.fields.consciousness).toMatchObject({
      state: "Confirmed",
      value: "new-confusion",
    });
    expect(cards.heartBad?.fields.troponin?.state).toBe("Missing");
    expect(cards.heartBad?.fields.age?.state).toBe("Missing");
    expect(cards.heartGood?.fields.troponin).toMatchObject({ state: "Confirmed", value: 2 });
    expect(cards.heartGood?.fields.age).toMatchObject({ state: "Confirmed", value: 2 });
    expect(cards.sofaDobutBad?.fields.cardiovascular?.state).toBe("Missing");
    expect(cards.sofaNoneBad?.fields.cardiovascular?.state).toBe("Missing");
    expect(cards.sofaGood?.fields.cardiovascular).toMatchObject({
      state: "Confirmed",
      value: { map: 80, vasoactiveStatus: "none" },
    });
  } finally {
    await adapter.dispose?.();
  }
});

test("age filters, concept polarity, SI units, numeric ranges and negated BP fail closed without false positives", async () => {
  const adapter = createNativeLeanEngineAdapter();
  const model = responses(
    // 1. Age inequalities, pack-years and elapsed years rejected; explicit age alongside "há 10 anos" accepted
    { fields: [confirmed("ageYears", 18, "Idade <18 anos.")] },
    { fields: [confirmed("ageYears", 65, "Idade >65 anos.")] },
    { fields: [confirmed("ageOver65", true, "Idade <65 anos.")] },
    { fields: [confirmed("ageYears", 20, "Tabagismo 20 anos-maço.")] },
    { fields: [confirmed("ageYears", 5, "Infarto prévio (5 anos atrás).")] },
    { fields: [confirmed("ageYears", 72, "Idade 72 anos, hipertenso há 10 anos.")] },
    // 2. Polarity & normal-state lexical denials
    {
      fields: [
        confirmed("hasUnstableCreatinine", true, "Creatinina estável. Paciente irá retornar."),
      ],
    },
    {
      fields: [
        {
          field: "hasUnstableCreatinine",
          sourceIndex: 0,
          excerpt: "Creatinina estável.",
          state: "ExplicitlyDenied",
        },
        confirmed("serumCreatinineMgDl", 120, "Creatinina 120 µmol/L."),
      ],
    },
    { fields: [confirmed("supplementalOxygen", true, "Em ar ambiente.")] },
    {
      fields: [
        {
          field: "supplementalOxygen",
          sourceIndex: 0,
          excerpt: "Em ar ambiente.",
          state: "ExplicitlyDenied",
        },
      ],
    },
    {
      fields: [
        {
          field: "confusion",
          sourceIndex: 0,
          excerpt: "Paciente não está alerta.",
          state: "ExplicitlyDenied",
        },
      ],
    },
    { fields: [confirmed("confusion", true, "Paciente não está alerta.")] },
    // 3. Comma negation scope & post-negation conjunction boundary
    {
      fields: [
        confirmed(
          "hypertension",
          true,
          "Fibrilação atrial não valvar, hipertensão e diabetes tipo 2.",
        ),
        confirmed("diabetes", true, "Fibrilação atrial não valvar, hipertensão e diabetes tipo 2."),
      ],
    },
    {
      fields: [confirmed("hypertension", true, "Hipertensão mas não usa medicação.")],
    },
    // 4. HAS-BLED normal states and apixaban rejected
    {
      fields: [
        confirmed("drugsPredisposingBleeding", true, "Em uso de apixabana 5 mg."),
        confirmed("abnormalRenalFunction", true, "Função renal normal."),
        confirmed("labileInr", true, "INR na faixa terapêutica."),
      ],
    },
    // 5. Numeric ranges and negated/disjunctive BP rejected
    {
      fields: [confirmed("systolicBpMmHg", 85, "PAS 85-110 mmHg.")],
    },
    {
      fields: [
        confirmed("systolicBpMmHg", 120, "Nega PA 120/80 mmHg."),
        confirmed("diastolicBpMmHg", 80, "Nega PA 120/80 mmHg."),
      ],
    },
    {
      fields: [
        confirmed("systolicBpMmHg", 120, "PA 120/80 ou 140/90 mmHg."),
        confirmed("diastolicBpMmHg", 80, "PA 120/80 ou 140/90 mmHg."),
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
  );
  const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
  try {
    const out = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const run = (calcId: string, text: string) =>
          score
            .extractCalculators(
              {
                encounterId,
                patientId,
                sources: [{ sourceKind: "manual_note", sourceId: "n", text }],
              },
              [calcId],
            )
            .pipe(Effect.map((list) => list[0]));
        return {
          lt18: yield* run("curb-65", "Idade <18 anos."),
          gt65: yield* run("curb-65", "Idade >65 anos."),
          lt65Bool: yield* run("has-bled", "Idade <65 anos."),
          packYrs: yield* run("curb-65", "Tabagismo 20 anos-maço."),
          agoYrs: yield* run("curb-65", "Infarto prévio (5 anos atrás)."),
          ageWithDuration: yield* run("curb-65", "Idade 72 anos, hipertenso há 10 anos."),
          unstableTrue: yield* run(
            "clearance-de-creatinina-ckd-epi",
            "Creatinina estável. Paciente irá retornar.",
          ),
          stableAndUmol: yield* run(
            "clearance-de-creatinina-ckd-epi",
            "Creatinina estável. Creatinina 120 µmol/L.",
          ),
          o2True: yield* run("nacional-para-alerta-precoce-2-news-2", "Em ar ambiente."),
          o2Denied: yield* run("nacional-para-alerta-precoce-2-news-2", "Em ar ambiente."),
          notAlertDenied: yield* run("curb-65", "Paciente não está alerta."),
          notAlertConfirmed: yield* run("curb-65", "Paciente não está alerta."),
          faComma: yield* run(
            "chads-vasc",
            "Fibrilação atrial não valvar, hipertensão e diabetes tipo 2.",
          ),
          postNegConj: yield* run("chads-vasc", "Hipertensão mas não usa medicação."),
          hasBledClean: yield* run(
            "has-bled",
            "Em uso de apixabana 5 mg. Função renal normal. INR na faixa terapêutica.",
          ),
          bpRange: yield* run("pressao-arterial-media-pam", "PAS 85-110 mmHg."),
          bpNegated: yield* run("pressao-arterial-media-pam", "Nega PA 120/80 mmHg."),
          bpDisj: yield* run("pressao-arterial-media-pam", "PA 120/80 ou 140/90 mmHg."),
        };
      }).pipe(Effect.provide(layer)),
    );
    expect(out.lt18?.fields.ageYears?.state).toBe("Missing");
    expect(out.gt65?.fields.ageYears?.state).toBe("Missing");
    expect(out.lt65Bool?.fields.ageOver65?.state).toBe("Missing");
    expect(out.packYrs?.fields.ageYears?.state).toBe("Missing");
    expect(out.agoYrs?.fields.ageYears?.state).toBe("Missing");
    expect(out.ageWithDuration?.fields.ageYears).toMatchObject({ state: "Confirmed", value: 72 });
    expect(out.unstableTrue?.fields.hasUnstableCreatinine?.state).toBe("Missing");
    expect(out.stableAndUmol?.fields.hasUnstableCreatinine?.state).toBe("ExplicitlyDenied");
    expect(out.stableAndUmol?.fields.serumCreatinineMgDl?.state).toBe("Missing");
    expect(out.o2True?.fields.supplementalOxygen?.state).toBe("Missing");
    expect(out.o2Denied?.fields.supplementalOxygen?.state).toBe("ExplicitlyDenied");
    expect(out.notAlertDenied?.fields.confusion?.state).toBe("Missing");
    expect(out.notAlertConfirmed?.fields.confusion).toMatchObject({
      state: "Confirmed",
      value: true,
    });
    expect(out.faComma?.fields.hypertension).toMatchObject({ state: "Confirmed", value: true });
    expect(out.faComma?.fields.diabetes).toMatchObject({ state: "Confirmed", value: true });
    expect(out.postNegConj?.fields.hypertension).toMatchObject({ state: "Confirmed", value: true });
    expect(out.hasBledClean?.fields.drugsPredisposingBleeding?.state).toBe("Missing");
    expect(out.hasBledClean?.fields.abnormalRenalFunction?.state).toBe("Missing");
    expect(out.hasBledClean?.fields.labileInr?.state).toBe("Missing");
    expect(out.bpRange?.fields.systolicBpMmHg?.state).toBe("Missing");
    expect(out.bpNegated?.fields.systolicBpMmHg?.state).toBe("Missing");
    expect(out.bpNegated?.fields.diastolicBpMmHg?.state).toBe("Missing");
    expect(out.bpDisj?.fields.systolicBpMmHg?.state).toBe("Missing");
    expect(out.bpDisj?.fields.diastolicBpMmHg?.state).toBe("Missing");
  } finally {
    await adapter.dispose?.();
  }
});

test("invalidation scoping, Lean KRT key, hybrid audio review, superseded exclusive pendingReview, hybrid conflicts and ReDoS guard", async () => {
  // ReDoS guard: 50k non-matching characters must run in linear time
  const start = performance.now();
  expect(hasContextualQualifier("a".repeat(50_000) + "!")).toBe(false);
  expect(performance.now() - start).toBeLessThan(200);

  const adapter = createNativeLeanEngineAdapter();
  const model = responses(
    // 1. "Hipótese diagnóstica:" + "Esposa relata confusão mental." + "passado" does not wipe PAS
    {
      fields: [
        confirmed("confusion", true, "Esposa relata confusão mental."),
        { ...confirmed("systolicBloodPressure", 110, "PAS: 110 mmHg"), sourceIndex: 1 },
        { ...confirmed("diastolicBloodPressure", 70, "PAD: 70 mmHg"), sourceIndex: 1 },
      ],
    },
    // 2. "Desconsiderar creatinina antiga." invalidates lab creatinina without wiping manual note
    {
      fields: [
        {
          ...confirmed("serumCreatinineMgDl", 2.5, "Creatinina sérica: 2,5 mg/dL"),
          sourceIndex: 1,
        },
        confirmed("ageYears", 72, "Idade 72 anos."),
      ],
    },
    // 3. Lean key isReceivingKidneyReplacementTherapy
    {
      fields: [
        {
          field: "isReceivingKidneyReplacementTherapy",
          sourceIndex: 0,
          excerpt: "Terapia renal substitutiva: não",
          state: "ExplicitlyDenied",
        },
      ],
    },
    // 4. Hybrid prose audio <amb> attaches pendingReview to fields.hypertension
    {
      fields: [confirmed("hypertension", true, "Paciente tem hipertensão arterial.")],
    },
    // 5. Superseded QTc audio RR with <amb> does NOT block computable card with stale pendingReview
    {
      fields: [
        confirmed("ageYears", 59, "Idade: 59 anos"),
        confirmed("sex", "male", "Sexo: masculino"),
        { ...confirmed("qtMs", 480, "QT 480 ms"), sourceIndex: 1 },
        { ...confirmed("qrsDurationMs", 110, "QRS 110 ms"), sourceIndex: 1 },
        { ...confirmed("heartRate", 42, "FC 42 bpm"), sourceIndex: 1 },
        {
          ...confirmed("rhythmContext", "regular-unpaced", "ritmo regular sem marca-passo"),
          sourceIndex: 1,
        },
        { ...confirmed("rrMs", 1428, "RR 1428 ms."), sourceIndex: 2 },
      ],
    },
    // 6. Same-priority hybrid conflict across two manual notes holds field Missing instead of keeping first
    {
      fields: [
        confirmed("hypertension", true, "Paciente apresenta hipertensão arterial."),
        {
          field: "hypertension",
          sourceIndex: 1,
          excerpt: "Nega hipertensão arterial.",
          state: "ExplicitlyDenied",
        },
      ],
    },
  );
  const registry = Layer.succeed(
    ModelRegistry,
    makeModelRegistry({}, { models: { score_extractor: model }, nativeCalculatorTools: false }),
  );
  const layer = scorePipelineLayer(adapter).pipe(Layer.provide(registry));
  try {
    const res = await Effect.runPromise(
      Effect.gen(function* () {
        const score = yield* ScorePipeline;
        const curb = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-hd",
                text: "Hipótese diagnóstica: pneumonia comunitária. Esposa relata confusão mental. Ano passado teve internação. Desconsiderar creatinina antiga.",
              },
              {
                sourceKind: "vital_sign",
                sourceId: "vital-bp",
                text: "PAS: 110 mmHg; PAD: 70 mmHg.",
                observedAt: date,
              },
            ],
          },
          ["curb-65"],
        );
        const ckd = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-cr",
                text: "Desconsiderar creatinina antiga. Idade 72 anos.",
              },
              {
                sourceKind: "lab_result",
                sourceId: "lab-cr-old",
                text: "Creatinina sérica: 2,5 mg/dL.",
                observedAt: date,
              },
            ],
          },
          ["clearance-de-creatinina-ckd-epi"],
        );
        const krt = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-krt",
                text: "Terapia renal substitutiva: não.",
              },
            ],
          },
          ["renal-drug-dosing"],
        );
        const hybridAudioText = "Paciente tem hipertensão arterial.";
        const hybridAudio = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "audio_transcript",
                sourceId: "turn-has",
                text: hybridAudioText,
                uncertainties: [
                  voiceChoice(
                    "u-has",
                    "hipertensão",
                    "hipotensão",
                    hybridAudioText.indexOf("hipertensão"),
                  ),
                ],
              },
            ],
          },
          ["chads-vasc"],
        );
        const qtcSuperseded = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "structured_chart",
                sourceId: "reg-59",
                text: "Idade: 59 anos\nSexo: masculino",
              },
              {
                sourceKind: "structured_chart",
                sourceId: "ecg-ok",
                text: "QT 480 ms; QRS 110 ms; FC 42 bpm; ritmo regular sem marca-passo.",
              },
              {
                sourceKind: "audio_transcript",
                sourceId: "turn-rr",
                text: "RR 1428 ms.",
                uncertainties: [voiceChoice("u-rr", "1428", "1200", 3)],
              },
            ],
          },
          ["qtc"],
        );
        const hybridConflict = yield* score.extractCalculators(
          {
            encounterId,
            patientId,
            sources: [
              {
                sourceKind: "manual_note",
                sourceId: "note-a",
                text: "Paciente apresenta hipertensão arterial.",
              },
              {
                sourceKind: "manual_note",
                sourceId: "note-b",
                text: "Nega hipertensão arterial.",
              },
            ],
          },
          ["chads-vasc"],
        );
        return {
          curb: curb[0],
          ckd: ckd[0],
          krt: krt[0],
          hybridAudio: hybridAudio[0],
          qtcSuperseded: qtcSuperseded[0],
          hybridConflict: hybridConflict[0],
        };
      }).pipe(Effect.provide(layer)),
    );
    expect(res.curb?.fields.confusion).toMatchObject({ state: "Confirmed", value: true });
    expect(res.curb?.fields.systolicBloodPressure).toMatchObject({
      state: "Confirmed",
      value: 110,
    });
    expect(res.curb?.fields.diastolicBloodPressure).toMatchObject({
      state: "Confirmed",
      value: 70,
    });
    expect(res.ckd?.fields.ageYears).toMatchObject({ state: "Confirmed", value: 72 });
    expect(res.ckd?.fields.serumCreatinineMgDl?.state).toBe("Missing");
    expect(res.krt?.fields.isReceivingKidneyReplacementTherapy?.state).toBe("ExplicitlyDenied");
    expect(res.hybridAudio?.fields.hypertension).toMatchObject({
      state: "Confirmed",
      value: true,
      pendingReview: [{ uncertaintyId: "u-has", targetPath: "fields.hypertension" }],
    });
    expect(res.qtcSuperseded?.kind).toBe("computable");
    expect(res.qtcSuperseded?.fields.heartRate).toMatchObject({ state: "Confirmed", value: 42 });
    expect(res.qtcSuperseded?.fields.rrMs?.state).toBe("Missing");
    expect(res.qtcSuperseded?.pendingReview ?? []).toEqual([]);
    expect(res.qtcSuperseded?.fields.rrMs?.pendingReview).toBeUndefined();
    expect(res.hybridConflict?.fields.hypertension?.state).toBe("Missing");
  } finally {
    await adapter.dispose?.();
  }
});
