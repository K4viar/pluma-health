import { expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import {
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
import { resolvePrescriptionSafety } from "../src/native-clinical/prescription-safety";

const actor: NativeActor = {
  id: "synthetic-medication-review-clinician",
  name: "Médica Sintética",
  role: "clinician",
};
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
        value: 29.9,
        reason: "Correção sintética de exame",
        requestId: crypto.randomUUID(),
      }),
    );
    expect(evaluate().alerts).toContainEqual(alert("metformin_egfr", "blocking"));
    const correctedBack = vault.transaction(() =>
      repo(vault).structured.correctLab(patientId, oldLab.id, {
        expectedRevision: corrected.revision,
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
    const wrongUnit = vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        consultationId,
        analyte: "egfr",
        value: 99,
        unit: "mL/min",
        measuredAt: new Date(Date.now() - 500).toISOString(),
      }),
    );
    expect(evaluate().clinicalEvidence.renal.status).toBe("inconclusive");
    expect(evaluate().alerts).toContainEqual(alert("renal_data_missing", "blocking"));
    vault.transaction(() =>
      repo(vault).structured.createLab(patientId, {
        analyte: "egfr",
        value: 99,
        unit: "mL/min/1.73m2",
        measuredAt: "2099-01-01T12:00:00Z",
      }),
    );
    expect(evaluate().clinicalEvidence.renal.observation?.sourceId).toBe(wrongUnit.id);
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
    const context = repo(source).context;
    const ancestorLab = context.require("labResult", lab.id);
    const ancestorAllergy = context.require("patientSafety", allergy.id);
    expect(ancestorLab.entity.value).toBe(90);
    expect(ancestorAllergy.entity.label).toBe("Alérgeno sintético");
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
