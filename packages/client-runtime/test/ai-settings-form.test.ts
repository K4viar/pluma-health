import { expect, test } from "bun:test";
import { providerForm, validateAiSettings } from "../src/ai-settings-form";

const cloud = {
  kind: "cloud_zdr",
  providerId: "clinical-zdr",
  baseUrl: "https://zdr.example.test/v1",
  model: "scribe-model",
  zdrAllowlistId: "clinic",
  requireDeidentification: true,
} as const;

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

test("shared settings retain managed providers in the intended roles", () => {
  const saved = {
    stt: { kind: "nemotron" },
    deidentifier: { kind: "openmed_pii" },
    score_router: { kind: "d1_2b" },
    rx_selector: { kind: "d1_2b" },
  } as const;
  expect(
    validateAiSettings({
      stt: providerForm(saved.stt),
      deidentifier: providerForm(saved.deidentifier),
      score_router: providerForm(saved.score_router),
      rx_selector: providerForm(saved.rx_selector),
    }),
  ).toEqual(saved);
  expect(() => validateAiSettings({ deidentifier: providerForm(saved.stt) })).toThrow();
  expect(() => validateAiSettings({ scribe: providerForm(saved.score_router) })).toThrow();
});
