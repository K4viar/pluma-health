import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { patientOverviewSummarySchema } from "@pluma/contracts/ai/assistant";
import {
  initialProfessionalDocumentProfileForm,
  readProfessionalDocumentProfileForm,
} from "@pluma/contracts/clinical/document-identity";
import type {
  ConfirmDocumentReview,
  DocumentReviewResult,
  PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { returnReviewSchema } from "@pluma/contracts/clinical/return-review";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import { hasVitalRevision } from "@pluma/contracts/clinical-summary";
import {
  startVitalCorrection,
  vitalCorrectionCommand,
} from "@pluma/client-runtime/vital-correction";
import { Schema } from "effect";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
import { createAndroidFixture } from "./hub-fixture";

test("Android issues revised manual prescriptions and reopens exam review after a linked result changes", async () => {
  let forged = false;
  const fixture = await createAndroidFixture({
    models: {
      models: {
        scribe: new MockLanguageModelV4({
          doGenerate: async () => ({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  items: [
                    {
                      sourceNumbers: [1],
                      ...(forged && { text: "Diagnóstico confirmado, retornar amanhã" }),
                    },
                  ],
                }),
              },
            ],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 2, text: 2, reasoning: undefined },
            },
            warnings: [],
          }),
        }),
      },
    },
  });
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const { user } = await hub.session.getSession();
    if (!user) throw new Error("Missing synthetic clinician");
    const form = initialProfessionalDocumentProfileForm(user.professionalDocumentProfile);
    expect(readProfessionalDocumentProfileForm(form)).toBeNull();
    expect(() => readProfessionalDocumentProfileForm({ ...form, enabled: true })).toThrow();
    const profile = readProfessionalDocumentProfileForm({
      ...form,
      enabled: true,
      crmNumber: "123456",
      crmUf: "SP",
      rqeStatus: "none_declared",
      phone: "SYNTHETIC PHONE",
      address: "SYNTHETIC PROFESSIONAL ADDRESS",
    });
    await hub.session.updateMyProfile({ professionalDocumentProfile: profile });

    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const { consultation: saved } = await hub.consultations.updateConsultation(consultation.id, {
      ...scenario.consultation,
      expectedUpdatedAt: consultation.updatedAt,
    });
    const capture = await api.send("/api/encounters/" + saved.id + "/capture-session", "POST", {});
    expect(capture.status).toBe(409);
    expect(await capture.text()).toContain("modo sem IA");
    await hub.records.createPatientSafetyEntry({ ...scenario.allergy, patientId: patient.id });
    const editorScope = {
      kind: "active",
      patientId: patient.id,
      consultationId: saved.id,
      expectedEncounterUpdatedAt: saved.updatedAt,
      expectedDraftRevision: null,
    } as const;
    const request = {
      target: { operation: "create" },
      editorScope,
      mode: "clinical_record",
      content: {
        kind: "prescription",
        purpose: { kind: "prescription" },
        outsideEncounterReason: null,
        medications: [...scenario.medications],
        notes: "",
      },
    } satisfies PrepareDocumentReview;
    expect(await hub.documents.prepareDocumentReview(request)).toMatchObject({
      status: "blocked",
      reviewId: null,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "allergy", severity: "blocking" }),
      ]),
    });
    const approval = (review: DocumentReviewResult): ConfirmDocumentReview => {
      if (review.status !== "reviewable") throw new Error("Expected reviewable document");
      const reviewedWarnings = [
        ...new Set(
          review.issues
            .filter((issue) => issue.severity === "warning")
            .map((issue) => issue.message),
        ),
      ];
      return {
        kind: review.snapshot.kind,
        reviewId: review.reviewId,
        requestId: hub.newRequestId(),
        approved: true,
        ...(reviewedWarnings.length > 0 && {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings,
            reason: "Conferência sintética do registro manual.",
          },
        }),
      };
    };
    const medications = [scenario.medications[0], scenario.replacement, scenario.medications[2]];
    const decision = approval(
      await hub.documents.prepareDocumentReview({
        ...request,
        content: { ...request.content, medications },
      }),
    );
    expect(decision.warningOverride?.reviewedWarnings.length).toBeGreaterThan(0);
    await expect(
      hub.documents.confirmDocumentReview({ ...decision, warningOverride: null }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);
    const issued = await hub.documents.confirmDocumentReview(decision);
    if (issued.kind !== "prescription") throw new Error("Expected a prescription");
    expect(await hub.documents.confirmDocumentReview(decision)).toEqual(issued);
    const password = crypto.randomUUID();
    await hub.users.createUser({ ...scenario.secondClinician, password });
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: scenario.secondClinician.email, password },
      "",
    );
    expect(login.ok).toBe(true);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const read = await api.send("/api/prescriptions/" + issued.entity.id, "GET", undefined, cookie);
    expect(read.ok).toBe(true);
    const { prescription } = Schema.decodeUnknownSync(prescriptionOutputSchema)(await read.json());
    expect(prescription).toMatchObject({
      patientId: patient.id,
      consultationId: saved.id,
      createdByUserId: user.id,
      medications,
      sourceHead: issued.sourceHead,
      issue: { mode: "clinical_record", provenance: { kind: "manual" } },
    });

    const exam = await hub.documents.confirmDocumentReview(
      approval(
        await hub.documents.prepareDocumentReview({
          target: { operation: "create" },
          editorScope,
          mode: "electronic_candidate",
          identityCheck: {
            patient: {
              expectedDemographicsHead: patient.revision.head,
              photoIdentityChecked: true,
              cpfChecked: true,
            },
            requester: { kind: "self" },
          },
          content: {
            kind: "examRequest",
            purpose: {
              kind: "exam_request",
              diagnosisDisclosure: { kind: "absent" },
              minimumNecessaryConfirmed: true,
            },
            outsideEncounterReason: null,
            ...scenario.exam,
            requestedExams: [...scenario.exam.requestedExams],
          },
        }),
      ),
    );
    if (exam.kind !== "examRequest") throw new Error("Expected an exam request");
    expect(exam.entity.issue?.identity.issuer.professionalProfile).toEqual(profile);
    await hub.consultations.completeConsultation(saved.id, { expectedUpdatedAt: saved.updatedAt });
    const { consultation: followup } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
      visitType: "follow_up",
      aiPreference: "informed",
    });
    const readReturn = () =>
      hub.request(
        "/api/patients/" + patient.id + "/return-review?consultationId=" + followup.id,
        returnReviewSchema,
      );
    expect((await readReturn()).previous).toMatchObject({
      consultationId: saved.id,
      plan: scenario.consultation.plan,
    });
    const tracking = () => hub.documents.listExamTracking(patient.id);
    const tracked = (await tracking()).items.find(
      (item) => item.orderId === exam.entity.id && item.label === "Ferritina",
    );
    if (!tracked) throw new Error("Missing exam tracking");
    const overview = () =>
      hub.request(
        "/api/assistant/patients/" + patient.id + "/overview-summary",
        patientOverviewSummarySchema,
        { method: "POST" },
      );
    const beforeReview = await overview();
    expect(beforeReview.selection).toBe("source-slots-v1");
    expect(beforeReview.items[0]?.origin?.sourceHead).toHaveLength(43);
    expect(
      beforeReview.followUps?.find((item) => item.origin.sourceId === tracked.id),
    ).toMatchObject({
      kind: "exam",
    });
    forged = true;
    await expect(overview()).rejects.toThrow();
    forged = false;
    const measurement = { kind: "censored", operator: "<", threshold: 5 } as const;
    const lab = await hub.clinical.createLabResult(patient.id, {
      requestId: hub.newRequestId(),
      consultationId: followup.id,
      analyte: "Ferritina",
      value: measurement,
      unit: "ng/mL",
      measuredAt: "2025-05-22",
    });
    const candidate = (await tracking()).candidates.find(
      (item) => item.id === lab.id && item.kind === "labResult",
    );
    if (!candidate || !lab.sourceHead) throw new Error("Missing exact lab reference");
    expect(candidate).toMatchObject({
      sourceHead: lab.sourceHead,
      measurement: { value: measurement, unit: "ng/mL" },
    });
    const evidence = [{ kind: candidate.kind, id: candidate.id, sourceHead: candidate.sourceHead }];
    await hub.documents.updateExamTracking(patient.id, tracked.id, {
      kind: "receive",
      requestId: hub.newRequestId(),
      expectedSourceHead: tracked.sourceHead,
      reason: "Resultado sintético conferido.",
      evidence,
      receipt: "complete",
    });
    const received = (await tracking()).items.find((item) => item.id === tracked.id)!;
    expect(received).toMatchObject({ trackingStatus: "awaiting_review", open: true });
    await hub.documents.updateExamTracking(patient.id, tracked.id, {
      kind: "review",
      requestId: hub.newRequestId(),
      expectedSourceHead: received.sourceHead,
      evidence,
      receipt: "complete",
      note: "Revisto no retorno sintético.",
      completed: true,
      returnConsultationId: followup.id,
    });
    expect((await readReturn()).pending.some((item) => item.id === tracked.id)).toBe(false);
    const afterReview = await overview();
    expect(afterReview.snapshot).not.toBe(beforeReview.snapshot);
    expect(afterReview.followUps?.some((item) => item.origin.sourceId === tracked.id)).toBe(false);
    const corrected = await hub.clinical.correctLabResult(patient.id, lab.id, {
      requestId: hub.newRequestId(),
      expectedRevision: lab.revision,
      expectedSourceHead: lab.sourceHead,
      value: 0,
      reason: "Resultado corrigido pelo laboratório sintético.",
    });
    expect(corrected).toMatchObject({
      id: lab.id,
      value: 0,
      revision: 2,
      measuredAt: lab.measuredAt,
    });
    expect(corrected.sourceHead).not.toBe(lab.sourceHead);
    expect((await readReturn()).pending.find((item) => item.id === tracked.id)?.status).toBe(
      "open",
    );

    const { vitalSigns } = await hub.records.createVitalSigns({
      patientId: patient.id,
      consultationId: followup.id,
      requestId: hub.newRequestId(),
      bloodPressure: "",
      weightKg: 42,
      heightCm: 150,
      temperatureC: null,
      heartRateBpm: null,
      oxygenSaturationPercent: null,
      notes: "Sintético",
    });
    if (!hasVitalRevision(vitalSigns)) throw new Error("Missing vital revision");
    const command = vitalCorrectionCommand({
      ...startVitalCorrection(vitalSigns, hub.newRequestId()),
      text: "44,75",
      reason: "Conferido na balança sintética",
    });
    const vital = await hub.records.correctVitalSigns(patient.id, vitalSigns.id, command);
    expect(vital.vitalSigns).toMatchObject({ id: vitalSigns.id, revision: 2, weightKg: 44.75 });
    expect(await hub.records.correctVitalSigns(patient.id, vitalSigns.id, command)).toEqual(vital);
    expect(
      (await hub.records.listClinicalRevisions("vitalSigns", vitalSigns.id)).revisions.at(-1),
    ).toMatchObject({
      reason: command.reason,
      previousSnapshot: { weightKg: 42 },
      nextSnapshot: { weightKg: 44.75 },
    });
  } finally {
    await fixture.close();
  }
}, 30_000);
