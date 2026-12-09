import { expect, test } from "bun:test";
import {
  ClinicianAiSettings,
  PublicClinicianAiSettings,
} from "@medsuite/contracts/ai/provider-config";
import { Schema } from "effect";
import { providerForm, validateAiSettings } from "@medsuite/client-runtime/ai-settings-form";

const cloud = {
  kind: "cloud_zdr",
  providerId: "clinical-zdr",
  baseUrl: "https://zdr.example.test/v1",
  model: "scribe-model",
  zdrAllowlistId: "clinic",
  requireDeidentification: true,
} as const;

test("sends independent providers with reversible de-identification by default", () => {
  const settings = validateAiSettings({
    stt: {
      kind: "local",
      baseUrl: " http://127.0.0.1:8080 ",
      model: " whisper ",
      apiKey: "",
      hasApiKey: false,
      removeKey: false,
    },
    deidentifier: {
      kind: "local",
      baseUrl: " http://127.0.0.1:11434/v1 ",
      model: " qwen2.5:1.5b ",
      apiKey: "",
      hasApiKey: false,
      removeKey: false,
    },
    scribe: { ...cloud, apiKeyRef: " SCRIBE " },
    score_extractor: { ...cloud, model: "score-model", apiKeyRef: "SCORES" },
    rx_selector: { kind: "disabled" },
  });
  expect(Schema.decodeUnknownSync(ClinicianAiSettings)(settings)).toEqual({
    stt: { kind: "local", baseUrl: "http://127.0.0.1:8080", model: "whisper" },
    deidentifier: { kind: "local", baseUrl: "http://127.0.0.1:11434/v1", model: "qwen2.5:1.5b" },
    scribe: { ...cloud, apiKeyRef: "SCRIBE" },
    score_extractor: { ...cloud, model: "score-model", apiKeyRef: "SCORES" },
  });
});

test("requires review of credentials omitted by the settings endpoint", () => {
  const local = providerForm({
    kind: "local",
    baseUrl: "http://localhost:11434",
    model: "local",
    hasApiKey: true,
  });
  const zdr = providerForm(cloud);
  expect(() => validateAiSettings({ score_extractor: local })).toThrow("confirme sua remoção");
  expect(() => validateAiSettings({ scribe: zdr })).toThrow("referência da chave");
  if (local.kind !== "local") throw new Error("Esperado provedor local.");
  expect(validateAiSettings({ score_extractor: { ...local, removeKey: true } })).toEqual({
    score_extractor: { kind: "local", baseUrl: "http://localhost:11434", model: "local" },
  });
});

test("round trips the managed Nemotron, OpenMed PII, d1-2B decision and score_extractor providers", () => {
  const nemotron = { kind: "nemotron" } as const;
  const openmed = { kind: "openmed_pii" } as const;
  const d1 = { kind: "d1_2b" } as const;
  const stored = {
    stt: nemotron,
    deidentifier: openmed,
    score_router: d1,
    rx_selector: d1,
    scribe: { ...cloud, apiKeyRef: "SCRIBE" },
    score_extractor: {
      kind: "local" as const,
      baseUrl: "http://127.0.0.1:18443/v1",
      model: "inkling",
    },
  };
  const publicStored = {
    stt: nemotron,
    deidentifier: openmed,
    score_router: d1,
    rx_selector: d1,
    scribe: cloud,
    score_extractor: {
      kind: "local" as const,
      baseUrl: "http://127.0.0.1:18443/v1",
      model: "inkling",
      hasApiKey: false,
    },
  };
  const decoded = Schema.decodeUnknownSync(PublicClinicianAiSettings)(publicStored);
  expect(
    validateAiSettings({
      stt: providerForm(decoded.stt),
      deidentifier: providerForm(decoded.deidentifier),
      score_router: providerForm(decoded.score_router),
      rx_selector: providerForm(decoded.rx_selector),
      scribe: { ...cloud, apiKeyRef: "SCRIBE" },
      score_extractor: providerForm(decoded.score_extractor),
    }),
  ).toEqual(stored);
  expect(Schema.decodeUnknownSync(ClinicianAiSettings)(stored)).toEqual(stored);
  expect(() => Schema.decodeUnknownSync(ClinicianAiSettings)({ scribe: nemotron })).toThrow();
  expect(() => Schema.decodeUnknownSync(ClinicianAiSettings)({ scribe: d1 })).toThrow();
  expect(() => Schema.decodeUnknownSync(ClinicianAiSettings)({ scribe: openmed })).toThrow();
  expect(() => validateAiSettings({ deidentifier: providerForm(decoded.stt) })).toThrow();
  expect(() => validateAiSettings({ scribe: providerForm(decoded.score_router) })).toThrow();
});

test("rejects cloud speech recognition, cloud deidentifier, missing local deidentifier, and non-loopback local endpoints", () => {
  expect(() => validateAiSettings({ stt: { ...cloud, apiKeyRef: "STT" } })).toThrow(
    "A transcrição exige um provedor local",
  );
  expect(() => validateAiSettings({ deidentifier: { ...cloud, apiKeyRef: "DEID" } })).toThrow(
    "A desidentificação exige um provedor local",
  );
  expect(() => validateAiSettings({ scribe: { ...cloud, apiKeyRef: "SCRIBE" } })).toThrow(
    "Cloud ZDR exige um modelo local de desidentificação configurado",
  );
  expect(() =>
    validateAiSettings({
      scribe: {
        kind: "local",
        baseUrl: "http://outside.example.test",
        model: "local",
        apiKey: "",
        hasApiKey: false,
        removeKey: false,
      },
    }),
  ).toThrow("endereço local");
});

test("direct text selection does not require a detector and preserves the explicit flag", () => {
  const selected = { ...cloud, apiKeyRef: "SCRIBE", requireDeidentification: false };
  expect(validateAiSettings({ scribe: selected })).toEqual({ scribe: selected });
  expect(providerForm({ ...cloud, requireDeidentification: false })).toMatchObject({
    requireDeidentification: false,
  });
});
