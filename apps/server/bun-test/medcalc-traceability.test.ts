import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import {
  AcceptedScoreFactSchema,
  prepareAcceptedScoreFact,
  prepareClinicalRecord,
  type AcceptedScoreFact,
} from "@pluma/clinical-facts/record";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { resolveScoreTraceView } from "@pluma/contracts/medcalc/score-trace";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { CalculatorId, ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { jsonValueSchema } from "@pluma/contracts/shared";
import {
  buildCanonicalScoreEvaluation,
  calculateEffect,
  getLeanCalculatorSpec,
} from "@pluma/medcalc-core";
import {
  nativeGraphPolicy,
  validateNativeGraph,
  validateNativeVaultOnOpen,
} from "@pluma/projections/integrity";
import { listPatientAcceptedScores } from "@pluma/projections/longitudinal";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { createVault, openVault } from "@pluma/vault-store";
import { restoreNativeCopy } from "../src/native-maintenance";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const tempDirs: string[] = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};

function mockExtractor(...values: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: values.map((value) => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    })),
  });
}

function parseStoreZip(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  let eocdOffset = -1;
  for (let i = zip.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdCursor = view.getUint32(eocdOffset + 16, true);
  for (let i = 0; i < totalEntries; i++) {
    const size = view.getUint32(cdCursor + 20, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localOffset = view.getUint32(cdCursor + 42, true);
    const name = decoder.decode(zip.subarray(cdCursor + 46, cdCursor + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    entries.set(name, zip.subarray(dataStart, dataStart + size));
    cdCursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

const scoreProposalsFrom = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard));
const acceptedScoreFrom = Schema.decodeUnknownSync(AcceptedScoreFactSchema);
const sessionUserSchema = Schema.Struct({ user: NativeActorSchema });

test("PAM 93 mmHg keeps identical trace across proposal, approval, export bundle, restore, and non-inherited library review", async () => {
  const api = await createNativeHttpFixture({
    models: {
      models: {
        score_extractor: mockExtractor({
          fields: [
            {
              field: "systolicBpMmHg",
              state: "Confirmed",
              value: 120,
              sourceIndex: 0,
              excerpt: "PAS 120 mmHg",
            },
            {
              field: "diastolicBpMmHg",
              state: "Confirmed",
              value: 80,
              sourceIndex: 0,
              excerpt: "PAD 80 mmHg",
            },
          ],
        }),
      },
    },
  });
  fixtures.push(api);

  const { user: actor } = await api.read(sessionUserSchema, 200, "/api/session");
  const patient = await api.patient("93541134780");
  const consultation = await api.startConsultation({
    patientId: patient.id,
    title: "Consulta PAM sintética",
    aiPreference: "informed",
  });
  await api.expectStatus(200, `/api/consultations/${consultation.id}`, "PATCH", {
    expectedUpdatedAt: consultation.updatedAt,
    reasonForEncounter: "PA aferida: PAS 120 mmHg e PAD 80 mmHg.",
    reason: "Registro de PA sintética",
  });

  // 1. Propose PAM and verify canonical trace before acceptance.
  const proposedRes = await api.send(`/api/encounters/${consultation.id}/scores/propose`, "POST", {
    calculatorId: "pressao-arterial-media-pam",
  });
  expect(proposedRes.status).toBe(200);
  const [card] = scoreProposalsFrom(await proposedRes.json());
  if (card?.kind !== "computable") throw new Error("Expected computable PAM proposal");
  expect(card.scoreDisplay).toBe("93 mmHg");
  expect(card.numericScore).toBe(93);
  expect(card.trace).toMatchObject({
    schemaVersion: 1,
    calculatorId: "pressao-arterial-media-pam",
    variantId: "pressao-arterial-media-pam",
    variantLabel: "Pressão arterial média",
    clinicalVersion: card.calculatorVersion,
    engineRuntime: "lean-native",
    result: {
      primaryValue: 93,
      unit: { kind: "explicit", unit: "mmHg" },
      display: "93 mmHg",
    },
  });

  // 2. Approve BEFORE any clinical library review exists -> review snapshot must stay "pending".
  const approveRes = await api.send(`/api/encounters/${consultation.id}/scores/approve`, "POST", {
    proposalId: card.proposalId,
  });
  expect(approveRes.status).toBe(201);
  const accepted = acceptedScoreFrom(await approveRes.json());
  expect(accepted.scoreDisplay).toBe("93 mmHg");
  expect(accepted.trace?.clinicalReview).toMatchObject({
    kind: "recorded",
    status: "pending",
    humanReviewConfirmed: false,
    itemVersion: accepted.calculatorVersion,
  });

  // 3. Later approve PAM in the clinical library -> already-accepted score must NOT inherit current approval.
  const reviewRes = await api.send("/api/library/clinical-reviews", "POST", {
    itemKind: "medcalc",
    itemId: "pressao-arterial-media-pam",
    itemVersion: accepted.calculatorVersion,
    status: "approved",
    humanReviewConfirmed: true,
    sourceCheckedAt: "2026-12-01",
    notes: "Revisão clínica posterior ao aceite do escore.",
  });
  expect(reviewRes.status).toBe(201);

  // 4. Insert a historical legacy score without trace directly into the vault.
  const historicalId = crypto.randomUUID();
  const historicalScore: AcceptedScoreFact = {
    factType: "accepted_score",
    scoreId: historicalId,
    encounterId: EncounterId.make(consultation.id),
    patientId: PatientId.make(patient.id),
    calculatorId: CalculatorId.make("pressao-arterial-media-pam"),
    calculatorName: "Pressão arterial média",
    calculatorVersion: accepted.calculatorVersion,
    inputs: {},
    scoreDisplay: "93 mmHg",
    numericScore: 93,
    category: "Registro legado",
    severity: "none",
    interpretation: "Registro anterior sem traço estruturado.",
    engineStamp: {
      engine: "medcalc-lean",
      engineVersion: "1.0.0",
      computedAt: "2025-01-01T10:00:00.000Z",
    },
    references: [],
    acceptedByClinicianId: ClinicianId.make(actor.id),
    acceptedAt: "2025-01-01T10:00:00.000Z",
  };
  await api.inVault((vault) =>
    Effect.sync(() => {
      vault.append(
        prepareAcceptedScoreFact(actor, historicalScore, crypto.randomUUID()),
        nativeVaultReducer,
      );
    }),
  );

  // 5. Export ZIP bundle (JSON + HTML) and verify BOTH traced and historical-unrecorded scores.
  const bundleRes = await api.send(`/api/exports/patients/${patient.id}/bundle`, "POST", {
    confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
    recipient: "internal_full",
    purpose: "Conferência de rastreabilidade",
  });
  expect(bundleRes.status).toBe(200);
  const zipEntries = parseStoreZip(new Uint8Array(await bundleRes.arrayBuffer()));
  const jsonBytes = zipEntries.get("prontuario.json");
  const htmlBytes = zipEntries.get("prontuario.html");
  if (!jsonBytes || !htmlBytes) throw new Error("Export bundle missing JSON or HTML");
  const exported = Schema.decodeUnknownSync(chartExportSchema)(
    JSON.parse(new TextDecoder().decode(jsonBytes)),
  );
  const exportedTraced = exported.acceptedScores.find((item) => item.scoreId === accepted.scoreId);
  const exportedHistorical = exported.acceptedScores.find((item) => item.scoreId === historicalId);
  expect(exportedTraced).toEqual(accepted);
  expect(exportedTraced?.trace?.clinicalReview).toMatchObject({
    kind: "recorded",
    status: "pending",
    humanReviewConfirmed: false,
  });
  expect(exportedHistorical?.trace).toBeUndefined();
  expect(resolveScoreTraceView(exportedHistorical!)).toEqual({ kind: "historical_unrecorded" });

  const html = new TextDecoder().decode(htmlBytes);
  expect(html).toContain("93 mmHg");
  expect(html).toContain("Pendente de revisão clínica à época");
  expect(html).toContain("Registro histórico sem traço estruturado de rastreabilidade");
  expect(html).not.toContain("Aprovado à época");

  // 6. Export encrypted vault snapshot and reopen under nativeGraphPolicy v9 -> exact trace & historical readability survive.
  const snapRes = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
  });
  expect(snapRes.status).toBe(202);
  const { jobId } = Schema.decodeUnknownSync(Schema.Struct({ jobId: Schema.String }))(
    await snapRes.json(),
  );
  const job = await api.runtime.runPromise(
    Effect.flatMap(NativeJobsService, (jobs) => jobs.await(actor, jobId)),
  );
  expect(job.status).toBe("succeeded");
  if (job.result?.type !== "snapshot") throw new Error("Expected snapshot artifact");
  const snapFile = await api.send(`/api/vault/snapshots/${job.result.artifactId}/file`);
  expect(snapFile.status).toBe(200);
  const copyDir = mkdtempSync(join(tmpdir(), "pluma-trace-restore-"));
  tempDirs.push(copyDir);
  const snapPath = join(copyDir, "backup.plumavault");
  const restoredPath = join(copyDir, "restored.plumavault");
  writeFileSync(snapPath, new Uint8Array(await snapFile.arrayBuffer()));
  await restoreNativeCopy(snapPath, restoredPath, { passphrase: nativeSyntheticPassphrase });
  const reopened = await openVault(restoredPath, nativeSyntheticPassphrase);
  try {
    validateNativeVaultOnOpen(reopened, true);
    const restoredScores = listPatientAcceptedScores(reopened, patient.id);
    expect(restoredScores.find((item) => item.scoreId === accepted.scoreId)).toEqual(accepted);
    expect(restoredScores.find((item) => item.scoreId === historicalId)?.trace).toBeUndefined();
  } finally {
    reopened.close();
  }
}, 25_000);

test("replay and vault policy upgrade reject tampered scores while accepting valid SOFA defaults and legacy unrecorded scores", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-trace-replay-"));
  tempDirs.push(dir);
  const actor = { id: "clinician-trace", role: "clinician", name: "Médica Sintética" } as const;
  const now = "2026-12-01T12:00:00.000Z";
  const vaultPath = join(dir, "clinic.plumavault");
  const vault = await createVault(vaultPath, "synthetic-trace-password");

  try {
    const patientId = vault.append(
      preparePatientRegistration(actor, {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Rastreabilidade Sintética",
          dateOfBirth: "1970-03-10",
          documentId: "52998224725",
          sexGender: "female",
        },
      }),
      nativeVaultReducer,
    ).scopeId;
    const encounterId = crypto.randomUUID();
    vault.append(
      prepareClinicalRecord(actor, {
        kind: "consultation",
        entityId: encounterId,
        entity: {
          id: encounterId,
          patientId,
          appointmentId: null,
          status: "in_progress",
          title: "Consulta sintética",
          consultationDate: "2026-12-01",
          reasonForEncounter: "Sepse e hemodinâmica",
          assessment: "",
          plan: "",
          richTextContentJson: { type: "doc" },
          renderedHtml: "",
          createdByUserId: actor.id,
          startedAt: now,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        requestId: crypto.randomUUID(),
        previous: null,
        reason: "Abertura sintética",
        intent: null,
      }),
      nativeVaultReducer,
    );

    const obs = { sourceKind: "vital_sign" as const, sourceId: crypto.randomUUID() };
    const labObs = { sourceKind: "lab_result" as const, sourceId: crypto.randomUUID() };

    // Valid SOFA with default omitted mode persists and replays cleanly.
    const sofaSpec = (await getLeanCalculatorSpec("sofa"))!;
    const sofaInput = {
      respiratory: { pao2: 350, fio2: 0.4, respiratorySupport: false },
      coagulation: { platelets: 180 },
      hepatic: { bilirubin: 0.8 },
      cardiovascular: {
        map: 75,
        vasoactiveStatus: "none",
        dopamine: { inUse: false },
        dobutamine: { inUse: false },
        epinephrine: { inUse: false },
        norepinephrine: { inUse: false },
      },
      neurologic: { glasgow: 15 },
      renal: { creatinine: 0.9 },
    };
    const sofaFields = {
      respiratory: { state: "Confirmed" as const, value: sofaInput.respiratory, evidence: labObs },
      coagulation: { state: "Confirmed" as const, value: sofaInput.coagulation, evidence: labObs },
      hepatic: { state: "Confirmed" as const, value: sofaInput.hepatic, evidence: labObs },
      cardiovascular: {
        state: "Confirmed" as const,
        value: sofaInput.cardiovascular,
        evidence: obs,
      },
      neurologic: { state: "Confirmed" as const, value: sofaInput.neurologic, evidence: obs },
      renal: { state: "Confirmed" as const, value: sofaInput.renal, evidence: labObs },
    };
    const sofaEval = await Effect.runPromise(calculateEffect("sofa", sofaInput));
    const sofaCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("sofa"),
      spec: sofaSpec,
      fields: sofaFields,
      values: sofaInput,
      evaluated: sofaEval,
      computedAt: now,
    });
    const sofaFact = Schema.decodeUnknownSync(AcceptedScoreFactSchema)({
      factType: "accepted_score",
      scoreId: crypto.randomUUID(),
      encounterId,
      patientId,
      calculatorId: "sofa",
      calculatorName: sofaCanonical.calculatorName,
      calculatorVersion: sofaCanonical.calculatorVersion,
      inputs: sofaFields,
      scoreDisplay: sofaCanonical.scoreDisplay,
      numericScore: sofaCanonical.numericScore,
      category: sofaCanonical.category,
      severity: sofaCanonical.severity,
      interpretation: sofaCanonical.interpretation,
      engineStamp: sofaCanonical.engineStamp,
      engineResult: sofaCanonical.engineResult,
      trace: sofaCanonical.trace,
      references: sofaCanonical.references,
      acceptedByClinicianId: actor.id,
      acceptedAt: now,
    });
    vault.append(
      prepareAcceptedScoreFact(actor, sofaFact, crypto.randomUUID()),
      nativeVaultReducer,
    );
    validateNativeVaultOnOpen(vault);

    // Tampered PAM (93 mmHg -> 93 mg/dL) fails writer AND replay.
    const pamSpec = (await getLeanCalculatorSpec("pressao-arterial-media-pam"))!;
    const pamInput = { systolicBpMmHg: 120, diastolicBpMmHg: 80 };
    const pamFields = {
      systolicBpMmHg: { state: "Confirmed" as const, value: 120, evidence: obs },
      diastolicBpMmHg: { state: "Confirmed" as const, value: 80, evidence: obs },
    };
    const pamCanonical = buildCanonicalScoreEvaluation({
      calculatorId: CalculatorId.make("pressao-arterial-media-pam"),
      spec: pamSpec,
      fields: pamFields,
      values: pamInput,
      evaluated: await Effect.runPromise(calculateEffect("pressao-arterial-media-pam", pamInput)),
      computedAt: now,
    });
    const validPamFact = Schema.decodeUnknownSync(AcceptedScoreFactSchema)({
      factType: "accepted_score",
      scoreId: crypto.randomUUID(),
      encounterId,
      patientId,
      calculatorId: "pressao-arterial-media-pam",
      calculatorName: pamCanonical.calculatorName,
      calculatorVersion: pamCanonical.calculatorVersion,
      inputs: pamFields,
      scoreDisplay: pamCanonical.scoreDisplay,
      numericScore: pamCanonical.numericScore,
      category: pamCanonical.category,
      severity: pamCanonical.severity,
      interpretation: pamCanonical.interpretation,
      engineStamp: pamCanonical.engineStamp,
      engineResult: pamCanonical.engineResult,
      trace: pamCanonical.trace,
      references: pamCanonical.references,
      acceptedByClinicianId: actor.id,
      acceptedAt: now,
    });
    const tamperedPamUnit = {
      ...validPamFact,
      scoreId: crypto.randomUUID(),
      scoreDisplay: "93 mg/dL",
      trace: {
        ...pamCanonical.trace,
        result: {
          ...pamCanonical.trace.result,
          display: "93 mg/dL",
          unit: { kind: "explicit" as const, unit: "mg/dL" },
        },
      },
    };
    expect(() => prepareAcceptedScoreFact(actor, tamperedPamUnit, crypto.randomUUID())).toThrow();

    // Simulate a legacy vault written under an older writer before v9 policy existed,
    // certify it under old policy "pluma/native-graph/v8", and prove v9 invalidates the old cache and rejects it on open!
    const rawTamperedEntityId = tamperedPamUnit.scoreId;
    vault.append(
      {
        scopeId: patientId,
        streamId: null,
        expectedHead: null,
        type: "AcceptedScoreFact.v1",
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        actorId: actor.id,
        payload: Schema.decodeUnknownSync(jsonValueSchema)({
          kind: "acceptedScore",
          entityId: rawTamperedEntityId,
          entity: tamperedPamUnit,
          actor,
          supersedes: null,
          reason: "Fato legado adulterado sintético",
          tombstone: false,
        }),
      },
      {
        version: 1,
        reduce: () => ({ lookups: [], value: null }),
      },
    );
    // Old v8 policy cache certifies without noticing the tampered score.
    expect(nativeGraphPolicy).not.toBe("pluma/native-graph/v8");
    vault.validateOnOpen("pluma/native-graph/v8", () => {});
    // Upgrading to current nativeGraphPolicy (v9) MUST NOT trust the v8 cache and MUST reject on replay!
    expect(() => validateNativeVaultOnOpen(vault)).toThrow();
    expect(() => validateNativeGraph(vault)).toThrow();
  } finally {
    vault.close();
  }
}, 20_000);

test("multi-variant instrument inherits instrument-level limited review and partial score completion approves with canonical trace", async () => {
  const api = await createNativeHttpFixture({
    models: {
      models: {
        score_extractor: mockExtractor({ fields: [] }),
      },
    },
  });
  fixtures.push(api);

  const patient = await api.patient("52998224725");
  const consultation = await api.startConsultation({
    patientId: patient.id,
    title: "Consulta queimadura e parcial sintética",
    aiPreference: "informed",
  });

  // Record instrument-level "limited" review (variantId omitted, matching Web/Android UI).
  const parklandSpec = (await getLeanCalculatorSpec("parkland-queimadura"))!;
  const reviewRes = await api.send("/api/library/clinical-reviews", "POST", {
    itemKind: "medcalc",
    itemId: "parkland-queimadura",
    itemVersion: parklandSpec.clinicalVersion,
    status: "limited",
    humanReviewConfirmed: true,
    divergenceReason: "Protocolo institucional exige revisão de volume inicial.",
    sourceCheckedAt: "2026-12-01",
    notes: "Uso restrito a protocolo institucional de queimaduras.",
  });
  expect(reviewRes.status).toBe(201);

  // Propose parkland with missing fields (partial card), complete fields, and approve via HTTP.
  const partialRes = await api.send(`/api/encounters/${consultation.id}/scores/propose`, "POST", {
    calculatorId: "parkland-queimadura",
  });
  expect(partialRes.status).toBe(200);
  const [partialCard] = scoreProposalsFrom(await partialRes.json());
  if (!partialCard || partialCard.kind !== "partial") {
    throw new Error("Expected partial parkland proposal");
  }

  const obs = { sourceKind: "clinician_input" as const, sourceId: partialCard.proposalId };
  const approvePartialRes = await api.send(
    `/api/encounters/${consultation.id}/scores/approve`,
    "POST",
    {
      proposalId: partialCard.proposalId,
      fields: {
        protocol: { state: "Confirmed", value: "aba-2024-2", evidence: obs },
        ageYears: { state: "Confirmed", value: 35, evidence: obs },
        hasRenalOrHeartFailure: { state: "ExplicitlyDenied", evidence: obs },
        weightKg: { state: "Confirmed", value: 70, evidence: obs },
        tbsaPercent: { state: "Confirmed", value: 30, evidence: obs },
        hoursSinceBurn: { state: "Confirmed", value: 1, evidence: obs },
        fluidAlreadyGivenMl: { state: "Confirmed", value: 0, evidence: obs },
      },
    },
  );
  expect(approvePartialRes.status).toBe(201);
  const acceptedParkland = acceptedScoreFrom(await approvePartialRes.json());
  expect(acceptedParkland.trace?.variantId).toBe("aba-2024-2");
  expect(acceptedParkland.trace?.clinicalReview).toMatchObject({
    kind: "recorded",
    status: "limited",
    humanReviewConfirmed: true,
    itemVersion: parklandSpec.clinicalVersion,
  });
}, 20_000);
