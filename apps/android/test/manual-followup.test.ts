import type {
  PrepareDocumentReview,
  ConfirmDocumentReview,
  DocumentReviewResult,
} from "@pluma/contracts/clinical/document-review";
import { expect, test } from "bun:test";
import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
import { verifyLongitudinalReturn } from "./longitudinal-return-journey";
import { createAndroidFixture } from "./hub-fixture";

test("manual follow-up: Android issues only the revised lines; a second clinician reads that exact record over HTTP", async () => {
  const fixture = await createAndroidFixture();
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const { users } = await hub.users.listUsers();
    const issuer = users.find((user) => user.email === api.admin.email);
    if (!issuer) throw new Error("Synthetic issuer was not registered");

    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const { consultation: saved } = await hub.consultations.updateConsultation(consultation.id, {
      ...scenario.consultation,
      expectedUpdatedAt: consultation.updatedAt,
    });
    const blockedCapture = await api.send(
      `/api/encounters/${saved.id}/capture-session`,
      "POST",
      {},
    );
    expect(blockedCapture.status).toBe(409);
    expect(await blockedCapture.text()).toContain("modo sem IA");
    await hub.records.createPatientSafetyEntry({ ...scenario.allergy, patientId: patient.id });

    const editorScope = {
      kind: "active",
      patientId: patient.id,
      consultationId: saved.id,
      expectedEncounterUpdatedAt: saved.updatedAt,
      expectedDraftRevision: null,
    } as const;
    const request: PrepareDocumentReview = {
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
    };
    const preview = await hub.documents.prepareDocumentReview(request);
    expect(preview.status).toBe("blocked");
    expect(preview.reviewId).toBeNull();
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "allergy", severity: "blocking" }),
    );
    // A direct command and even a syntactically valid invented lease never bypass the hub.
    await expect(
      hub.documents.confirmDocumentReview({
        kind: "prescription",
        reviewId: hub.newRequestId(),
        requestId: hub.newRequestId(),
        approved: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);

    const [first, , third] = scenario.medications;
    const corrected = {
      ...request,
      content: { ...request.content, medications: [first, scenario.replacement, third] },
    };
    const reviewed = await hub.documents.prepareDocumentReview(corrected);
    expect(reviewed.status).toBe("reviewable");
    const approval = (review: DocumentReviewResult): ConfirmDocumentReview => {
      if (review.status !== "reviewable") throw Error("Missing review lease");
      const warnings = [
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
        ...(warnings.length && {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings: warnings,
            reason: "Conferência sintética do registro manual sem cobertura completa.",
          },
        }),
      };
    };
    const decision = approval(reviewed);
    // Curated catalog does not know the synthetic placeholder medications; explicitly review
    // that uncertainty instead of silently treating an unknown name as a safe prescription.
    expect(decision.warningOverride?.reviewedWarnings.length).toBeGreaterThan(0);
    await expect(
      hub.documents.confirmDocumentReview({ ...decision, warningOverride: null }),
    ).rejects.toMatchObject({ status: 409 });
    const result = await hub.documents.confirmDocumentReview(decision);
    if (result.kind !== "prescription") throw Error("Unexpected document kind");
    const prescription = result.entity;
    expect(prescription.issue?.provenance).toEqual({ kind: "manual" });
    expect(prescription.issue?.mode).toBe("clinical_record");
    expect(await hub.documents.confirmDocumentReview(decision)).toEqual(result);
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toHaveLength(1);
    const examReview = await hub.documents.prepareDocumentReview({
      target: { operation: "create" },
      editorScope,
      mode: "clinical_record",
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
    });
    const examResult = await hub.documents.confirmDocumentReview(approval(examReview));
    if (examResult.kind !== "examRequest") throw Error("Unexpected document kind");
    const examRequest = examResult.entity;
    expect(examRequest).toMatchObject({
      patientId: patient.id,
      consultationId: saved.id,
      ...scenario.exam,
    });
    const { appointment } = await hub.agenda.createAppointment({
      ...scenario.followup,
      patientName: patient.fullName,
      patientId: patient.id,
    });
    expect(appointment).toMatchObject({ patientId: patient.id, ...scenario.followup });
    await hub.consultations.completeConsultation(saved.id, { expectedUpdatedAt: saved.updatedAt });

    const password = crypto.randomUUID();
    const created = await hub.users.createUser({ ...scenario.secondClinician, password });
    const reader = created.users.find((user) => user.email === scenario.secondClinician.email);
    if (!reader) throw new Error("Synthetic second clinician was not registered");
    expect(reader.id).not.toBe(issuer.id);
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: reader.email, password },
      "",
    );
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const read = await api.send(`/api/prescriptions/${prescription.id}`, "GET", undefined, cookie);
    expect(read.status).toBe(200);
    const { prescription: stored } = Schema.decodeUnknownSync(prescriptionOutputSchema)(
      await read.json(),
    );
    expect(stored).toMatchObject({
      patientId: patient.id,
      consultationId: saved.id,
      createdByUserId: issuer.id,
    });
    expect(stored.medications).toEqual(corrected.content.medications);
    expect(stored.issue).toEqual(prescription.issue);
    expect(stored.sourceHead).toBe(result.sourceHead);
    const final = await api.send(`/api/consultations/${saved.id}`, "GET", undefined, cookie);
    expect(final.status).toBe(200);
    const { consultation: closed } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await final.json(),
    );
    expect(closed).toMatchObject({
      ...scenario.consultation,
      patientId: patient.id,
      status: "completed",
    });
    await verifyLongitudinalReturn(fixture, patient.id, saved.id, examRequest.id);
  } finally {
    await fixture.close();
  }
}, 30_000);
