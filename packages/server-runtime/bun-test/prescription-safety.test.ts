import { createInitialLocalAdmin, signInWithPassword } from "../src/auth/local-auth";
import { examTrackingItems } from "../src/native-clinical/exam-order-tracking";
import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import {
  StreamResolutionType,
  applyDelta,
  createVault,
  exportDelta,
  inspectDelta,
  openVault,
  type Vault,
} from "@pluma/vault-store";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import type { PrescriptionMedication } from "@pluma/contracts/prescription";
import { prescriptionSafetyAssessmentSchema } from "@pluma/contracts/rx/prescription-safety";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ClinicalContext } from "../src/native-clinical/context";
import { NativeClinicalRepository } from "../src/services/native-clinical";
import { getPatientLongitudinalContext } from "@pluma/projections/longitudinal";
import {
  encounterClinicalChart,
  prescriptionAmendmentPatientFromContext,
  rxPatient,
} from "../src/native-clinical/prescription-context";
import { currentLabTimeline } from "../src/native-clinical/lab-readers";
import { resolvePrescriptionSafety } from "../src/native-clinical/prescription-safety";

const actor: NativeActor = {
  id: "synthetic-medication-review-clinician",
  name: "Médica Sintética",
  role: "clinician",
};
const orderHeads = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const passphrase = "SYNTHETIC_CATALOG_SAFETY_RECOVERY";
const medication = (medicationName: string): PrescriptionMedication => ({
  medicationName,
  route: "VO",
  dosage: "dose sintética",
  frequency: "frequência sintética",
  duration: "duração sintética",
  quantity: "quantidade sintética",
  instructions: "",
});
function register(vault: Vault, documentId = "93541134780", dateOfBirth = "1990-02-01") {
  return vault.append(
    preparePatientRegistration(actor, {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "SYNTHETIC_CATALOG_PATIENT",
        documentId,
        dateOfBirth,
        sexGender: "not_disclosed",
      },
    }),
    nativeVaultReducer,
  ).scopeId;
}
const repo = (vault: Vault) => new NativeClinicalRepository(new ClinicalContext(vault, actor));
const alert = (code: string, severity: "warning" | "blocking") =>
  expect.objectContaining({ code, severity });
function countFacts(vault: Vault) {
  let count = 0;
  vault.visitFacts(() => {
    count++;
  });
  return count;
}

test("real encrypted clinical revisions bind medication safety review, renal ABA and rollback/reopen", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-rx-catalog-safety-"));
  const file = join(directory, "synthetic.plumavault");
  let vault = await createVault(file, passphrase);
  try {
    const patientId = register(vault);
    const consultationId = vault.transaction(() => repo(vault).encounters.start({ patientId }).id);
    const evaluate = () =>
      Schema.decodeUnknownSync(prescriptionSafetyAssessmentSchema, { onExcessProperty: "error" })(
        resolvePrescriptionSafety(
          repo(vault).context,
          patientId,
          [medication("Metformina")],
          consultationId,
        ),
      );
    const initial = evaluate();
    expect(initial.clinicalEvidence.renal.status).toBe("missing");
    expect(initial.alerts).toContainEqual(alert("renal_measurement_review", "warning"));
    const count = countFacts(vault);
    expect(evaluate().evidenceRevision).toBe(initial.evidenceRevision);
    expect(countFacts(vault)).toBe(count);

    vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        consultationId,
        analyte: "creatinine",
        value: 1,
        unit: "mg/dL",
        measuredAt: "2019-01-01T12:00:00Z",
      }),
    );
    const historicalEstimate = resolvePrescriptionSafety(
      repo(vault).context,
      patientId,
      [medication("Metformina")],
      consultationId,
      true,
    );
    expect(historicalEstimate.alerts).toContainEqual(alert("renal_measurement_review", "warning"));
    expect(historicalEstimate.alerts).not.toContainEqual(alert("renal_data_missing", "blocking"));

    const oldLab = vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        consultationId,
        analyte: "egfr",
        value: 90,
        unit: "mL/min/1,73 m²",
        measuredAt: "2020-01-01T12:00:00Z",
      }),
    );
    const documented = evaluate();
    expect(documented.clinicalEvidence.renal).toMatchObject({
      status: "documented",
      value: 90,
      followUp: "overdue",
      observation: { sourceId: oldLab.id, sourceRevision: oldLab.revision },
    });
    expect(documented.alerts).toContainEqual(alert("renal_follow_up_overdue", "warning"));
    expect(documented.evidenceRevision).not.toBe(initial.evidenceRevision);
    const corrected = vault.transaction(() =>
      repo(vault).structured.correctLab(patientId, oldLab.id, {
        expectedRevision: oldLab.revision,
        expectedSourceHead: oldLab.sourceHead,
        value: 29.9,
        reason: "Correção sintética de exame",
        requestId: crypto.randomUUID(),
      }),
    );
    expect(evaluate().alerts).toContainEqual(alert("metformin_egfr", "blocking"));
    const correctedBack = vault.transaction(() =>
      repo(vault).structured.correctLab(patientId, oldLab.id, {
        expectedRevision: corrected.revision,
        expectedSourceHead: corrected.sourceHead,
        value: oldLab.value,
        reason: "Restabelece valor sintético",
        requestId: crypto.randomUUID(),
      }),
    );
    const aba = evaluate();
    expect(aba.clinicalEvidence.renal.value).toBe(documented.clinicalEvidence.renal.value);
    expect(aba.clinicalEvidence.renal.observation?.sourceRevision).toBe(correctedBack.revision);
    expect(aba.alerts.map(({ code, severity, message }) => ({ code, severity, message }))).toEqual(
      documented.alerts.map(({ code, severity, message }) => ({ code, severity, message })),
    );
    expect(
      aba.alerts.find(({ code }) => code === "renal_follow_up_overdue")?.evidence?.checkedSources,
    ).toContain("labResult/" + oldLab.id + "@" + correctedBack.revision);
    expect(aba.evidenceRevision).not.toBe(documented.evidenceRevision);

    const measurement = new Date(Date.now() - 2000).toISOString();
    const createCreatinine = () =>
      repo(vault).structured.createLab(patientId, {
        consultationId,
        analyte: "creatinine",
        value: 1.4,
        unit: "mg/dL",
        measuredAt: measurement,
      });
    expect(() =>
      vault.transaction(() => {
        createCreatinine();
        expect(evaluate().alerts).toContainEqual(alert("renal_data_missing", "blocking"));
        throw new Error("ROLLBACK_SYNTHETIC_REVIEW");
      }),
    ).toThrow("ROLLBACK_SYNTHETIC_REVIEW");
    expect(evaluate().evidenceRevision).toBe(aba.evidenceRevision);
    vault.transaction(createCreatinine);
    const superseded = evaluate();
    expect(superseded.clinicalEvidence.renal.status).toBe("superseded");
    expect(superseded.alerts).toContainEqual(alert("renal_data_missing", "blocking"));

    vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        consultationId,
        analyte: "egfr",
        value: 30,
        unit: "mL/min/1.73m2",
        measuredAt: measurement,
      }),
    );
    const boundary = evaluate();
    expect(boundary.clinicalEvidence.renal).toMatchObject({ status: "documented", value: 30 });
    expect(boundary.alerts).not.toContainEqual(alert("metformin_egfr", "blocking"));
    // The new write boundary must reject invalid data; persisted legacy observations still exist.
    const wrong = {
      consultationId,
      analyte: "egfr",
      value: 99,
      unit: "mL/min",
      measuredAt: new Date(Date.now() - 500).toISOString(),
    };
    const future = {
      ...wrong,
      consultationId: null,
      unit: "mL/min/1.73m2",
      measuredAt: "2099-01-01T12:00:00Z",
    };
    const storeLegacy = (input: typeof future | typeof wrong) => {
      const id = crypto.randomUUID();
      return vault.transaction(() =>
        repo(vault).context.save("labResult", id, { ...input, id, patientId }, input, {
          reason: "Importação de histórico sintético",
        }),
      );
    };
    expect(() => repo(vault).structured.createLab(patientId, wrong)).toThrow("unidade");
    const wrongUnit = storeLegacy(wrong);
    expect(evaluate().clinicalEvidence.renal.status).toBe("inconclusive");
    expect(evaluate().alerts).toContainEqual(alert("renal_data_missing", "blocking"));
    expect(() => repo(vault).structured.createLab(patientId, future)).toThrow("futura");
    storeLegacy(future);
    expect(evaluate().clinicalEvidence.renal.observation?.sourceId).toBe(wrongUnit.id);
    const legacyRequest = crypto.randomUUID();
    const legacyInput = {
      expectedRevision: 1,
      value: 3.5,
      reason: "Retificação histórica sintética",
    };
    const legacyLab = repo(vault).structured.createLab(patientId, {
      analyte: "Marcador sintético",
      unit: null,
      value: 2.5,
    });
    const intent = { patientId, labId: legacyLab.id, ...legacyInput };
    const prior = repo(vault).context.require("labResult", legacyLab.id);
    vault.transaction(() =>
      repo(vault).context.save("labResult", legacyLab.id, { ...prior.entity, value: 3.5 }, intent, {
        reason: legacyInput.reason,
        requestId: legacyRequest,
      }),
    );
    const legacyHead = repo(vault).context.require("labResult", legacyLab.id).revision.head;
    vault.transaction(() =>
      repo(vault).structured.correctLab(patientId, legacyLab.id, {
        expectedRevision: 2,
        expectedSourceHead: legacyHead,
        value: 4,
        reason: "Conferência posterior sintética",
      }),
    );
    const replay = repo(vault).structured.correctLab(patientId, legacyLab.id, {
      requestId: legacyRequest,
      ...legacyInput,
    });
    expect(replay).toMatchObject({
      id: legacyLab.id,
      value: 3.5,
      revision: 2,
      sourceHead: legacyHead,
    });
    const beforeClose = evaluate();
    vault.close();
    vault = await openVault(file, passphrase);
    expect(evaluate()).toEqual(beforeClose);
  } finally {
    vault.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

test("bounded date-only collection, current weight revisions, pregnancy conflict and patient scope survive real projection reads", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-rx-catalog-context-"));
  const vault = await createVault(join(directory, "synthetic.plumavault"), passphrase);
  try {
    const patientId = register(vault);
    const other = register(vault, "52998224725");
    const day = clinicDate(new Date().toISOString());
    const encounter = vault.transaction(() => repo(vault).encounters.start({ patientId }));
    const evaluate = (name = "Cozaar 50 mg") =>
      resolvePrescriptionSafety(repo(vault).context, patientId, [medication(name)], encounter.id);
    const original = evaluate();
    expect(original.clinicalEvidence.pregnancy).toBe("unknown");
    expect(original.alerts).toContainEqual(alert("losartan_pregnancy_unknown", "warning"));
    expect(() =>
      resolvePrescriptionSafety(
        repo(vault).context,
        other,
        [medication("Cozaar 50 mg")],
        encounter.id,
      ),
    ).toThrow();
    const reviewed = vault.transaction(() =>
      repo(vault).encounters.update(encounter.id, {
        expectedUpdatedAt: encounter.updatedAt,
        clinicalReviewDate: day,
        clinicalReview: { pregnancy: "absent", lactation: "absent" },
      }),
    );
    expect(reviewed.consultationDate).toBe(day);
    expect(evaluate().clinicalEvidence.pregnancy).toBe("absent");
    const active = vault.transaction(() =>
      repo(vault).structured.createSafety({
        patientId,
        category: "problem",
        label: "Gestação confirmada",
      }),
    );
    expect(evaluate().clinicalEvidence.pregnancy).toBe("conflicting");
    expect(evaluate().alerts).toContainEqual(alert("losartan_pregnancy", "blocking"));
    vault.transaction(() =>
      repo(vault).structured.updateSafety(active.id, {
        requestId: crypto.randomUUID(),
        expectedUpdatedAt: active.updatedAt,
        status: "resolved",
        statusChangeReason: "Revisão sintética do quadro",
      }),
    );
    expect(evaluate().clinicalEvidence.pregnancy).toBe("absent");

    const lab = vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        consultationId: encounter.id,
        analyte: "egfr",
        value: 83,
        unit: "mL/min/1.73m2",
      }),
    );
    const dateOnly = vault.transaction(() =>
      repo(vault).structured.correctLab(patientId, lab.id, {
        requestId: crypto.randomUUID(),
        expectedRevision: lab.revision,
        expectedSourceHead: lab.sourceHead,
        measuredAt: day,
        reason: "Data civil confirmada sinteticamente",
      }),
    );
    const renal = evaluate("Metformina");
    expect(renal.clinicalEvidence.renal.status).toBe("documented");
    expect(renal.clinicalEvidence.renal.observation).toMatchObject({
      sourceId: lab.id,
      sourceRevision: dateOnly.revision,
      observedAt: day,
    });

    const firstWeight = vault.transaction(() =>
      repo(vault).structured.createVitals({
        patientId,
        consultationId: encounter.id,
        weightKg: 4.5,
      }),
    );
    const weighted = evaluate("Novalgina gotas 500mg/mL");
    expect(weighted.clinicalEvidence.weight).toMatchObject({
      status: "same_day",
      valueKg: 4.5,
      observation: { sourceId: firstWeight.id, sourceRevision: firstWeight.revision },
    });
    expect(weighted.alerts).toContainEqual(
      alert("presentation_age_weight_contraindicated", "blocking"),
    );
    const fixed = vault.transaction(() =>
      repo(vault).structured.correctVitals(patientId, firstWeight.id, {
        requestId: crypto.randomUUID(),
        expectedRevision: firstWeight.revision,
        weightKg: 5,
        reason: "Correção sintética da pesagem",
      }),
    );
    const corrected = evaluate("Novalgina gotas 500mg/mL");
    expect(corrected.clinicalEvidence.weight.observation?.sourceRevision).toBe(fixed.revision);
    expect(corrected.evidenceRevision).not.toBe(weighted.evidenceRevision);
    expect(corrected.alerts).not.toContainEqual(
      alert("presentation_age_weight_contraindicated", "blocking"),
    );
  } finally {
    vault.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

test("unresolved signed peer conflicts fail closed instead of silently reviewing the common clinical ancestor", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-rx-conflicted-clinical-sources-"));
  const handles: Vault[] = [];
  try {
    const base = join(directory, "base.plumavault");
    const initial = await createVault(base, passphrase);
    initial.close();
    const sourcePath = join(directory, "source.plumavault");
    const peerPath = join(directory, "peer.plumavault");
    copyFileSync(base, sourcePath);
    copyFileSync(base, peerPath);
    const source = await openVault(sourcePath, passphrase);
    handles.push(source);
    const peer = await openVault(peerPath, passphrase);
    handles.push(peer);
    peer.enrollNewDevice();
    const renalPatient = register(source);
    const allergyPatient = register(source, "52998224725");
    const lab = source.transaction(() =>
      repo(source).structured.createLab(renalPatient, {
        analyte: "egfr",
        value: 90,
        unit: "mL/min/1.73m2",
      }),
    );
    const allergy = source.transaction(() =>
      repo(source).structured.createSafety({
        patientId: allergyPatient,
        category: "allergy",
        label: "Alérgeno sintético",
      }),
    );
    const apply = (vault: Vault, path: string) =>
      applyDelta(
        vault,
        path,
        { projection: nativeVaultReducer },
        {
          ...inspectDelta(vault, path, { projection: nativeVaultReducer }),
          confirmation: "APLICAR",
          safetyDirectory: directory,
        },
      );
    await apply(peer, exportDelta(source, { directory }).path);
    for (const [vault, egfr, label] of [
      [source, 80, "paracetamol"],
      [peer, 20, "amoxicilina"],
    ] as const) {
      vault.transaction(() => {
        repo(vault).structured.correctLab(renalPatient, lab.id, {
          requestId: crypto.randomUUID(),
          expectedRevision: lab.revision,
          expectedSourceHead: lab.sourceHead,
          value: egfr,
          reason: "Correção em dispositivo sintético",
        });
        repo(vault).structured.updateSafety(allergy.id, {
          requestId: crypto.randomUUID(),
          expectedUpdatedAt: allergy.updatedAt,
          label,
        });
      });
    }
    await apply(source, exportDelta(peer, { directory }).path);
    const records = repo(source),
      context = records.context;
    const visit = source.transaction(() =>
      records.encounters.start({ patientId: renalPatient, aiPreference: "informed" }),
    );
    const history = getPatientLongitudinalContext(source, renalPatient);
    const conflictHeads = source
      .readStreamConflict(context.require("labResult", lab.id).streamId)!
      .alternatives.map((x) => x.contentHash)
      .toSorted(orderHeads);
    expect(history.labs.find((row) => row.id === lab.id)).toMatchObject({
      value: 90,
      pendingConflict: { analytes: ["egfr"], alternativeHeads: conflictHeads },
    });
    expect(() => rxPatient(encounterClinicalChart(context, visit.id))).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => records.workspaceOps.caseSummary(renalPatient)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(records.workspaceOps.caseSummary(allergyPatient).latestLabs).toEqual([]);
    const exported = source.transaction(() =>
      records.chart(renalPatient, "Revisão de enfermagem sintética"),
    );
    expect(
      exported.clinicalRevisions
        .filter(
          (r) =>
            r.entityType === "labResult" &&
            r.entityId === lab.id &&
            r.conflictStatus === "pending-review",
        )
        .map((r) => r.sourceHead ?? "")
        .toSorted(orderHeads),
    ).toEqual(conflictHeads);
    const ancestorLab = context.require("labResult", lab.id);
    const ancestorAllergy = context.require("patientSafety", allergy.id);
    expect(ancestorLab.entity.value).toBe(90);
    expect(ancestorAllergy.entity.label).toBe("Alérgeno sintético");
    expect(() =>
      source.transaction(() =>
        repo(source).structured.correctLab(renalPatient, lab.id, {
          requestId: crypto.randomUUID(),
          expectedRevision: ancestorLab.revision.version,
          expectedSourceHead: ancestorLab.revision.head,
          value: 88,
          reason: "Tentativa em ancestral com conflito sintético",
        }),
      ),
    ).toThrow(expect.objectContaining({ status: 409 }));

    expect(source.readStreamConflict(ancestorLab.streamId)?.alternatives).toHaveLength(2);
    expect(source.readStreamConflict(ancestorAllergy.streamId)?.alternatives).toHaveLength(2);
    for (const [patientId, name] of [
      [renalPatient, "Metformina"],
      [allergyPatient, "paracetamol"],
    ] as const)
      expect(() => resolvePrescriptionSafety(context, patientId, [medication(name)])).toThrow(
        expect.objectContaining({
          status: 409,
          message: expect.stringContaining("Há versões clínicas divergentes aguardando revisão"),
        }),
      );
  } finally {
    for (const vault of handles) vault.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

test("only the revision-origin device initializes legacy tracking; peer clinical changes and later tracking survive synchronization", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-legacy-order-convergence-"));
  const handles: Vault[] = [];
  try {
    const base = join(directory, "base.plumavault");
    const initial = await createVault(base, passphrase);
    const patient = register(initial),
      id = crypto.randomUUID(),
      at = new Date().toISOString();
    repo(initial).context.save(
      "examRequest",
      id,
      {
        id,
        patientId: patient,
        consultationId: null,
        createdAt: at,
        updatedAt: at,
        createdByUserId: actor.id,
        outsideEncounterReason: "Laudo sintético legado",
        requestedExams: ["Ureia"],
        clinicalIndication: "Controle",
        notes: "",
        signatureDigital: "Histórico sintético",
      },
      null,
      { reason: "Histórico fictício" },
    );
    const password = "SYNTHETIC_ORIGIN_DEVICE_TEST_PASSWORD";
    const user = await createInitialLocalAdmin(initial, {
      name: "Médica sintética",
      email: "lab@example.invalid",
      password,
    });
    initial.close();
    const a = join(directory, "a.plumavault"),
      b = join(directory, "b.plumavault");
    copyFileSync(base, a);
    copyFileSync(base, b);
    const va = await openVault(a, passphrase),
      vb = await openVault(b, passphrase);
    handles.push(va, vb);
    vb.enrollNewDevice();
    const auth = new Map<Vault, NativeClinicalRepository>();
    for (const v of [va, vb]) {
      const session = await signInWithPassword(v, { userId: user.id, password });
      auth.set(
        v,
        new NativeClinicalRepository(
          new ClinicalContext(v, {
            id: session.user.id,
            name: session.user.name,
            role: session.user.role,
          }),
          undefined,
          session.sessionId,
        ),
      );
    }
    const work = (v: Vault) => auth.get(v)!;
    const activate = (v: Vault, orderId: string) => {
      const ctx = work(v).context,
        order = ctx.require("examRequest", orderId);
      v.transaction(() =>
        work(v).examTracking.enable(patient, orderId, {
          requestId: crypto.randomUUID(),
          expectedSourceHead: order.revision.head,
        }),
      );
    };
    const sync = async (from: Vault, to: Vault) => {
      const delta = exportDelta(from, { directory }).path;
      await applyDelta(
        to,
        delta,
        { projection: nativeVaultReducer },
        {
          ...inspectDelta(to, delta, { projection: nativeVaultReducer }),
          confirmation: "APLICAR",
          safetyDirectory: directory,
        },
      );
    };
    const eligibility = (v: Vault, orderId: string) =>
      work(v).examTracking.list(patient).activation?.[
        work(v).context.require("examRequest", orderId).revision.head
      ];
    expect(eligibility(va, id)).toBe("ready");
    expect(eligibility(vb, id)).toBe("original_device");
    const before = countFacts(vb);
    expect(() => activate(vb, id)).toThrow(expect.objectContaining({ status: 409 }));
    expect(countFacts(vb)).toBe(before);
    expect(examTrackingItems(work(vb).context, patient)).toHaveLength(0);
    activate(va, id);
    const [item] = examTrackingItems(work(va).context, patient);
    if (!item) throw new Error("Missing item");
    const peerLab = vb.transaction(() =>
      work(vb).structured.createLab(patient, {
        analyte: "Ureia",
        value: 4,
        unit: "mmol/L",
        measuredAt: "2024-01-01",
      }),
    );
    await sync(vb, va);
    expect(work(va).context.require("labResult", peerLab.id).entity.value).toBe(4);
    await sync(va, vb);
    expect(examTrackingItems(work(vb).context, patient)).toEqual([item]);
    expect(eligibility(vb, id)).toBeUndefined();
    vb.transaction(() =>
      work(vb).examTracking.command(patient, item.id, {
        kind: "assign",
        expectedSourceHead: item.sourceHead,
        requestId: crypto.randomUUID(),
        assigneeUserId: null,
        dueAt: "2027-01-01T10:00:00Z",
      }),
    );
    await sync(vb, va);
    expect(examTrackingItems(work(va).context, patient)).toMatchObject([
      { id: item.id, dueAt: "2027-01-01T10:00:00Z" },
    ]);
    // A later version authored on the peer belongs to that revision's author device, not the original order's.
    const peerCtx = work(vb).context,
      prior = peerCtx.require("examRequest", id);
    vb.transaction(() =>
      peerCtx.save(
        "examRequest",
        id,
        {
          ...prior.entity,
          requestedExams: ["Ureia", "Outro exame"],
          updatedAt: peerCtx.now(prior.entity.updatedAt),
        },
        null,
        { reason: "Emenda de pedido legado sintético" },
      ),
    );
    expect(eligibility(vb, id)).toBe("ready");
    await sync(vb, va);
    expect(eligibility(va, id)).toBe("original_device");
    activate(vb, id);
    await sync(vb, va);
    expect(examTrackingItems(work(va).context, patient)).toHaveLength(3);
    for (const v of [va, vb]) {
      const r = work(v);
      const prep = v.transaction(() =>
        r.documentReviews.prepare({
          target: { operation: "create" },
          editorScope: { kind: "outside", patientId: patient, consultationId: null },
          mode: "clinical_record",
          content: {
            kind: "examRequest",
            requestedExams: ["Novo exame sintético"],
            clinicalIndication: "Controle",
            notes: "",
            outsideEncounterReason: "Controle",
            purpose: {
              kind: "exam_request",
              diagnosisDisclosure: { kind: "absent" },
              minimumNecessaryConfirmed: true,
            },
          },
        }),
      );
      if (prep.status !== "reviewable") throw new Error("Pedido não disponível para revisão");
      const warnings = [
        ...new Set(prep.issues.filter((x) => x.severity === "warning").map((x) => x.message)),
      ];
      const issued = v.transaction(() =>
        r.documentReviews.confirm({
          kind: "examRequest",
          reviewId: prep.reviewId,
          requestId: crypto.randomUUID(),
          approved: true,
          ...(warnings.length
            ? {
                warningOverride: {
                  acknowledged: true,
                  reviewedWarnings: warnings,
                  reason: "Conferência sintética",
                },
              }
            : {}),
        }),
      );
      expect(
        r.examTracking.list(patient).items.filter((x) => x.orderId === issued.entity.id),
      ).toHaveLength(1);
    }
  } finally {
    for (const v of handles) v.close();
    rmSync(directory, { force: true, recursive: true });
  }
}, 30000);

test("independent cross-analyte conflict: the common potassium ancestor cannot establish which creatinine is latest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-latest-cross-analyte-"));
  const open: Vault[] = [];
  try {
    const original = join(dir, "a.plumavault"),
      other = join(dir, "b.plumavault");
    const setup = await createVault(original, passphrase);
    const patient = register(setup);
    const visit = repo(setup).encounters.start({ patientId: patient });
    const known = repo(setup).structured.createLab(patient, {
      analyte: "Creatinina",
      value: 1.5,
      unit: "mg/dL",
      measuredAt: "2025-01-12",
    });
    const moving = repo(setup).structured.createLab(patient, {
      analyte: "Potássio",
      value: 4.1,
      unit: "mEq/L",
      measuredAt: "2025-01-02",
    });
    setup.close();
    copyFileSync(original, other);
    const source = await openVault(original, passphrase),
      peer = await openVault(other, passphrase);
    open.push(source, peer);
    peer.enrollNewDevice();
    const patch = {
      expectedRevision: moving.revision,
      expectedSourceHead: moving.sourceHead,
      reason: "Conferência sintética do laudo",
    };
    const newCreatinine = source.transaction(() =>
      repo(source).structured.correctLab(patient, moving.id, {
        ...patch,
        analyte: "Creatinina",
        value: 5.2,
        unit: "mg/dL",
        measuredAt: "2025-01-20",
      }),
    );
    const potassium = peer.transaction(() =>
      repo(peer).structured.correctLab(patient, moving.id, { ...patch, value: 4.4 }),
    );
    const d = exportDelta(peer, { directory: dir }).path;
    await applyDelta(
      source,
      d,
      { projection: nativeVaultReducer },
      {
        ...inspectDelta(source, d, { projection: nativeVaultReducer }),
        confirmation: "APLICAR",
        safetyDirectory: dir,
      },
    );
    const chart = getPatientLongitudinalContext(source, patient);
    expect(repo(source).context.require("labResult", moving.id).entity.analyte).toBe("potassium");
    expect(chart.labs.some((x) => x.id === known.id)).toBe(true);
    expect(chart.latestCreatinine).toBeNull();
    expect(chart.labs.find((lab) => lab.id === moving.id)?.pendingConflict).toEqual({
      analytes: ["creatinine", "potassium"],
      alternativeHeads: [newCreatinine.sourceHead, potassium.sourceHead].toSorted(orderHeads),
    });
    expect(() => currentLabTimeline(repo(source).structured.labTimeline(patient))).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    const ctx = repo(source).context;
    for (const read of [
      () => prescriptionAmendmentPatientFromContext(ctx, visit.id),
      () => encounterClinicalChart(ctx, visit.id),
      () => repo(source).workspaceOps.caseSummary(patient),
      () => resolvePrescriptionSafety(ctx, patient, [medication("Metformina")]),
    ])
      expect(read).toThrow(expect.objectContaining({ status: 409 }));
    const active = repo(source).context.require("labResult", moving.id);
    source.append(
      {
        scopeId: patient,
        streamId: active.streamId,
        expectedHead: newCreatinine.sourceHead,
        mergeParents: [potassium.sourceHead],
        type: StreamResolutionType,
        schemaVersion: 1,
        requestId: crypto.randomUUID(),
        actorId: actor.id,
        payload: { actor, reason: "Clínico confirmou a versão com creatinina no laudo sintético" },
      },
      nativeVaultReducer,
    );
    const reviewed = getPatientLongitudinalContext(source, patient);
    expect(reviewed.latestCreatinine).toMatchObject({
      id: moving.id,
      analyte: "creatinine",
      value: 5.2,
      unit: "mg/dL",
    });
    expect(prescriptionAmendmentPatientFromContext(ctx, visit.id).serumCreatinineMgDl).toBe(5.2);
    expect(repo(source).workspaceOps.caseSummary(patient).latestLabs).toContainEqual({
      analyte: "creatinine",
      value: 5.2,
      unit: "mg/dL",
    });
    expect(reviewed.labs.every((lab) => !lab.pendingConflict)).toBe(true);
    expect(currentLabTimeline(repo(source).structured.labTimeline(patient))).toHaveLength(2);
  } finally {
    for (const v of open) v.close();
    rmSync(dir, { force: true, recursive: true });
  }
}, 30000);

test("protocol dosing context matches safety rules on negated LRA, future onsetDate, and ambiguous same-timestamp weight", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-rx-context-parity-"));
  const vault = await createVault(join(dir, "synthetic.plumavault"), passphrase);
  try {
    const patient = register(vault, "52998224725", "2018-06-01");
    const visit = vault.transaction(() => repo(vault).encounters.start({ patientId: patient }));
    const pastDate = "2025-05-10";
    vault.transaction(() => {
      repo(vault).encounters.update(visit.id, {
        expectedUpdatedAt: visit.updatedAt,
        consultationDate: pastDate,
      });
      repo(vault).structured.createSafety({
        patientId: patient,
        category: "problem",
        label: "Sem LRA",
        onsetDate: "2025-05-01",
      });
      repo(vault).structured.createSafety({
        patientId: patient,
        category: "problem",
        label: "Gestação confirmada",
        onsetDate: "2025-06-01",
      });
      const sameTime = "2025-05-10T12:00:00.000Z";
      repo(vault).structured.createVitals({
        patientId: patient,
        consultationId: visit.id,
        takenAt: sameTime,
        weightKg: 18,
      });
      repo(vault).structured.createVitals({
        patientId: patient,
        consultationId: visit.id,
        takenAt: sameTime,
        weightKg: 24,
      });
    });
    const ctx = repo(vault).context;
    const protocolPatient = rxPatient(encounterClinicalChart(ctx, visit.id));
    expect(protocolPatient.unstableCreatinine).toBeUndefined();
    expect(protocolPatient.pregnant).toBeUndefined();
    expect(protocolPatient.weightKg).toBeUndefined();
    expect(
      repo(vault).documents.pediatricWeight({ patientId: patient, consultationId: visit.id }),
    ).toEqual({
      weightKg: null,
      measuredAt: null,
    });

    // Registration evidence omits conflicting reviews, rejects same-timestamp weight/height
    // conflicts, sorts mixed timezone offsets chronologically, and reflects newer standalone vitals.
    const { patientRegistrationEvidence } =
      await import("../src/native-clinical/prescription-context");
    const conflictPatient = register(vault, "11144477735", "1990-04-10");
    const conflictVisit = vault.transaction(() =>
      repo(vault).encounters.start({ patientId: conflictPatient }),
    );
    vault.transaction(() => {
      repo(vault).encounters.update(conflictVisit.id, {
        expectedUpdatedAt: conflictVisit.updatedAt,
        consultationDate: "2025-05-10",
        clinicalReviewDate: "2025-05-10",
        clinicalReview: { pregnancy: "absent" },
      });
      repo(vault).structured.createSafety({
        patientId: conflictPatient,
        category: "problem",
        label: "Gestação confirmada",
        onsetDate: "2025-05-01",
      });
      // Two conflicting heights at the exact same instant
      repo(vault).structured.createVitals({
        patientId: conflictPatient,
        consultationId: conflictVisit.id,
        takenAt: "2025-05-10T12:00:00Z",
        weightKg: 80,
        heightCm: 160,
      });
      repo(vault).structured.createVitals({
        patientId: conflictPatient,
        consultationId: conflictVisit.id,
        takenAt: "2025-05-10T12:00:00.000Z",
        heightCm: 180,
      });
      // Newer standalone weight using -03:00 offset (10:00-03:00 == 13:00Z > 12:00Z)
      repo(vault).structured.createVitals({
        patientId: conflictPatient,
        takenAt: "2025-05-10T10:00:00-03:00",
        weightKg: 62,
      });
    });
    const conflictChart = encounterClinicalChart(ctx, conflictVisit.id);
    const reg = patientRegistrationEvidence(conflictChart);
    expect(reg.demographicsText).not.toContain("Gestante");
    expect(reg.priorAnthropometrics).toEqual([
      expect.objectContaining({
        takenAt: "2025-05-10T10:00:00-03:00",
        text: "Peso: 62 kg",
      }),
    ]);
    expect(reg.priorAnthropometrics.map((entry) => entry.text).join("\n")).not.toContain("Altura");
  } finally {
    vault.close();
    rmSync(dir, { force: true, recursive: true });
  }
}, 30000);
