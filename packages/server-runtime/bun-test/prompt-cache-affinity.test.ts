import { expect, test } from "bun:test";
import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";
import {
  makePromptCacheAffinity,
  type PromptCacheScope,
} from "../src/services/prompt-cache-affinity";

test("opaque cache affinity is stable only inside the same authorized scope and model route", () => {
  const route: CloudZdrProvider = {
    kind: "cloud_zdr",
    providerId: "openrouter",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "model/example",
    apiKeyRef: "TEST",
    requireDeidentification: true,
    zdrAllowlistId: "approved",
  };
  const scope: PromptCacheScope = {
    vaultId: "vault",
    actorId: "actor",
    kind: "assistant-thread",
    subjectId: "thread",
    patientId: "patient",
  };
  const make = makePromptCacheAffinity();
  const id = make(scope, route);
  expect(id).toMatch(/^[a-f0-9]{64}$/u);
  expect(make({ ...scope }, { ...route })).toBe(id);
  for (const variant of [
    { ...scope, vaultId: "other-vault" },
    { ...scope, actorId: "other-actor" },
    { ...scope, subjectId: "other-thread" },
    { ...scope, patientId: "other-patient" },
    { ...scope, kind: "encounter" as const },
  ])
    expect(make(variant, route)).not.toBe(id);
  expect(make(scope, { ...route, model: "other-model" })).not.toBe(id);
  expect(make(scope, { ...route, apiKeyRef: "OTHER_KEY" })).not.toBe(id);
  expect(make(scope, { ...route, requireDeidentification: false })).not.toBe(id);
  expect(makePromptCacheAffinity()(scope, route)).not.toBe(id);
});
