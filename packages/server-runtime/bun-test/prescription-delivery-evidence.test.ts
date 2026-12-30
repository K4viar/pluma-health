import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createVault, type Vault } from "@pluma/vault-store";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { clinicDate } from "@pluma/clinical-domain/clinic-calendar";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { ClinicalContext } from "../src/native-clinical/context";
import { NativeClinicalRepository } from "../src/services/native-clinical";
import { createInitialLocalAdmin, signInWithPassword } from "../src/auth/local-auth";
import {
  requireCurrentPrescriptionSafety,
  resolvePrescriptionSafety,
} from "../src/native-clinical/prescription-safety";
import { prescriptionAmendmentPatientFromContext } from "../src/native-clinical/prescription-context";

test("delivery evidence survives encounter closure but refuses new facts or a newly effective renal observation", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-delivery-evidence-"));
  const date = new Date().toISOString().slice(0, 10);
  const base = Date.parse(date + "T12:00:00Z");
  let clock = base;
  const now = spyOn(Date, "now").mockImplementation(() => clock);
  let vault: Vault | undefined;
  try {
    vault = await createVault(join(dir, "clinic.plumavault"), "SYNTHETIC_DELIVERY_EVIDENCE");
    const handle = vault;
    const password = "SYNTHETIC_DELIVERY_EVIDENCE_PASSWORD";
    const admin = await createInitialLocalAdmin(handle, {
      name: "Profissional sintético",
      email: "delivery-evidence@example.invalid",
      password,
    });
    const signed = await signInWithPassword(handle, { userId: admin.id, password });
    const actor: NativeActor = {
      id: signed.user.id,
      name: signed.user.name,
      role: signed.user.role,
    };
    const context = () => new ClinicalContext(handle, actor);
    const perform = <A>(work: (repo: NativeClinicalRepository) => A) =>
      handle.transaction(() =>
        work(new NativeClinicalRepository(context(), undefined, signed.sessionId)),
      );
    const patientId = handle.append(
      preparePatientRegistration(actor, {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "SYNTHETIC_DELIVERY_PATIENT",
          documentId: "93541134780",
          dateOfBirth: "1990-02-01",
          sexGender: "not_disclosed",
        },
      }),
      nativeVaultReducer,
    ).scopeId;
    const started = perform((repo) => repo.encounters.start({ patientId }));
    const encounter = perform((repo) =>
      repo.encounters.update(started.id, {
        expectedUpdatedAt: started.updatedAt,
        reasonForEncounter: "Motivo sintético",
        assessment: "Avaliação sintética",
        plan: "Conduta sintética",
        clinicalReviewDate: clinicDate(new Date(clock).toISOString()),
        clinicalReview: {
          pregnancy: "unknown",
          lactation: "present",
          unstableCreatinine: "absent",
          kidneyReplacementTherapy: "absent",
        },
      }),
    );
    // Seed at a clock where both measurements are valid, then evaluate an earlier review instant.
    clock = base + 120000;
    for (const [value, at] of [
      [80, base - 60000],
      [10, base + 120000],
    ] as const) {
      perform((repo) =>
        repo.structured.createLab(patientId, {
          consultationId: encounter.id,
          analyte: "creatinine_clearance",
          value,
          unit: "mL/min",
          measuredAt: new Date(at).toISOString(),
        }),
      );
    }
    clock = base + 1000;
    const medications = [
      {
        medicationName: "Losartana",
        route: "VO",
        dosage: "dose sintética",
        frequency: "frequência sintética",
        duration: "duração sintética",
        quantity: "1",
        instructions: "",
      },
    ];
    const review = perform((repo) =>
      repo.documentReviews.prepare({
        target: { operation: "create" },
        editorScope: {
          kind: "active",
          patientId,
          consultationId: encounter.id,
          expectedEncounterUpdatedAt: encounter.updatedAt,
          expectedDraftRevision: null,
        },
        mode: "clinical_record",
        content: {
          kind: "prescription",
          purpose: { kind: "prescription" },
          medications,
          notes: "",
          outsideEncounterReason: null,
        },
      }),
    );
    expect(review.status).toBe("reviewable");
    if (review.status !== "reviewable") throw Error("Synthetic review blocked");
    const warnings = [
      ...new Set(
        review.issues
          .filter(({ severity }) => severity === "warning")
          .map(({ message }) => message),
      ),
    ];
    expect(warnings.length).toBeGreaterThan(0);
    const issued = perform((repo) =>
      repo.documentReviews.confirm({
        kind: "prescription",
        requestId: crypto.randomUUID(),
        reviewId: review.reviewId,
        approved: true,
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: warnings,
          reason: "Revisão de alertas em teste sintético.",
        },
      }),
    );
    if (issued.kind !== "prescription") throw Error("Synthetic prescription not issued");
    const before = requireCurrentPrescriptionSafety(context(), issued.entity);
    const protocolBefore = prescriptionAmendmentPatientFromContext(context(), encounter.id);
    expect(protocolBefore.creatinineClearanceMlMin).toBe(80);
    expect(
      before.alerts.some(({ evidence }) =>
        evidence?.checkedSources?.some((source) =>
          source.startsWith("consultation/" + encounter.id + "@"),
        ),
      ),
    ).toBe(true);
    const count = () => {
      let n = 0;
      handle.visitFacts(() => {
        n++;
      });
      return n;
    };
    const beforeCloseCount = count();
    clock = base + 2000;
    perform((repo) =>
      repo.encounters.complete(encounter.id, { expectedUpdatedAt: encounter.updatedAt }),
    );
    expect(count()).toBeGreaterThan(beforeCloseCount);
    const afterClose = requireCurrentPrescriptionSafety(context(), issued.entity);
    expect(afterClose.evidenceRevision).not.toBe(before.evidenceRevision);
    expect(afterClose.deliveryEvidenceRevision).toBe(before.deliveryEvidenceRevision);
    expect(prescriptionAmendmentPatientFromContext(context(), encounter.id)).toEqual(
      protocolBefore,
    );

    const beforeTransition = count();
    clock = base + 121000;
    const afterTransition = resolvePrescriptionSafety(
      context(),
      patientId,
      medications,
      encounter.id,
    );
    expect(afterTransition.alerts).toEqual(afterClose.alerts);
    expect(afterTransition.clinicalEvidence).toEqual(afterClose.clinicalEvidence);
    expect(afterTransition.evidenceRevision).not.toBe(afterClose.evidenceRevision);
    expect(afterTransition.deliveryEvidenceRevision).not.toBe(afterClose.deliveryEvidenceRevision);
    expect(
      prescriptionAmendmentPatientFromContext(context(), encounter.id).creatinineClearanceMlMin,
    ).toBe(10);
    expect(() => requireCurrentPrescriptionSafety(context(), issued.entity)).toThrow(
      "O contexto clínico da receita mudou",
    );
    expect(count()).toBe(beforeTransition);

    // Clock rollback alone recovers the original as-of context; a newly committed allergy cannot.
    clock = base + 3000;
    expect(
      requireCurrentPrescriptionSafety(context(), issued.entity).deliveryEvidenceRevision,
    ).toBe(before.deliveryEvidenceRevision);
    perform((repo) =>
      repo.structured.createSafety({ patientId, category: "allergy", label: "Losartana" }),
    );
    expect(() => requireCurrentPrescriptionSafety(context(), issued.entity)).toThrow(
      "O contexto clínico da receita mudou",
    );
    expect(perform((repo) => repo.documents.prescription(issued.entity.id))).toEqual({
      ...issued.entity,
      sourceHead: issued.sourceHead,
    });
  } finally {
    vault?.close();
    now.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30000);
