import { afterAll, expect, test } from "bun:test";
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
  modelRegistryLayer,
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
  TranscriptionEngine,
  reconcileDiarization,
  transcriptionEngineLayer,
  type DecisionModel,
  type RecognizedTurn,
  type ScorePipelineInput,
  withZdrTextPolicy,
} from "../src";
import {
  draftScribe,
  finishReason,
  modelUsage as usage,
  responses,
  textResponse,
} from "./fixtures";

const encounterId = EncounterId.make("encounter-test");
const patientId = PatientId.make("patient-test");
const turnId = TranscriptTurnId.make("turn-test");
const date = "2026-06-13T12:00:00.000Z";
const nativeEngine = createNativeLeanEngineAdapter();
afterAll(() => nativeEngine.dispose?.());

function scoresWith(registry: ReturnType<typeof modelRegistryLayer>) {
  return scorePipelineLayer(nativeEngine).pipe(Layer.provide(registry));
}

function extractorLayer(model: MockLanguageModelV4, nativeCalculatorTools?: boolean) {
  return scoresWith(
    modelRegistryLayer(
      {},
      {
        models: { score_extractor: model },
        ...(nativeCalculatorTools === undefined ? {} : { nativeCalculatorTools }),
      },
    ),
  );
}

function runScore<A, E, LayerError>(
  layer: Layer.Layer<ScorePipeline, LayerError>,
  run: (score: ScorePipeline["Service"]) => Effect.Effect<A, E>,
) {
  return Effect.runPromise(Effect.flatMap(ScorePipeline, run).pipe(Effect.provide(layer)));
}

function scoreInput(sources: ScorePipelineInput["sources"]): ScorePipelineInput {
  return { encounterId, patientId, sources };
}

const chart = (sourceId: string, text: string) => ({
  sourceKind: "structured_chart" as const,
  sourceId,
  text,
});
const lab = (sourceId: string, text: string, observedAt?: string) => ({
  sourceKind: "lab_result" as const,
  sourceId,
  text,
  ...(observedAt === undefined ? {} : { observedAt }),
});
const vitalSign = (sourceId: string, text: string, observedAt?: string) => ({
  sourceKind: "vital_sign" as const,
  sourceId,
  text,
  ...(observedAt === undefined ? {} : { observedAt }),
});
const audioSource = (
  sourceId: string,
  text: string,
  uncertainties?: readonly AcousticUncertainty[],
) => ({
  sourceKind: "audio_transcript" as const,
  sourceId,
  text,
  ...(uncertainties === undefined ? {} : { uncertainties }),
});

function runRx<A, E, RegistryError, PortError>(
  registry: Layer.Layer<ModelRegistry, RegistryError>,
  run: (rx: RxSuggestionPipeline["Service"]) => Effect.Effect<A, E>,
  port: Layer.Layer<RxProtocolPort, PortError> | typeof RxProtocolPortLive = RxProtocolPortLive,
) {
  return Effect.runPromise(
    Effect.flatMap(RxSuggestionPipeline, run).pipe(
      Effect.provide(RxSuggestionPipelineLive.pipe(Layer.provide(registry), Layer.provide(port))),
    ),
  );
}

const note = (text: string, sourceId = "note") => ({
  sourceKind: "manual_note" as const,
  sourceId,
  text,
});

const confirmed = (field: string, value: unknown, excerpt: string, sourceIndex = 0) => ({
  field,
  value,
  excerpt,
  state: "Confirmed",
  sourceIndex,
});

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
      confirmed("ageYears", 70, "Idade 70"),
      confirmed("respiratoryRate", 22, "FR 22"),
      confirmed("heartRate", 22, "FR 22"),
    ],
  }));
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
    const registry = modelRegistryLayer(
      {},
      {
        models: { score_extractor: model },
        nativeCalculatorTools: native,
        experimentalCalculatorBatch: true,
      },
    );

    const cards = await runScore(scoresWith(registry), (score) =>
      score.extractCalculators(scoreInput([note("Idade 70; FR 22. FC ainda não aferida.")]), ids),
    );
    expect(cards.map((card) => card.calculatorId)).toEqual(ids.map((id) => CalculatorId.make(id)));
    expect(cards.every((card) => card.fields.respiratoryRate?.state === "Confirmed")).toBe(true);
    expect(cards[1]?.fields.heartRate?.state).toBe("Missing");
    expect(model.doGenerateCalls).toHaveLength(invalid ? 3 : 1);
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
  const vital = vitalSign("current-vitals", "PA: 120/80 mmHg\nFC: 72 bpm", date);
  const registry = modelRegistryLayer({});
  const direct = await runScore(scoresWith(registry), (score) =>
    score.extractCalculators(scoreInput([vital]), [calculatorId]),
  );
  expect(direct).toHaveLength(1);
  expect(direct[0]?.kind).toBe("computable");
  expect(direct[0]?.fields.systolicBpMmHg).toMatchObject({
    state: "Confirmed",
    value: 120,
    evidence: { sourceId: vital.sourceId, excerpt: "PA: 120/80 mmHg", observedAt: date },
  });
  expect(direct[0]?.fields.diastolicBpMmHg).toMatchObject({ state: "Confirmed", value: 80 });
  const separated = await runScore(scoresWith(registry), (score) =>
    score.extractCalculators(scoreInput([{ ...vital, text: "PAS: 120 mmHg; PAD: 80 mmHg" }]), [
      calculatorId,
    ]),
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
  const withModel = modelRegistryLayer({}, { models: { score_extractor: model } });
  for (const sources of [
    [vital, { ...vital, sourceId: "other-vitals", text: "PA: 150/90 mmHg" }],
    [{ ...vital, text: "FC: 72 bpm" }],
    [{ ...vital, text: "PAS: 120 mmHg; PAD: 80 mmHg; medida anterior, desconsiderar." }],
  ]) {
    const cards = await runScore(scoresWith(withModel), (score) =>
      score.extractCalculators(scoreInput(sources), [calculatorId]),
    );
    expect(cards[0]?.kind).toBe("partial");
  }
  expect(model.doGenerateCalls).toHaveLength(3);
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
  const quotedRegistry = modelRegistryLayer(
    { scribe: provider },
    {
      allowlist,
      models: {
        scribe: quotedMock,
        deidentifier: detector([{ text: quotedName, category: "name" }]),
      },
    },
  );
  const quotedProposal = await draftScribe(quotedRegistry, {
    encounterId,
    patientId,
    manualSections: {},
    structuredChartSections: {},
    transcriptTurns: [{ turnId, text: `${quotedName} relata melhora`, startedAtMs: 5 }],
    contextPii: { patientNames: [quotedName] },
  });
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
  const registry = modelRegistryLayer({}, { models: { scribe: model } });
  const proposal = await draftScribe(registry, {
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
  const acousticInput = audioSource("recording", "Pneumonia. Tosse.", [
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
  ]);
  const extractorMock = responses({
    fields: [
      confirmed("mode", "curb-65", "CURB-65"),
      { field: "confusion", state: "ExplicitlyDenied", sourceIndex: 0, excerpt: "Nega confusão" },
      confirmed("respiratoryRate", 24, "FR 24"),
      confirmed("systolicBloodPressure", 110, "PAS 110"),
      confirmed("diastolicBloodPressure", 70, "PAD 70"),
      confirmed("ageYears", 72, "idade 72"),
      confirmed("urea", { value: 5, unit: "mmol-l" }, "ureia 5 mmol/L"),
    ],
  });
  const decisionRegistry = modelRegistryLayer(
    { score_router: { kind: "d1_2b" }, rx_selector: { kind: "d1_2b" } },
    { d1DecisionModel: d1Mock, models: { scribe: extractorMock } },
  );
  const scoreLayer = scoresWith(decisionRegistry);
  const cards = await runScore(scoreLayer, (score) =>
    score.propose(
      scoreInput([
        note(
          "Pneumonia. CURB-65. Nega confusão. FR 24; PAS 110; PAD 70; idade 72; ureia 5 mmol/L.",
        ),
        acousticInput,
      ]),
    ),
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

  const rxProposals = await runRx(decisionRegistry, (rx) =>
    rx.propose({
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
    }),
  );
  expect(rxProposals.map(({ protocolId }) => String(protocolId))).toEqual([
    "pneumonia-comunitaria",
  ]);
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
  const audio = audioSource("turn-1", "FR 32.", [voiceChoice("u-resp", "32", "22", 3)]);
  const model = responses(
    { fields: [confirmed("respiratoryRate", 32, "FR 32")], resolvedByDoctorNoteIds: ["inventado"] },
    { fields: [] },
    { fields: [confirmed("respiratoryRate", 32, "FR 32", 1)] },
  );
  const [first, missing, noted] = await runScore(extractorLayer(model), (score) =>
    Effect.forEach(
      [
        [audio],
        [{ ...audio, text: "FR .", uncertainties: [voiceChoice("u-lacuna", "", "22", 3)] }],
        [audio, note("FR 22.", "nota")],
      ],
      (sources) =>
        score
          .extractCalculators(scoreInput(sources), ["curb-65"])
          .pipe(Effect.map(([card]) => card)),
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
});

test("reviewed calculator fields retain their units and categorical choices and reject an incompatible respiratory unit", async () => {
  const text = "CURB-65. FR 32. Ureia 7 mmol/L.";
  const fields = [
    confirmed("mode", "curb-65", "CURB-65"),
    confirmed("respiratoryRate", 32, "FR 32"),
    confirmed("urea", { value: 7, unit: "mmol-l" }, "Ureia 7 mmol/L"),
  ];
  const uncertainties = [
    voiceChoice("mode", "CURB-65", "CRB-65", 0),
    voiceChoice("rr", "32", "22", text.indexOf("32")),
    voiceChoice("urea", "7", "4", text.indexOf("7")),
  ];
  const source = audioSource("reviewed-source", text, uncertainties);
  const updated = await runScore(
    scoresWith(modelRegistryLayer({}, { models: { score_extractor: responses({ fields }) } })),
    (scores) =>
      Effect.gen(function* () {
        const [card] = yield* scores.extractCalculators(scoreInput([source]), ["curb-65"]);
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
              uncertainties: uncertainties.map((span) =>
                Object.assign({}, span, {
                  status: "edited_manual" as const,
                  chosenText: span.id === "rr" ? "22 bpm" : span.alternatives[0]!.text,
                }),
              ),
            },
          ],
          ProposalId.make("reviewed"),
        );
      }),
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
        confirmed("respiratoryRate", 32, "FR 32", 1),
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
  const layer = extractorLayer(model);
  const cards = await runScore(layer, (score) =>
    score.extractCalculators(scoreInput([audioSource("turn", "FR 32."), note(clinicalText)]), [
      "curb-65",
      "heart-score",
      "padua",
      "qtc",
    ]),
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
  expect(padua.fields.activeCancer?.state).toBe("Missing");

  const partialCards = await runScore(layer, (score) =>
    score.extractCalculators(scoreInput([note("Solicitado CURB-65.")]), ["curb-65"]),
  );
  expect(partialCards[0]).toMatchObject({
    kind: "partial",
    fields: { urea: { state: "Missing" } },
  });
  expect(partialCards[0]?.kind === "partial" && partialCards[0].missingFieldIds).toContain("urea");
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
  const registry = modelRegistryLayer({}, { models: { score_extractor: model } });
  await runScore(scoresWith(registry), (score) =>
    Effect.gen(function* () {
      const [cage, curb, cam] = yield* score.extractCalculators(scoreInput([note(text)]), [
        "cage",
        "curb-65",
        "cam-icu-delirium",
      ]);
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
        scoreInput([
          note(
            "Compras: Faz pequenas compras sem ajuda. Apresenta esplenomegalia sintomática. QT: 410 segundos. QT: 420 ms.",
          ),
        ]),
        ["lawton", "criterios-gelf-linfoma-folicular", "qtc"],
      );
      expect(lawton?.kind === "partial" && Object.keys(lawton.knownFields)).toEqual(["shopping"]);
      expect(gelf?.kind === "partial" && Object.keys(gelf.knownFields)).toEqual([
        "hasSymptomaticSplenomegaly",
      ]);
      expect(qtc?.kind === "partial" && Object.keys(qtc.knownFields)).toEqual(["qtMs"]);
      expect(qtc?.fields["qtMs"]).toMatchObject({ value: 420 });
    }),
  );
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
    const proposals = await runRx(registry, (rx) =>
      rx.propose({
        clinicalContext: "Pneumonia adquirida na comunidade",
        sources: [
          note("Pneumonia adquirida na comunidade.", "nota"),
          audioSource("audio", "Relata alergia a amoxicilina.", [
            voiceChoice("u-alergia", "amoxicilina", "amitriptilina", 17),
          ]),
        ],
        patient: {
          patientId,
          encounterId,
          pregnant: false,
          activeAllergies: [],
          activeMedications: [],
        },
        now: date,
      }),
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
  const registry = modelRegistryLayer({}, { models: { rx_selector: model } });
  const proposals = await runRx(
    registry,
    (rx) => rx.propose({ patient, clinicalContext: "Revisão de teste", now: date }),
    port,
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
  const audio = audioSource("audio", "Usa hidralazina 25 mg.", [
    voiceChoice("u-droga", "hidralazina", "hidroxizina", 4),
  ]);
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
  const decision = modelRegistryLayer(
    { rx_selector: { kind: "d1_2b" } },
    { d1DecisionModel: selector },
  );
  const prescriptionFixture = Layer.succeed(RxProtocolPort, {
    listProtocols: () => [protocol],
    findCandidateProtocols: () => [protocol],
    getProtocol: () => protocol,
    evaluateProtocol: () =>
      Effect.succeed({ ...proposal, medications: [drug], alerts: [], blocked: false }),
  });
  const [ambiguous, resolved] = await runRx(
    decision,
    (rx) =>
      Effect.forEach(["", "Usa hidroxizina 25 mg."], (notes) =>
        rx
          .propose({
            patient,
            clinicalContext: audio.text,
            sources: [
              audio,
              audioSource("outro", "Idade 25 anos.", [voiceChoice("u-idade", "25", "35", 6)]),
              note(notes, "nota"),
            ],
          })
          .pipe(Effect.map(([card]) => card)),
      ),
    prescriptionFixture,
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
    const liveRegistry = modelRegistryLayer({}, { models: { rx_selector: liveModel } });
    const liveProposals = await runRx(liveRegistry, (rx) =>
      rx.propose({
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
      }),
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
  const cards = await runScore(extractorLayer(model), (score) =>
    Effect.gen(function* () {
      const base = { encounterId, patientId };
      const first = yield* score.extractCalculators(
        {
          ...base,
          sources: [
            note("CURB-65. Idade 70; FR 22; PAS 120; PAD 70; nega confusão; ureia 5 mmol/L."),
            audioSource("audio", "FR 32; ureia 15 mmol/L."),
          ],
        },
        ["curb-65"],
      );
      const second = yield* score.extractCalculators(
        {
          ...base,
          sources: [note("FR 22."), note("FR 32.", "another")],
        },
        ["curb-65"],
      );
      return [first[0], second[0]];
    }),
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
  const cards = await runScore(extractorLayer(model), (score) =>
    Effect.gen(function* () {
      const base = { encounterId, patientId };
      const gcs = yield* score.extractCalculators(
        {
          ...base,
          sources: [
            note(
              "Glasgow: abertura ocular 3; resposta motora 6; resposta verbal não testável por intubação.",
              "gcs",
            ),
          ],
        },
        ["gcs"],
      );
      const a1c = yield* score.extractCalculators(
        {
          ...base,
          sources: [
            lab("lab", "HbA1c atual: 6,4%."),
            audioSource("old", "No ano passado foi 9,4%."),
          ],
        },
        ["glicemia-media-estimada-pela-hba1c"],
      );
      const qtc = yield* score.extractCalculators(
        {
          ...base,
          sources: [note("QT: 442 ms; duração do QRS 92 ms. FC e RR não aferidos.")],
        },
        ["qtc"],
      );
      const phq = yield* score.extractCalculators(
        {
          ...base,
          sources: [
            note(
              "Pouco interesse ou prazer em fazer as coisas: Vários dias; Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
              "form",
            ),
          ],
        },
        ["phq-9"],
      );
      return [gcs[0], a1c[0], qtc[0], phq[0]];
    }),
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
});

test("automatic calculator selection never invokes a generative model without a decision model", async () => {
  const model = responses({ ids: ["curb-65"] });
  const layer = scorePipelineLayer().pipe(
    Layer.provide(modelRegistryLayer({}, { models: { score_router: model, scribe: model } })),
  );
  const result = runScore(layer, (score) =>
    score.propose(scoreInput([note("Pneumonia. CURB-65.")])),
  );
  await expect(result).rejects.toThrow("modelo de decisão");
  expect(model.doGenerateCalls).toHaveLength(0);
});

test("dated distinct observations retain the cited measurement and its source provenance", async () => {
  const model = responses({ fields: [confirmed("hba1cPercent", 6.4, "HbA1c: 6,4%")] });
  const layer = scoresWith(modelRegistryLayer({}, { models: { score_extractor: model } }));
  const cards = await runScore(layer, (s) =>
    s.extractCalculators(
      scoreInput([
        lab("current", "HbA1c: 6,4%", "2026-06-13"),
        lab("older", "HbA1c: 9,4%", "2025-06-13"),
        {
          sourceKind: "audio_transcript",
          sourceId: "speaker",
          text: "Meu irmão tinha HbA1c 10%.",
          speaker: "companion",
          observedAt: date,
          timestampMs: 300,
        },
      ]),
      ["glicemia-media-estimada-pela-hba1c"],
    ),
  );
  expect(cards[0]?.fields.hba1cPercent).toMatchObject({
    state: "Confirmed",
    value: 6.4,
    evidence: { sourceId: "current", observedAt: "2026-06-13" },
  });
  expect(cards[0]).toHaveProperty("engineResult");
  expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("falante=companion");
  expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("data=2025-06-13");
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
  const cards = await runScore(extractorLayer(model), (s) =>
    s.extractCalculators(scoreInput([audioSource("turn", text)]), ["curb-65"]),
  );
  expect(cards[0]?.fields.respiratoryRate).toMatchObject({
    state: "Confirmed",
    value: 22,
    evidence: { excerpt: "FR 22 irpm" },
  });
  expect(cards[0]?.fields.urea?.state).toBe("Missing");
  expect(cards[0]?.fields.confusion?.state).toBe("Missing");
});

test("an unavailable PHQ-9 interim engine result leaves a visible partial card without a score", async () => {
  const adapter = {
    ...nativeEngine,
    evaluate: async () => {
      throw new Error("Engine unavailable");
    },
  };
  const model = responses({ fields: [] });
  const registry = modelRegistryLayer({}, { models: { score_extractor: model } });
  const cards = await runScore(scorePipelineLayer(adapter).pipe(Layer.provide(registry)), (s) =>
    s.extractCalculators(
      scoreInput([
        note(
          "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
        ),
      ]),
      ["phq-9"],
    ),
  );
  expect(cards[0]).toMatchObject({
    kind: "partial",
    interimUnavailable: true,
    fields: { selfHarm: { state: "Confirmed", value: 1 } },
  });
  expect(cards[0]).not.toHaveProperty("numericScore");
  expect(cards[0]).not.toHaveProperty("interimInterpretation");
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
  const registry = modelRegistryLayer({}, { models: { scribe: model } });
  const proposal = await draftScribe(registry, {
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
  });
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
  const registry = modelRegistryLayer({}, { models: { score_extractor: model } });
  const results = await runScore(scoresWith(registry), (pipeline) =>
    Effect.forEach(notes, (text) =>
      pipeline.extractCalculators(scoreInput([note(text, "assessment")]), [
        "clearance-de-creatinina-ckd-epi",
      ]),
    ),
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
});

test.each(["omitted", "selected"] as const)(
  "score reconciliation rejects %s third-party or outdated observations",
  async (mode) => {
    const thirdParty = [
      note("Mãe: HbA1c 9,2%. Exame do acompanhante, não do paciente.", "note-third-party"),
    ];
    const outdated = [
      note("HbA1c antiga está desatualizada; aguardando nova coleta.", "note-outdated"),
      lab("lab-old", "HbA1c: 9,4%", "2024-06-13"),
    ] as const;
    for (const [sources, candidate] of [
      [thirdParty, confirmed("hba1cPercent", 9.2, "HbA1c 9,2%")],
      [outdated, confirmed("hba1cPercent", 9.4, "HbA1c: 9,4%", 1)],
    ] as const) {
      const model = responses({ fields: mode === "selected" ? [candidate] : [] });
      const [card] = await runScore(extractorLayer(model), (score) =>
        score.extractCalculators(scoreInput(sources), ["glicemia-media-estimada-pela-hba1c"]),
      );
      expect(card).toMatchObject({
        kind: "partial",
        fields: { hba1cPercent: { state: "Missing" } },
      });
    }
  },
);

test("selectWithDecisionModel enforces hierarchical thresholds, direct mode, limit, and catalog filtering", async () => {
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
    selectWithDecisionModel(decisionModel, "Paciente com dispneia e confusão.", nativeEngine, {
      strategy: "hierarchical",
      limit: 2,
    }),
  );
  expect(calls).toHaveLength(2);
  expect(calls[1]).not.toContain("acid-base-electrolytes");
  expect(hierarchical.map((entry) => entry.id)).toEqual(["gold-abe", "gcs"]);

  calls.length = 0;
  const filteredAdapter = {
    ...nativeEngine,
    getCatalog: async () => {
      const full = await nativeEngine.getCatalog();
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
});

test("discovery policy prevents requests for excluded instruments and permits explicit manual calculation", async () => {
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
  const layer = scoresWith(
    modelRegistryLayer(
      {},
      { models: { score_extractor: model }, decisionModels: { score_router: decisionModel } },
    ),
  );
  const input = scoreInput([note("Pneumonia. Avaliar CURB-65.")]);
  await runScore(layer, (scores) =>
    Effect.gen(function* () {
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
    }),
  );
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
  const model = responses({ fields: [] }, { fields: [] }, { fields: [] });
  const registry = modelRegistryLayer({}, { models: { score_extractor: model } });
  const inputs = [
    "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Vários dias.",
    "Item 9. Pensar que seria melhor estar morto ou em se ferir de alguma forma: Nenhum dia.",
    "PHQ-9 ainda não respondido.",
  ];
  const cards = await runScore(scoresWith(registry), (scores) =>
    Effect.forEach(inputs, (text) =>
      scores.extractCalculators(scoreInput([note(text, "form")]), ["phq-9"]),
    ),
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
});

test("shared structured calculator schema keeps each instrument's field boundary", async () => {
  const ids = ["curb-65", "nacional-para-alerta-precoce-2-news-2"];
  const model = responses(
    {
      fields: [confirmed("ageYears", 70, "Idade 70"), confirmed("heartRate", 88, "FC 88 bpm")],
    },
    {
      fields: [
        confirmed("urea", { value: 7, unit: "mmol-l" }, "Ureia 7 mmol/L"),
        confirmed("heartRate", 88, "FC 88 bpm"),
        confirmed("ageYears", 70, "Idade 70"),
      ],
    },
  );
  const registry = modelRegistryLayer(
    {},
    {
      models: { score_extractor: model },
      experimentalSharedScoreSchema: true,
      nativeCalculatorTools: false,
    },
  );
  const input = scoreInput([note("Idade 70; FC 88 bpm; Ureia 7 mmol/L.")]);
  const cards = await runScore(scoresWith(registry), (score) =>
    score.extractCalculators(input, ids),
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
});

test("a score cannot treat a detection threshold or the superseded exact measurement as current", async () => {
  const fields = [
    confirmed("hba1cPercent", 6.4, "HbA1c: 6,4%"),
    confirmed("hba1cPercent", 5, "HbA1c: <5%", 1),
  ];
  const model = responses({ fields });
  const registry = modelRegistryLayer({}, { models: { score_extractor: model } });
  const [card] = await runScore(scoresWith(registry), (s) =>
    s.extractCalculators(
      scoreInput([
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
      ]),
      ["glicemia-media-estimada-pela-hba1c"],
    ),
  );
  expect(card?.fields.hba1cPercent?.state).toBe("Missing");
  expect(card).not.toHaveProperty("engineResult");
  expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain("HbA1c: <5%");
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
  const layer = extractorLayer(model);
  const [card] = await runScore(layer, (s) =>
    s.extractCalculators(
      scoreInput([
        note(
          "Idade: 54 anos; Sexo: masculino; rhythmContext: regular-unpaced; QT: 420 ms; QRS: 90 ms; FC: 72 bpm; RR: 833 ms.",
          "note-qtc",
        ),
      ]),
      ["qtc"],
    ),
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

  const validResult = await runScore(layer, (s) =>
    s.complete(card, {
      ...card.fields,
      rrMs: { state: "Confirmed", value: 833, evidence: ev },
    }),
  );
  expect(validResult.kind).toBe("computable");
  expect(String(validResult.calculatorId)).toBe("qtc");
});

test("score extraction ignores emitted Missing rows and null ExplicitlyDenied values while keeping fail-closed missing evidence", async () => {
  const model = responses({
    fields: [
      confirmed("ageYears", 70, "Idade 70"),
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
  const registry = modelRegistryLayer(
    {},
    { models: { score_extractor: model }, nativeCalculatorTools: false },
  );
  const [card] = await runScore(scoresWith(registry), (s) =>
    s.extractCalculators(
      scoreInput([note("Idade 70. Nega confusão mental. Ureia não coletada.", "note-1")]),
      ["curb-65"],
    ),
  );
  expect(card?.kind).toBe("partial");
  expect(card?.fields.ageYears).toMatchObject({ state: "Confirmed", value: 70 });
  expect(card?.fields.confusion).toMatchObject({ state: "ExplicitlyDenied" });
  expect(card?.fields.urea).toMatchObject({
    state: "Missing",
    evidence: { sourceId: null, checkedSources: ["manual_note:note-1"] },
  });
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
        confirmed("ageGroup", "65-74", "idade setenta e dois anos", 1),
        confirmed("sex", "male", "sexo masculino", 1),
      ],
    },
    {
      fields: [
        confirmed("systolicBpMmHg", 118, "Pressão arterial sistólica 118 mmHg", 1),
        confirmed("diastolicBpMmHg", 74, "pressão arterial diastólica 74 mmHg.", 1),
      ],
    },
  );
  const layer = extractorLayer(model, false);
  const [chads, pam] = await runScore(layer, (score) =>
    Effect.gen(function* () {
      const a = yield* score.extractCalculators(
        scoreInput([
          note(
            "Fibrilação atrial não valvar. Hipertensão, diabetes tipo 2 e infarto prévio. Nega insuficiência cardíaca. Nega AVC ou AIT.",
            "avaliacao",
          ),
          audioSource("turn-1", "Para os escores: idade setenta e dois anos; sexo masculino."),
        ]),
        ["chads-vasc"],
      );
      const b = yield* score.extractCalculators(
        scoreInput([
          note("E-mail enzo.exemplo@example.invalid para resultado de exame.", "contato"),
          vitalSign(
            "vital-pa",
            "Pressão arterial sistólica 118 mmHg; pressão arterial diastólica 74 mmHg.",
            "2026-06-03",
          ),
        ]),
        ["pressao-arterial-media-pam"],
      );
      return [a[0], b[0]];
    }),
  );
  expect(chads?.kind).toBe("computable");
  expect(chads?.kind === "computable" && chads.numericScore).toBe(4);
  expect(pam?.kind).toBe("computable");
  expect(pam?.fields.systolicBpMmHg).toMatchObject({ state: "Confirmed", value: 118 });
  expect(pam?.fields.diastolicBpMmHg).toMatchObject({ state: "Confirmed", value: 74 });
});

test("prescription routing shares an identical system prompt and leading context across group and protocol stages", async () => {
  const model = responses(
    { ids: ["outpatient:endocrinologia-e-eletrolitos"] },
    { ids: ["diabetes-tipo-2-inicial"] },
  );
  const registry = modelRegistryLayer({}, { models: { rx_selector: model } });
  const proposals = await runRx(registry, (rx) =>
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
  const registry = modelRegistryLayer({}, { models: { scribe: model } });
  const proposal = await draftScribe(registry, {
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
  });
  expect(proposal.evidence.map((ref) => ref.sourceId)).toEqual(["custom-manual-avaliacao-id"]);
});

test("ScorePipeline prioritizes higher-authority QTc FC over audio RR, holds same-priority FC+RR as partial, and verifies registration demographics", async () => {
  const model = responses(
    {
      fields: [
        confirmed("ageYears", 59, "Idade: 59 anos"),
        confirmed("sex", "male", "Sexo: masculino"),
        confirmed("qtMs", 480, "QT 480 ms", 1),
        confirmed("qrsDurationMs", 110, "QRS 110 ms", 1),
        confirmed("heartRate", 42, "FC 42 bpm", 1),
        confirmed("rrMs", 1428, "RR 1428 ms", 2),
        confirmed("rhythmContext", "regular-unpaced", "ritmo regular sem marca-passo", 1),
      ],
    },
    {
      fields: [
        confirmed("ageYears", 59, "Idade: 59 anos"),
        confirmed("sex", "male", "Sexo: masculino"),
        confirmed("qtMs", 480, "QT 480 ms", 1),
        confirmed("qrsDurationMs", 110, "QRS 110 ms", 1),
        confirmed("heartRate", 120, "FC 120 bpm", 1),
        confirmed("rrMs", 1428, "RR 1428 ms", 1),
        confirmed("rhythmContext", "regular-unpaced", "ritmo regular sem marca-passo", 1),
      ],
    },
    {
      fields: [
        confirmed("ageYears", 72, "Idade: 72 anos"),
        confirmed("sex", "female", "Sexo: feminino"),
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
        confirmed("serumCreatinineMgDl", 1.0, "Creatinina sérica: 1,0 mg/dL", 1),
      ],
    },
    {
      fields: [confirmed("ageOver65", true, "Idade: 72 anos")],
    },
    {
      fields: [confirmed("ageOver65", true, "Idade: 65 anos")],
    },
  );
  const layer = extractorLayer(model, false);
  const [qtcOk, qtcConflict, ckd, hbOver, hbBoundary] = await runScore(layer, (score) =>
    Effect.gen(function* () {
      const reg59 = chart("reg-59", "Idade: 59 anos\nSexo: masculino");
      const a = yield* score.extractCalculators(
        scoreInput([
          reg59,
          chart("ecg-ok", "QT 480 ms; QRS 110 ms; FC 42 bpm; ritmo regular sem marca-passo."),
          audioSource("turn-rr", "RR 1428 ms."),
        ]),
        ["qtc"],
      );
      const b = yield* score.extractCalculators(
        scoreInput([
          reg59,
          chart(
            "ecg-bad",
            "QT 480 ms; QRS 110 ms; FC 120 bpm; RR 1428 ms; ritmo regular sem marca-passo.",
          ),
        ]),
        ["qtc"],
      );
      const reg72 = chart(
        "reg-72",
        "Idade: 72 anos\nSexo: feminino\nGestante: não\nCreatinina instável: não",
      );
      const c = yield* score.extractCalculators(
        scoreInput([reg72, lab("lab-cr", "Creatinina sérica: 1,0 mg/dL.")]),
        ["clearance-de-creatinina-ckd-epi"],
      );
      const d = yield* score.extractCalculators(scoreInput([reg72]), ["has-bled"]);
      const e = yield* score.extractCalculators(scoreInput([chart("reg-65", "Idade: 65 anos")]), [
        "has-bled",
      ]);
      return [a[0], b[0], c[0], d[0], e[0]];
    }),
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
});

const missing = { state: "Missing" };
const explicitlyDenied = { state: "ExplicitlyDenied" };
const observed = (value: unknown) => ({ state: "Confirmed", value });
const news = "nacional-para-alerta-precoce-2-news-2";
const ckdEpi = "clearance-de-creatinina-ckd-epi";
const pam = "pressao-arterial-media-pam";

async function expectScoreFields(
  calculatorId: string,
  text: string,
  fields: readonly unknown[],
  expected: Record<string, unknown>,
) {
  const layer = extractorLayer(responses({ fields }), false);
  const [card] = await runScore(layer, (score) =>
    score.extractCalculators(scoreInput([note(text, "n")]), [calculatorId]),
  );
  expect(card?.fields).toMatchObject(expected);
}

test.each([
  ["phq-9", "Nega ideação suicida.", "selfHarm", 3, missing],
  ["phq-9", "Nega ideação suicida.", "selfHarm", 0, observed(0)],
  ["performance-ecog", "ECOG 1, realiza atividades leves.", "score", "4", missing],
  ["performance-ecog", "ECOG 1, realiza atividades leves.", "score", "1", observed("1")],
  [news, "Paciente alerta e orientado.", "consciousness", "unresponsive", missing],
  [news, "Paciente alerta e orientado.", "consciousness", "alert", observed("alert")],
  [news, "Paciente não está alerta.", "consciousness", "alert", missing],
  [news, "Paciente não está alerta.", "consciousness", "new-confusion", observed("new-confusion")],
  ["curb-65", "Idade <18 anos.", "ageYears", 18, missing],
  ["curb-65", "Idade >65 anos.", "ageYears", 65, missing],
  ["has-bled", "Idade <65 anos.", "ageOver65", true, missing],
  ["curb-65", "Tabagismo 20 anos-maço.", "ageYears", 20, missing],
  ["curb-65", "Infarto prévio (5 anos atrás).", "ageYears", 5, missing],
  ["curb-65", "Idade 72 anos, hipertenso há 10 anos.", "ageYears", 72, observed(72)],
  [ckdEpi, "Creatinina estável. Paciente irá retornar.", "hasUnstableCreatinine", true, missing],
  [news, "Em ar ambiente.", "supplementalOxygen", true, missing],
  ["curb-65", "Paciente não está alerta.", "confusion", true, observed(true)],
  ["chads-vasc", "Hipertensão mas não usa medicação.", "hypertension", true, observed(true)],
  [pam, "PAS 85-110 mmHg.", "systolicBpMmHg", 85, missing],
] as const)(
  "%s: %s — %s candidate %j needs specific evidence",
  (id, text, field, value, expected) =>
    expectScoreFields(id, text, [confirmed(field, value, text)], { [field]: expected }),
);

test.each([
  ["Troponina não coletada.", "Idade: 2 anos.", missing],
  ["Troponina >= 3x LSN.", "Idade: 70 anos.", observed(2)],
] as const)("HEART evidence: %s %s", (troponin, age, expected) =>
  expectScoreFields(
    "heart-score",
    troponin + " " + age,
    [confirmed("troponin", 2, troponin), confirmed("age", 2, age)],
    { troponin: expected, age: expected },
  ),
);

test.each([
  ["PAM 80 mmHg.", true, missing],
  ["PAM 80 mmHg.", false, missing],
  ["PAM 80 mmHg, sem drogas vasoativas.", false, observed({ map: 80, vasoactiveStatus: "none" })],
] as const)("SOFA: %s with claimed dobutamine use %s", (text, inUse, expected) =>
  expectScoreFields(
    "sofa",
    text,
    [
      confirmed(
        "cardiovascular",
        {
          map: 80,
          vasoactiveStatus: "none",
          dopamine: { inUse: false },
          dobutamine: { inUse },
          epinephrine: { inUse: false },
          norepinephrine: { inUse: false },
        },
        text,
      ),
    ],
    { cardiovascular: expected },
  ),
);

test.each([
  [news, "Em ar ambiente.", "supplementalOxygen", explicitlyDenied],
  ["curb-65", "Paciente não está alerta.", "confusion", missing],
] as const)("%s: %s only denies the supported concept", (id, excerpt, field, expected) =>
  expectScoreFields(id, excerpt, [{ field, excerpt, sourceIndex: 0, state: "ExplicitlyDenied" }], {
    [field]: expected,
  }),
);

test("normal creatinine stability is evidence, but cannot validate a mismatched SI unit", () =>
  expectScoreFields(
    ckdEpi,
    "Creatinina estável. Creatinina 120 µmol/L.",
    [
      {
        field: "hasUnstableCreatinine",
        sourceIndex: 0,
        excerpt: "Creatinina estável.",
        state: "ExplicitlyDenied",
      },
      confirmed("serumCreatinineMgDl", 120, "Creatinina 120 µmol/L."),
    ],
    { hasUnstableCreatinine: explicitlyDenied, serumCreatinineMgDl: missing },
  ));

test("negated atrial classification does not negate neighboring comorbidities", () => {
  const text = "Fibrilação atrial não valvar, hipertensão e diabetes tipo 2.";
  return expectScoreFields(
    "chads-vasc",
    text,
    [confirmed("hypertension", true, text), confirmed("diabetes", true, text)],
    { hypertension: observed(true), diabetes: observed(true) },
  );
});

test("HAS-BLED rejects apixaban as a predisposing drug and keeps normal kidney function and INR missing", () =>
  expectScoreFields(
    "has-bled",
    "Em uso de apixabana 5 mg. Função renal normal. INR na faixa terapêutica.",
    [
      confirmed("drugsPredisposingBleeding", true, "Em uso de apixabana 5 mg."),
      confirmed("abnormalRenalFunction", true, "Função renal normal."),
      confirmed("labileInr", true, "INR na faixa terapêutica."),
    ],
    { drugsPredisposingBleeding: missing, abnormalRenalFunction: missing, labileInr: missing },
  ));

test.each(["Nega PA 120/80 mmHg.", "PA 120/80 ou 140/90 mmHg."])(
  "mean arterial pressure rejects an unusable reading: %s",
  (text) =>
    expectScoreFields(
      pam,
      text,
      [confirmed("systolicBpMmHg", 120, text), confirmed("diastolicBpMmHg", 80, text)],
      { systolicBpMmHg: missing, diastolicBpMmHg: missing },
    ),
);

test("invalidation scoping, Lean KRT key, hybrid audio review, superseded exclusive pendingReview, hybrid conflicts and ReDoS guard", async () => {
  // ReDoS guard: 50k non-matching characters must run in linear time
  const start = performance.now();
  expect(hasContextualQualifier("a".repeat(50_000) + "!")).toBe(false);
  expect(performance.now() - start).toBeLessThan(200);

  const model = responses(
    // 1. "Hipótese diagnóstica:" + "Esposa relata confusão mental." + "passado" does not wipe PAS
    {
      fields: [
        confirmed("confusion", true, "Esposa relata confusão mental."),
        confirmed("systolicBloodPressure", 110, "PAS: 110 mmHg", 1),
        confirmed("diastolicBloodPressure", 70, "PAD: 70 mmHg", 1),
      ],
    },
    // 2. "Desconsiderar creatinina antiga." invalidates lab creatinina without wiping manual note
    {
      fields: [
        confirmed("serumCreatinineMgDl", 2.5, "Creatinina sérica: 2,5 mg/dL", 1),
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
        confirmed("qtMs", 480, "QT 480 ms", 1),
        confirmed("qrsDurationMs", 110, "QRS 110 ms", 1),
        confirmed("heartRate", 42, "FC 42 bpm", 1),
        confirmed("rhythmContext", "regular-unpaced", "ritmo regular sem marca-passo", 1),
        confirmed("rrMs", 1428, "RR 1428 ms.", 2),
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
  const layer = extractorLayer(model, false);
  const res = await runScore(layer, (score) =>
    Effect.gen(function* () {
      const curb = yield* score.extractCalculators(
        scoreInput([
          note(
            "Hipótese diagnóstica: pneumonia comunitária. Esposa relata confusão mental. Ano passado teve internação. Desconsiderar creatinina antiga.",
            "note-hd",
          ),
          vitalSign("vital-bp", "PAS: 110 mmHg; PAD: 70 mmHg.", date),
        ]),
        ["curb-65"],
      );
      const ckd = yield* score.extractCalculators(
        scoreInput([
          note("Desconsiderar creatinina antiga. Idade 72 anos.", "note-cr"),
          lab("lab-cr-old", "Creatinina sérica: 2,5 mg/dL.", date),
        ]),
        ["clearance-de-creatinina-ckd-epi"],
      );
      const krt = yield* score.extractCalculators(
        scoreInput([note("Terapia renal substitutiva: não.", "note-krt")]),
        ["renal-drug-dosing"],
      );
      const hybridAudioText = "Paciente tem hipertensão arterial.";
      const hybridAudio = yield* score.extractCalculators(
        scoreInput([
          audioSource("turn-has", hybridAudioText, [
            voiceChoice(
              "u-has",
              "hipertensão",
              "hipotensão",
              hybridAudioText.indexOf("hipertensão"),
            ),
          ]),
        ]),
        ["chads-vasc"],
      );
      const qtcSuperseded = yield* score.extractCalculators(
        scoreInput([
          chart("reg-59", "Idade: 59 anos\nSexo: masculino"),
          chart("ecg-ok", "QT 480 ms; QRS 110 ms; FC 42 bpm; ritmo regular sem marca-passo."),
          audioSource("turn-rr", "RR 1428 ms.", [voiceChoice("u-rr", "1428", "1200", 3)]),
        ]),
        ["qtc"],
      );
      const hybridConflict = yield* score.extractCalculators(
        scoreInput([
          note("Paciente apresenta hipertensão arterial.", "note-a"),
          note("Nega hipertensão arterial.", "note-b"),
        ]),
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
    }),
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
});
