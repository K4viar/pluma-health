import { vaultAccessId } from "../src/services/encounter-identity";
import { expect, setSystemTime, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { ModelRegistry } from "@pluma/ai-pipeline";
import { SttProvider } from "@pluma/contracts/ai/provider-config";
import type {
  ClinicianAiSettings,
  CloudZdrProvider,
  LocalProvider,
} from "@pluma/contracts/ai/provider-config";
import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { makeNativeRuntime } from "../src/native-runtime";
import { AiSettingsService } from "../src/services/ai-settings";
import { EncounterAiService } from "../src/services/encounter-ai";
import { ManagedResources } from "../src/services/local-resources";
import { catalog } from "../src/services/local-resources/catalog";
import { installPaths } from "../src/services/local-resources/installation";
import { NativeClinicalService } from "../src/services/native-clinical";
import { NativePatientService } from "../src/services/native-patient";
import { VaultLifecycleService } from "../src/services/vault-lifecycle";

test("deactivating managed OpenMed preserves local decisions and blocks cloud generation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-managed-ai-"));
  const openMed = catalog.deidentification.stable;
  const paths = installPaths(directory, "deidentification", openMed);
  await mkdir(dirname(paths.python), { recursive: true });
  await mkdir(paths.model, { recursive: true });
  await writeFile(paths.python, "");
  await writeFile(join(paths.model, "model.safetensors"), "");
  await writeFile(
    join(directory, "local-resources.json"),
    JSON.stringify({
      directory,
      entries: {
        deidentification: {
          version: openMed.version,
          enabled: true,
          occupiedBytes: 0,
          verification: { at: new Date().toISOString(), ready: true, message: "Synthetic test" },
        },
      },
    }),
  );
  const resources = await ManagedResources.create({
    configDirectory: directory,
    defaultDirectory: directory,
    uv: "",
    project: "",
    ocrSidecar: "",
    piiSidecar: "",
    vcRuntime: "",
    nemotronSidecar: "",
    systemTar: "",
    ocrSample: "",
    speechSample: "",
  });
  const cloud = new MockLanguageModelV4();
  const config = {
    deidentifier: { kind: "openmed_pii" },
    score_router: { kind: "d1_2b" },
    rx_selector: { kind: "d1_2b" },
    scribe: {
      kind: "cloud_zdr",
      providerId: "synthetic",
      baseUrl: "https://zdr.example.invalid/v1",
      model: "test",
      apiKeyRef: "test",
      zdrAllowlistId: "test",
      requireDeidentification: true,
    },
  } satisfies ClinicianAiSettings;
  const answer = { protocol: { type: "noul", noul: 0.9 } } as const;
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"), {
    localAi: { managedResources: resources, localAiDirectory: join(directory, "external") },
    models: {
      allowlist: [
        { id: "test", providerId: "synthetic", baseUrl: config.scribe.baseUrl, models: ["test"] },
      ],
      models: { scribe: cloud },
      d1DecisionModel: { decide: () => Effect.succeed(answer) },
    },
  });
  const actor: NativeActor = {
    id: "synthetic-clinician",
    name: "Médica Sintética",
    role: "clinician",
  };
  try {
    await runtime.runPromise(
      Effect.gen(function* () {
        const vault = yield* VaultLifecycleService;
        const settings = yield* AiSettingsService;
        const registry = yield* ModelRegistry;
        yield* vault.create("SYNTHETIC_MANAGED_AI_RECOVERY");
        yield* settings.put(actor, config);
        yield* Effect.promise(() =>
          resources.manager.command(
            { kind: "enable", id: "deidentification", enabled: false },
            async () => "Unused",
            async () => {},
          ),
        );
        const authority = {
          actor,
          vaultId: yield* vault.withVault((v) => Effect.succeed(vaultAccessId(v))),
        };
        const saveError = yield* Effect.flip(settings.put(actor, config));
        expect(saveError).toBeInstanceOf(ZdrPolicyViolationError);
        for (const role of ["score_router", "rx_selector"] as const) {
          const result = yield* settings.withSettings(
            config,
            Effect.gen(function* () {
              const model = yield* registry.getDecisionModel(role);
              return yield* model!.decide("Consulta fictícia.", {
                protocol: { type: "noul", instructions: "O protocolo se aplica?" },
              });
            }),
            undefined,
            authority,
          );
          expect(result).toEqual(answer);
        }
        const scribe = yield* settings.withSettings(
          config,
          registry.get("scribe"),
          undefined,
          authority,
        );
        yield* Effect.promise(async () => {
          await expect(
            Promise.resolve(
              scribe.doGenerate({ prompt: [{ role: "system", content: "Consulta fictícia." }] }),
            ),
          ).rejects.toThrow("Ative OpenMed PII em Recursos locais para usar a desidentificação.");
        });
        expect(cloud.doGenerateCalls).toHaveLength(0);
      }),
    );
  } finally {
    await runtime.dispose();
    await resources.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("managed text models use independent loopback endpoints and preserve personal providers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-managed-text-"));
  const release = catalog.assistant.stable;
  const paths = installPaths(directory, "assistant", release);
  await mkdir(paths.runtime, { recursive: true });
  await mkdir(paths.model, { recursive: true });
  await writeFile(
    join(directory, "local-resources.json"),
    JSON.stringify({
      directory,
      entries: {
        assistant: {
          version: release.version,
          enabled: true,
          occupiedBytes: 0,
          verification: { at: new Date().toISOString(), ready: true, message: "Synthetic test" },
        },
      },
    }),
  );
  const host = {
    configDirectory: directory,
    defaultDirectory: directory,
    uv: "",
    project: "",
    ocrSidecar: "",
    piiSidecar: "",
    vcRuntime: "",
    nemotronSidecar: "",
    systemTar: "",
    ocrSample: "",
    speechSample: "",
  };
  const resources = await ManagedResources.create(host);
  const peer = await ManagedResources.create(host);
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"), {
    localAi: { managedResources: resources, localAiDirectory: join(directory, "external") },
  });
  const actor: NativeActor = { id: "test-id", name: "Profissional Sintético", role: "clinician" };
  const toggle = (enabled: boolean) =>
    resources.manager.command(
      { kind: "enable", id: "assistant", enabled },
      async () => "Unused",
      async () => {},
    );
  try {
    const model = resources.overlay({}).scribe;
    expect(model?.kind).toBe("local");
    expect(model?.baseUrl).not.toBe(peer.overlay({}).scribe?.baseUrl);
    expect(new URL(model!.baseUrl).hostname).toBe("127.0.0.1");
    await runtime.runPromise(
      Effect.gen(function* () {
        yield* (yield* VaultLifecycleService).create("SYNTHETIC_MANAGED_TEXT_RECOVERY");
        const settings = yield* AiSettingsService;
        yield* Effect.promise(() => toggle(false));
        const local = {
          kind: "local",
          baseUrl: "http://127.0.0.1:12345/v1",
          model: "personal",
        } as const;
        yield* settings.put(actor, { scribe: { ...local, apiKey: "test-credential" } });
        yield* Effect.promise(() => toggle(true));
        const managed = yield* settings.get(actor);
        expect(managed.managedRoles).toContain("scribe");
        expect(managed.scribe).toMatchObject({
          kind: "local",
          model: model!.model,
          hasApiKey: false,
        });
        const saved = yield* settings.put(actor, { stt: local });
        expect(saved.scribe).toEqual(managed.scribe);
        expect(saved.managedRoles).toEqual(managed.managedRoles);
        yield* Effect.promise(() => toggle(false));
        const restored = yield* settings.get(actor);
        expect(restored.scribe).toEqual({ ...local, hasApiKey: true });
        expect(restored.stt).toEqual({ ...local, hasApiKey: false });
        expect(JSON.stringify(restored)).not.toContain("test-credential");
      }),
    );
  } finally {
    await runtime.dispose();
    await resources.stop();
    await peer.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("an active encounter sends new measurements to Cloud ZDR without patient identifiers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-encounter-ai-"));
  const provider = {
    kind: "cloud_zdr",
    providerId: "synthetic",
    baseUrl: "https://zdr.example.invalid/v1",
    model: "test",
    apiKeyRef: "test",
    zdrAllowlistId: "test",
    requireDeidentification: true,
  } satisfies CloudZdrProvider;
  const local = {
    kind: "local",
    baseUrl: "http://localhost:11434/v1",
    model: "test-local",
  } satisfies LocalProvider;
  const usage = {
    inputTokens: { total: 5, noCache: 5, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 2, text: 2, reasoning: undefined },
  };
  let registeredPatientId = "";
  const deidentifier = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            entities: [
              { text: "Li", category: "name" },
              { text: registeredPatientId, category: "record_id" },
            ],
          }),
        },
      ],

      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    }),
  });
  const model = new MockLanguageModelV4({
    doGenerate: [
      { fields: [] },
      { ids: ["outpatient:cardiologia-e-vascular"] },
      { ids: ["fibrilacao-atrial-nao-valvar"] },
    ].map((output) => ({
      content: [{ type: "text", text: JSON.stringify(output) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    })),
  });
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"), {
    models: {
      allowlist: [
        {
          id: provider.zdrAllowlistId,
          providerId: provider.providerId,
          baseUrl: provider.baseUrl,
          models: [provider.model],
        },
      ],

      models: { deidentifier, score_extractor: model, rx_selector: model },
    },
  });
  const actor: NativeActor = {
    id: "synthetic-clinician",
    name: "Médica Sintética",
    role: "clinician",
  };
  try {
    setSystemTime(new Date(2030, 4, 19, 10, 0));
    const { encounterId, patientId, vitalId, proposal } = await runtime.runPromise(
      Effect.gen(function* () {
        const vault = yield* VaultLifecycleService;
        const patients = yield* NativePatientService;
        const clinical = yield* NativeClinicalService;
        const settings = yield* AiSettingsService;
        const ai = yield* EncounterAiService;
        yield* vault.create("SYNTHETIC_ENCOUNTER_AI_RECOVERY");
        expect(Schema.is(SttProvider)(provider)).toBe(false);
        for (const [input, message] of [
          [{ deidentifier: provider }, "A desidentificação exige um provedor local."],
          [
            { scribe: provider },
            "Cloud ZDR exige um modelo local de desidentificação configurado.",
          ],
        ] as const) {
          const error = yield* Effect.flip(settings.put(actor, input));
          expect(error).toBeInstanceOf(ZdrPolicyViolationError);
          expect(error).toMatchObject({ message });
        }
        expect(yield* settings.get(actor)).toEqual({});
        expect(model.doGenerateCalls).toHaveLength(0);
        const patient = yield* patients.register(actor, {
          requestId: crypto.randomUUID(),
          demographics: {
            fullName: "Li",
            dateOfBirth: "1950-01-01",
            sexGender: "male",
            documentId: "93541134780",
          },
        });
        registeredPatientId = patient.id;
        const encounter = yield* clinical.perform(actor, (repo) => {
          const opened = repo.encounters.start({ patientId: patient.id, aiPreference: "informed" });
          return repo.encounters.update(opened.id, {
            expectedUpdatedAt: opened.updatedAt,
            clinicalReview: {
              pregnancy: "absent",
              unstableCreatinine: "absent",
              kidneyReplacementTherapy: "absent",
            },
            reasonForEncounter: `Li apresenta tosse. Referência interna: ${patient.id}.`,
          });
        });
        setSystemTime(new Date(2030, 4, 19, 10, 8));
        const vital = yield* clinical.perform(actor, (repo) =>
          repo.structured.createVitals({
            patientId: patient.id,
            consultationId: encounter.id,
            takenAt: new Date(2030, 4, 19, 10, 4).toISOString(),
            bloodPressure: encounter.id,
            heartRateBpm: 72,
            weightKg: 54,
            heightCm: 166,
            notes: "Texto livre dos sinais vitais não destinado ao provedor.",
          }),
        );
        yield* clinical.perform(actor, (repo) =>
          repo.structured.createVitals({
            patientId: patient.id,
            consultationId: encounter.id,
            takenAt: new Date(2030, 4, 19, 10, 10).toISOString(),
            heartRateBpm: 103,
          }),
        );
        const labId = crypto.randomUUID();
        yield* clinical.perform(actor, (repo) =>
          repo.context.save(
            "labResult",
            labId,
            {
              id: labId,
              patientId: patient.id,
              consultationId: encounter.id,
              measuredAt: new Date(2030, 4, 19, 10, 5).toISOString(),
              analyte: "creatinine",
              value: 1.1,
              unit: "mg/dL",
            },
            null,
            { reason: "Laboratório sintético" },
          ),
        );
        yield* settings.put(actor, {
          deidentifier: local,
          score_extractor: provider,
          rx_selector: provider,
        });
        yield* ai.proposeScores(actor, encounter.id, "curb-65");
        const [proposalLocal] = yield* ai.proposeRx(actor, encounter.id);
        return {
          encounterId: encounter.id,
          patientId: patient.id,
          vitalId: vital.id,
          proposal: proposalLocal,
        };
      }),
    );
    expect(model.doGenerateCalls).toHaveLength(3);
    expect(deidentifier.doGenerateCalls).toHaveLength(3);
    expect(proposal).toMatchObject({
      blocked: false,
      medications: [{ dcb: "apixabana", dose: { value: 2.5, unit: "mg" } }],
    });
    for (const { prompt } of model.doGenerateCalls) {
      const wire = prompt
        .flatMap((message) =>
          message.role === "user"
            ? message.content.flatMap((part) =>
                part.type === "text"
                  ? part.text.split("\n").filter((line) => !line.startsWith("Catálogo:"))
                  : [],
              )
            : [],
        )
        .join("\n");
      expect(wire).toContain("[PII_NAME_1] apresenta tosse");
      expect(wire).toContain("Referência interna: [PII_MRN_1]");
      expect(wire).toContain("Idade: 80 anos");
      expect(wire).toContain("Sexo: masculino");
      expect(wire).toContain("Gestante: não");
      expect(wire).toContain("Creatinina instável: não");
      expect(wire).toContain("Terapia renal substitutiva: não");
      expect(wire).toContain("FC: 72 bpm");
      expect(wire).toContain("Peso: 54 kg");
      expect(wire).toContain("Creatinina: 1.1 mg/dL");
      for (const privateValue of [
        patientId,
        encounterId,
        vitalId,
        "1950-01-01",
        "93541134780",
        "patientId",
        "consultationId",
        "takenAt",
        "Texto livre",
      ])
        expect(wire).not.toContain(privateValue);
    }
  } finally {
    setSystemTime();
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 15_000);
