import { expect, test } from "bun:test";
import {
  initialProfessionalDocumentProfileForm,
  readProfessionalDocumentProfileForm,
} from "@pluma/contracts/clinical/document-identity";
import { createAndroidFixture } from "./hub-fixture";

test("Android account form and real hub carry explicit document profile and exact native patient identity to review", async () => {
  const fixture = await createAndroidFixture();
  try {
    await fixture.login();
    const { hub } = fixture;
    const session = await hub.session.getSession();
    expect(session.user?.professionalDocumentProfile).toBeNull();
    const form = initialProfessionalDocumentProfileForm(session.user?.professionalDocumentProfile);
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
    const saved = await hub.session.updateMyProfile({ professionalDocumentProfile: profile });
    expect(saved.user.professionalDocumentProfile).toEqual(profile);
    const patient = await fixture.api.patient();
    const detail = (await hub.patients.getPatient(patient.id)).patient;
    expect(detail.revision).toEqual(patient.revision);
    const review = await hub.documents.prepareDocumentReview({
      target: { operation: "create" },
      editorScope: { kind: "outside", patientId: detail.id, consultationId: null },
      mode: "electronic_candidate",
      identityCheck: {
        patient: {
          expectedDemographicsHead: detail.revision.head,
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
        requestedExams: ["SYNTHETIC EXAM"],
        clinicalIndication: "SYNTHETIC INDICATION",
        notes: "SYNTHETIC NOTES",
        outsideEncounterReason: "Registro avulso sintético.",
      },
    });
    expect(review.status).toBe("reviewable");
    if (review.status !== "reviewable") throw new Error("Review unavailable");
    const result = await hub.documents.confirmDocumentReview({
      kind: "examRequest",
      reviewId: review.reviewId,
      requestId: hub.newRequestId(),
      approved: true,
    });
    expect(result.kind).toBe("examRequest");
    expect(result.entity.issue?.identity.issuer.professionalProfile).toEqual(profile);
    expect(result.entity.sourceHead).toBe(result.sourceHead);
  } finally {
    await fixture.close();
  }
}, 30000);
