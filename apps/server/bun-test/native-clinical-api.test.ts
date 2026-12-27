import {
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocument,
  confirmSyntheticDocumentResponse,
  readActiveSyntheticEditorScope,
  syntheticPrescriptionContent,
  syntheticExamRequestContent,
  syntheticCertificateContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import type { PrepareDocumentReview } from "@pluma/contracts/clinical/document-review";
import { manualFollowup } from "../../../quality/seed/fixtures/manual-followup";
import { patientSafetyListOutputSchema } from "@pluma/contracts/patient-safety";
import { userListOutputSchema } from "@pluma/contracts/auth";
import { afterEach, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { appointmentListOutputSchema, appointmentOutputSchema } from "@pluma/contracts/appointment";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import {
  VersionedEncounterLabResult,
  PatientLongitudinalContext,
} from "@pluma/contracts/realtime/encounter-api";
import { prescriptionOutputSchema } from "@pluma/contracts/prescription";
import { clinicalSummaryOutputSchema } from "@pluma/contracts/clinical-summary";
import { dashboardOutputSchema } from "@pluma/contracts/dashboard";
import {
  patientDocumentOutputSchema,
  patientDocumentReceiptOutputSchema,
} from "@pluma/contracts/patient-document";
import { clinicalRevisionListOutputSchema } from "@pluma/contracts/revision";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { readNativeSystemAudit } from "@pluma/projections/system-audit";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
afterEach(async () => {
  const results = await Promise.allSettled(fixtures.splice(0).map((fixture) => fixture.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});
async function ready() {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  return api;
}
const readConsultation = async (response: Response) =>
  Schema.decodeUnknownSync(consultationOutputSchema)(await response.json()).consultation;

const medication = {
  medicationName: "Ibuprofeno",
  dosage: "dose sintética",
  route: "oral",
  frequency: "frequência sintética",
  duration: "período sintético",
  quantity: "quantidade sintética",
};

test("encounter AI choice is encrypted, revisioned and does not stop manual care", async () => {
  const api = await ready();
  const patient = await api.patient();
  const start = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  const { consultation: initial } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await start.json(),
  );
  const endpoint = "/api/consultations/" + initial.id;
  const patch = async (expectedUpdatedAt: string, body: Record<string, unknown>) =>
    api.send(endpoint, "PATCH", { expectedUpdatedAt, ...body });
  async function expectNoEncounterAi() {
    const encounter = "/api/encounters/" + initial.id;
    for (const path of ["capture-session", "scribe/propose", "scores/propose", "rx/propose"]) {
      // eslint-disable-next-line no-await-in-loop -- Routes share the same isolated saved encounter.
      const result = await api.send(encounter + "/" + path, "POST", {});
      expect(result.status).toBe(409);
      // eslint-disable-next-line no-await-in-loop -- Check the guard, not an unrelated provider or validation failure.
      expect(await result.text()).toContain("Este atendimento está no modo sem IA.");
    }
    const assistant = await api.send("/api/assistant/improve-document", "POST", {
      consultationId: initial.id,
      documentTitle: "Teste",
      currentText: "Texto fictício",
      instruction: "Revisar",
    });
    expect(assistant.status).toBe(409);
    expect(await assistant.text()).toContain("Este atendimento está no modo sem IA.");
    const ocr = await api.send("/api/patients/" + patient.id + "/labs/extract-from-file", "POST", {
      consultationId: initial.id,
      contentBase64: "JVBERg==",
      mediaType: "application/pdf",
    });
    expect(ocr.status).toBe(409);
    expect(await ocr.text()).toContain("Este atendimento está no modo sem IA.");
  }
  expect(initial.aiPreference).toBeUndefined();
  expect(initial.aiPreferenceRecordedAt).toBeUndefined();
  await expectNoEncounterAi();
  const resumed = await readConsultation(
    await api.send("/api/consultations/start", "POST", {
      patientId: patient.id,
      aiPreference: "informed",
    }),
  );
  expect(resumed).toEqual(initial);
  const manual = await readConsultation(await patch(initial.updatedAt, { aiPreference: "manual" }));
  expect(manual.aiPreferenceRecordedByUserId).toBe(initial.createdByUserId);
  await expectNoEncounterAi();
  const informed = await patch(manual.updatedAt, {
    aiPreference: "informed",
    aiDecisionSupportNote: "SYNTHETIC_AI_SUPPORT_NOTE",
  });
  expect(informed.status).toBe(200);
  const { consultation: informedRecord } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await informed.json(),
  );
  const declined = await patch(informedRecord.updatedAt, { aiPreference: "declined" });
  expect(declined.status).toBe(200);
  const { consultation: declinedRecord } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await declined.json(),
  );
  expect(declinedRecord.aiPreference).toBe("declined");
  expect(declinedRecord.aiPreferenceRecordedAt).toBe(declinedRecord.updatedAt);
  expect(declinedRecord.aiPreferenceRecordedByUserId).toBe(initial.createdByUserId);
  expect(declinedRecord.aiDecisionSupportNote).toBe("SYNTHETIC_AI_SUPPORT_NOTE");
  expect((await patch(informedRecord.updatedAt, { aiPreference: "informed" })).status).toBe(409);
  await expectNoEncounterAi();
  const saved = await patch(declinedRecord.updatedAt, {
    reasonForEncounter: "Motivo fictício",
    assessment: "Avaliação manual",
    plan: "Conduta manual",
  });
  const { consultation: reviewed } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await saved.json(),
  );
  const completed = await api.send(endpoint + "/complete", "POST", {
    expectedUpdatedAt: reviewed.updatedAt,
  });
  expect(completed.status).toBe(200);
  const { consultation: persisted } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (await api.send(endpoint)).json(),
  );
  expect(persisted).toMatchObject({
    status: "completed",
    aiPreference: "declined",
    aiDecisionSupportNote: "SYNTHETIC_AI_SUPPORT_NOTE",
  });
  const reopenInput = {
    reason: "Revisão manual sintética",
    expectedUpdatedAt: persisted.updatedAt,
  };
  expect(
    (await api.send(endpoint + "/reopen", "POST", { reason: reopenInput.reason })).status,
  ).toBe(400);
  const reopened = await readConsultation(
    await api.send(endpoint + "/reopen", "POST", reopenInput),
  );
  expect(reopened.status).toBe("in_progress");
  expect(reopened.aiPreference).toBe("declined");
  expect(reopened.aiPreferenceRecordedAt).toBe(declinedRecord.aiPreferenceRecordedAt);
  expect(reopened.aiPreferenceRecordedByUserId).toBe(declinedRecord.aiPreferenceRecordedByUserId);
  await expectNoEncounterAi();
  expect((await api.send(endpoint + "/reopen", "POST", reopenInput)).status).toBe(409);
  const secondClinician = {
    name: "Clínico sintético de revisão",
    email: "reopen-review@example.invalid",
    password: "SYNTHETIC_REOPEN_REVIEW_PASSWORD",
    role: "clinician",
  };
  expect((await api.send("/api/users", "POST", secondClinician)).status).toBe(201);
  const login = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    {
      email: secondClinician.email,
      password: secondClinician.password,
    },
    "",
  );
  expect(login.ok).toBe(true);
  const otherSession = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const recompleted = await readConsultation(
    await api.send(
      endpoint + "/complete",
      "POST",
      { expectedUpdatedAt: reopened.updatedAt },
      otherSession,
    ),
  );
  expect(recompleted.status).toBe("completed");
  const revisionsPath = "/api/revisions?entityType=consultation&entityId=" + initial.id;
  const historyBeforeRetry = await (await api.send(revisionsPath)).json();
  expect((await api.send(endpoint + "/reopen", "POST", reopenInput)).status).toBe(409);
  expect(await readConsultation(await api.send(endpoint))).toEqual(recompleted);
  expect(await (await api.send(revisionsPath)).json()).toEqual(historyBeforeRetry);
  const freshlyReopened = await readConsultation(
    await api.send(endpoint + "/reopen", "POST", {
      ...reopenInput,
      expectedUpdatedAt: recompleted.updatedAt,
    }),
  );
  expect(freshlyReopened.status).toBe("in_progress");
  expect(freshlyReopened.aiPreference).toBe("declined");
  expect(
    readFileSync(join(api.directory, "clinic.plumavault")).includes("SYNTHETIC_AI_SUPPORT_NOTE"),
  ).toBe(false);
}, 30_000);

test("archive receipt preserves validation, authorization and cross-representation idempotency", async () => {
  const api = await ready();
  const patient = await api.patient();
  const payload = Buffer.from("SYNTHETIC_DOC_RECEIPT_TEST");
  const input = {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "report",
    title: "Teste sintético",
    fileName: "test.txt",
    mimeType: "text/plain",
    sizeBytes: payload.length,
    contentBase64: payload.toString("base64"),
    notes: "Notas sintéticas",
  };
  const path = "/api/patient-documents";
  const receiptPath = path + "?response=receipt";
  expect((await api.send(receiptPath, "POST", input, "")).status).toBe(401);
  expect(
    (await api.send(receiptPath, "POST", { ...input, sizeBytes: payload.length + 1 })).status,
  ).toBe(400);
  const response = await api.send(receiptPath, "POST", input);
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  const { patientDocument } = Schema.decodeUnknownSync(patientDocumentReceiptOutputSchema)(body);
  expect(body).toEqual({ patientDocument: { id: patientDocument.id, sizeBytes: payload.length } });

  const filePath = path + "/" + patientDocument.id + "/file";
  expect((await api.send(filePath, "GET", undefined, "")).status).toBe(401);
  const download = await api.send(filePath);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("cache-control")).toBe("no-store");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(payload);
  expect((await api.send(filePath + "?sha256=" + "0".repeat(64))).status).toBe(409);

  const replay = await api.send(path, "POST", input);
  expect(replay.status).toBe(201);
  const full = Schema.decodeUnknownSync(patientDocumentOutputSchema)(await replay.json());
  expect(full.patientDocument.id).toBe(patientDocument.id);
  expect(full.patientDocument.contentBase64).toBe(input.contentBase64);
  expect(await (await api.send(receiptPath, "POST", input)).json()).toEqual(body);
  expect((await api.send(receiptPath, "POST", { ...input, title: "Outro" })).status).toBe(409);
  const listing = await (await api.send(path + "?patientId=" + patient.id)).json();
  expect(listing.patientDocuments).toHaveLength(1);
}, 20_000);

test("a recording-consent receipt still requires the linked encounter and a PDF header", async () => {
  const api = await ready();
  const patient = await api.patient();
  const start = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
  const content = Buffer.from("%PDF-synthetic-consent");
  const input = {
    patientId: patient.id,
    consultationId: consultation.id,
    documentType: "recording_consent",
    title: "Synthetic consent",
    fileName: "consent.pdf",
    mimeType: "application/pdf",
    sizeBytes: content.length,
    contentBase64: content.toString("base64"),
  };
  const send = (changes: Record<string, unknown>) =>
    api.send("/api/patient-documents?response=receipt", "POST", { ...input, ...changes });
  expect((await send({ consultationId: null })).status).toBe(400);
  expect((await send({ mimeType: "text/plain" })).status).toBe(400);
  expect(
    (await send({ contentBase64: Buffer.alloc(content.length).toString("base64") })).status,
  ).toBe(400);
  expect((await send({})).status).toBe(201);
}, 20_000);

test("native HTTP completes linked clinical journey, encrypted documents, revisions and appointment scheduling", async () => {
  const api = await ready(),
    patient = await api.patient();
  const scheduled = await api.send("/api/appointments", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: "2026-11-01T12:00:00.000Z",
    reason: "Motivo sintético",
  });
  expect(scheduled.status).toBe(201);
  const appointment = Schema.decodeUnknownSync(appointmentOutputSchema)(
    await scheduled.json(),
  ).appointment;
  const started = await api.send("/api/consultations/start", "POST", {
    patientId: patient.id,
    appointmentId: appointment.id,
  });
  expect(started.status).toBe(201);
  const encounter = Schema.decodeUnknownSync(consultationOutputSchema)(
    await started.json(),
  ).consultation;
  const form = await api.send(
    "/api/consultations/" + encounter.id + "/form-drafts/prescription",
    "PATCH",
    { expectedRevision: null, payload: { medication: "SYNTHETIC_RESTORABLE_DRAFT" } },
  );
  expect(form.status).toBe(200);
  const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(await form.json());
  if (!draft) throw new Error("Expected prescription draft");
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "medication",
        label: "Losartana",
      })
    ).status,
  ).toBe(201);
  const editorScope = await readActiveSyntheticEditorScope(
    api.send,
    patient.id,
    encounter.id,
    "prescription",
  );
  expect(editorScope.expectedDraftRevision).toBe(draft.revision);
  const prescriptionContent = syntheticPrescriptionContent({ medications: [medication] });
  const prescriptionReview: PrepareDocumentReview = {
    target: { operation: "create" },
    editorScope,
    mode: "clinical_record",
    content: prescriptionContent,
  };
  // Legacy direct writes cannot bypass canonical review.
  expect(
    (
      await api.send("/api/prescriptions", "POST", {
        patientId: patient.id,
        consultationId: encounter.id,
        medications: [medication],
      })
    ).status,
  ).toBe(409);
  const initial = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, prescriptionReview),
  );
  const reviewedWarnings = syntheticReviewWarnings(initial);
  expect(reviewedWarnings.length).toBeGreaterThan(0);
  const warningOverride = {
    acknowledged: true as const,
    reviewedWarnings,
    reason: "Revisão clínica sintética documentada",
  };
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, initial, {
        requestId: crypto.randomUUID(),
      })
    ).status,
  ).toBe(409);
  const extraAllergy = await api.send("/api/patient-safety", "POST", {
    patientId: patient.id,
    category: "allergy",
    label: "Advil",
  });
  expect(extraAllergy.status).toBe(201);
  const allergic = await prepareSyntheticDocument(api.send, prescriptionReview);
  expect(allergic.status).toBe("blocked");
  expect(allergic.issues).toEqual(
    expect.arrayContaining([expect.objectContaining({ code: "allergy", severity: "blocking" })]),
  );
  // Approval of the pre-allergy snapshot cannot be reused against a newer chart.
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, initial, {
        requestId: crypto.randomUUID(),
        warningOverride,
      })
    ).status,
  ).toBe(409);
  const { entry: allergy } = await extraAllergy.json();
  expect(
    (
      await api.send("/api/patient-safety/" + allergy.id, "PATCH", {
        expectedUpdatedAt: allergy.updatedAt,
        requestId: crypto.randomUUID(),
        status: "resolved",
        statusChangeReason: "Correção sintética do registro",
      })
    ).status,
  ).toBe(200);
  const fresh = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, prescriptionReview),
  );
  const freshWarnings = syntheticReviewWarnings(fresh);
  const issued = await confirmSyntheticDocument(api.send, fresh, {
    requestId: crypto.randomUUID(),
    warningOverride: { ...warningOverride, reviewedWarnings: freshWarnings },
  });
  if (issued.kind !== "prescription") throw new Error("Expected prescription.");
  const reviewed = issued.entity;
  expect(reviewed.issue?.mode).toBe("clinical_record");
  expect(reviewed.interactionWarnings.length).toBeGreaterThan(0);
  expect(reviewed.signatureDigital).toContain("não é assinatura digital ICP-Brasil");
  expect(
    (
      await (
        await api.send("/api/consultations/" + encounter.id + "/form-drafts/prescription")
      ).json()
    ).draft,
  ).toBe(null);

  const prescriptionPath = "/api/prescriptions/" + reviewed.id;
  const amendScope = await readActiveSyntheticEditorScope(
    api.send,
    patient.id,
    encounter.id,
    "prescription",
  );
  const amendInput: PrepareDocumentReview = {
    target: {
      operation: "amend",
      id: reviewed.id,
      expectedUpdatedAt: reviewed.updatedAt,
      expectedSourceHead: issued.sourceHead,
    },
    editorScope: amendScope,
    mode: "clinical_record",
    content: { ...prescriptionContent, notes: "Revisão sintética" },
  };
  expect(
    (await api.send(prescriptionPath, "PATCH", { expectedUpdatedAt: reviewed.updatedAt })).status,
  ).toBe(409);
  const amendReview = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, amendInput),
  );
  const staleAmendReview = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, amendInput),
  );
  const updated = await confirmSyntheticDocument(api.send, amendReview, {
    requestId: crypto.randomUUID(),
    amendmentReason: "Revisão sintética",
    warningOverride: { ...warningOverride, reviewedWarnings: syntheticReviewWarnings(amendReview) },
  });
  if (updated.kind !== "prescription") throw new Error("Expected prescription amendment.");
  expect(updated.entity.notes).toBe("Revisão sintética");
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, staleAmendReview, {
        requestId: crypto.randomUUID(),
        amendmentReason: "Alteração obsoleta",
        warningOverride: {
          ...warningOverride,
          reviewedWarnings: syntheticReviewWarnings(staleAmendReview),
        },
      })
    ).status,
  ).toBe(409);
  expect((await (await api.send(prescriptionPath)).json()).prescription).toMatchObject({
    id: reviewed.id,
    notes: "Revisão sintética",
  });

  const examContent = syntheticExamRequestContent({
    requestedExams: ["Exame sintético"],
    clinicalIndication: "Indicação sintética",
  });
  const exam = await confirmSyntheticDocument(
    api.send,
    requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        target: { operation: "create" },
        editorScope: await readActiveSyntheticEditorScope(
          api.send,
          patient.id,
          encounter.id,
          "examRequest",
        ),
        mode: "clinical_record",
        content: examContent,
      }),
    ),
    { requestId: crypto.randomUUID() },
  );
  if (exam.kind !== "examRequest") throw new Error("Expected exam request.");
  const examRequest = exam.entity;
  expect(examRequest.consultationId).toBe(encounter.id);

  const certificateContent = syntheticCertificateContent({
    purpose: {
      kind: "medical_leave",
      startDate: "2026-11-01",
      durationDays: 1,
      diagnosisDisclosure: { kind: "absent" },
    },
    certificateType: "medical_leave",
    body: "",
    startDate: "2026-11-01",
    durationDays: 1,
    outsideEncounterReason: null,
  });
  const certificate = await confirmSyntheticDocument(
    api.send,
    requireReviewableDocument(
      await prepareSyntheticDocument(api.send, {
        target: { operation: "create" },
        editorScope: await readActiveSyntheticEditorScope(
          api.send,
          patient.id,
          encounter.id,
          "medicalCertificate",
        ),
        mode: "clinical_record",
        content: certificateContent,
      }),
    ),
    { requestId: crypto.randomUUID() },
  );
  if (certificate.kind !== "medicalCertificate") throw new Error("Expected certificate.");
  const medicalCertificate = certificate.entity;
  expect(medicalCertificate.durationDays).toBe(1);
  const documentEdits = [
    {
      path: "/api/exam-requests/" + examRequest.id,
      id: examRequest.id,
      updatedAt: examRequest.updatedAt,
      sourceHead: exam.sourceHead,
      formType: "examRequest" as const,
      content: { ...examContent, requestedExams: ["Exame A", "Exame B"] },
    },
    {
      path: "/api/certificates/" + medicalCertificate.id,
      id: medicalCertificate.id,
      updatedAt: medicalCertificate.updatedAt,
      sourceHead: certificate.sourceHead,
      formType: "medicalCertificate" as const,
      content: syntheticCertificateContent({
        ...certificateContent,
        purpose: {
          kind: "medical_leave",
          startDate: "2026-11-01",
          durationDays: 2,
          diagnosisDisclosure: { kind: "absent" },
        },
        durationDays: 2,
      }),
    },
  ];
  await Promise.all(
    documentEdits.map(async (entry) => {
      expect(
        (await api.send(entry.path, "PATCH", { expectedUpdatedAt: entry.updatedAt })).status,
      ).toBe(409);
      const input: PrepareDocumentReview = {
        target: {
          operation: "amend",
          id: entry.id,
          expectedUpdatedAt: entry.updatedAt,
          expectedSourceHead: entry.sourceHead,
        },
        editorScope: await readActiveSyntheticEditorScope(
          api.send,
          patient.id,
          encounter.id,
          entry.formType,
        ),
        mode: "clinical_record",
        content: entry.content,
      };
      const review = requireReviewableDocument(await prepareSyntheticDocument(api.send, input));
      const concurrent = requireReviewableDocument(await prepareSyntheticDocument(api.send, input));
      const changed = await confirmSyntheticDocument(api.send, review, {
        requestId: crypto.randomUUID(),
        amendmentReason: "Retificação sintética revisada",
      });
      expect(
        (
          await confirmSyntheticDocumentResponse(api.send, concurrent, {
            requestId: crypto.randomUUID(),
            amendmentReason: "Retificação obsoleta",
          })
        ).status,
      ).toBe(409);
      const response = await (await api.send(entry.path)).json();
      expect(response[entry.formType]).toMatchObject(changed.entity);
    }),
  );
  const saved = await api.send("/api/consultations/" + encounter.id, "PATCH", {
    expectedUpdatedAt: encounter.updatedAt,
    assessment: "SYNTHETIC_ASSESSMENT_çã",
    plan: "SYNTHETIC_PLAN_çã",
  });
  expect(saved.status).toBe(200);
  const { consultation: savedEncounter } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await saved.json(),
  );
  const completePath = "/api/consultations/" + encounter.id + "/complete";
  expect(
    (await api.send(completePath, "POST", { expectedUpdatedAt: encounter.updatedAt })).status,
  ).toBe(409);
  const completion = await api.send(completePath, "POST", {
    expectedUpdatedAt: savedEncounter.updatedAt,
  });
  expect(completion.status).toBe(200);
  const completed = Schema.decodeUnknownSync(consultationOutputSchema)(
    await completion.json(),
  ).consultation;
  expect(
    (await api.send(completePath, "POST", { expectedUpdatedAt: savedEncounter.updatedAt })).status,
  ).toBe(200);
  await Promise.all(
    [{ assessment: "", plan: "" }, { richTextContentJson: { type: "doc", content: [] } }].map(
      async (changes) => {
        expect(
          (
            await api.send("/api/consultations/" + encounter.id, "PATCH", {
              ...changes,
              expectedUpdatedAt: completed.updatedAt,
            })
          ).status,
        ).toBe(409);
      },
    ),
  );
  const history = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
    await (
      await api.send("/api/revisions?entityType=consultation&entityId=" + encounter.id)
    ).json(),
  ).revisions;
  expect(history).toHaveLength(3);
  expect(history[0]?.previousSnapshot).toBe(null);
  expect(history[1]?.reason).toBe("Atualização de atendimento");
  expect(history[2]?.previousSnapshot).toEqual(history[1]?.nextSnapshot);
  expect((await (await api.send("/api/appointments")).json()).appointments[0].status).toBe(
    "completed",
  );
  const audit = await api.runtime.runPromise(
    Effect.gen(function* () {
      return yield* (yield* VaultLifecycleService).withVault((vault) =>
        Effect.sync(() => readNativeSystemAudit(vault)),
      );
    }),
  );
  expect(audit.some((entry) => entry.event.type === "ClinicalDataAccessed.v1")).toBe(true);
  const consultationPath = "/api/consultations/" + encounter.id;
  const renamed = await api.send(consultationPath, "PATCH", {
    title: "Novo título",
    expectedUpdatedAt: completed.updatedAt,
  });
  expect(renamed.status).toBe(200);
  const reopened = await api.send(consultationPath + "/reopen", "POST", {
    expectedUpdatedAt: (await readConsultation(renamed)).updatedAt,
    reason: "Correção clínica sintética",
  });
  const reopenedBody = await reopened.json();
  expect(reopened.status).toBe(200);
  const reopenedEncounter =
    Schema.decodeUnknownSync(consultationOutputSchema)(reopenedBody).consultation;
  expect(reopenedEncounter.aiPreference).toBeUndefined();
  expect(reopenedEncounter.aiPreferenceRecordedAt).toBeUndefined();
  expect(reopenedEncounter.aiPreferenceRecordedByUserId).toBeUndefined();
  const amended = await api.send(consultationPath, "PATCH", {
    assessment: "Avaliação corrigida",
    expectedUpdatedAt: reopenedEncounter.updatedAt,
  });
  expect(amended.status).toBe(200);
  const amendedEncounter = Schema.decodeUnknownSync(consultationOutputSchema)(
    await amended.json(),
  ).consultation;
  expect(
    (await api.send(completePath, "POST", { expectedUpdatedAt: amendedEncounter.updatedAt }))
      .status,
  ).toBe(200);

  const content = Buffer.from("SYNTHETIC_ATTACHMENT_PAYLOAD_çã_".repeat(5000));
  const docInput = {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "report",
    title: "Relatório sintético",
    fileName: "synthetic.txt",
    mimeType: "text/plain",
    sizeBytes: content.length,
    contentBase64: content.toString("base64"),
  };
  const docResponse = await api.send("/api/patient-documents", "POST", docInput);
  expect(docResponse.status).toBe(201);
  const document = Schema.decodeUnknownSync(patientDocumentOutputSchema)(
    await docResponse.json(),
  ).patientDocument;
  expect(document.contentBase64).toBe(docInput.contentBase64);
  const replay = Schema.decodeUnknownSync(patientDocumentOutputSchema)(
    await (await api.send("/api/patient-documents", "POST", docInput)).json(),
  ).patientDocument;
  expect(replay.id).toBe(document.id);
  const listed = await (await api.send("/api/patient-documents?patientId=" + patient.id)).json();
  expect(listed.patientDocuments).toHaveLength(1);
  expect(listed.patientDocuments[0].contentBase64).toBe("");
  const fetched = Schema.decodeUnknownSync(patientDocumentOutputSchema)(
    await (await api.send("/api/patient-documents/" + document.id)).json(),
  ).patientDocument;
  expect(Buffer.from(fetched.contentBase64, "base64")).toEqual(content);
  expect(
    (
      await api.send("/api/patient-documents", "POST", {
        ...docInput,
        requestId: crypto.randomUUID(),
        mimeType: "text/html",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api.send("/api/prescriptions", "POST", {
        patientId: patient.id,
        notes: "x".repeat(70000),
      })
    ).status,
  ).toBe(413);
  expect(
    (await api.send("/api/document-reviews/prepare", "POST", { oversized: "x".repeat(70000) }))
      .status,
  ).toBe(413);

  const unlinkedRes = await api.send("/api/appointments", "POST", {
    requestId: crypto.randomUUID(),
    patientId: null,
    patientName: "Paciente sem vínculo",
    startsAt: "2026-11-10T13:00:00.000Z",
    reason: "Encaixe",
  });
  expect(unlinkedRes.status).toBe(201);
  const unlinked = Schema.decodeUnknownSync(appointmentOutputSchema)(
    await unlinkedRes.json(),
  ).appointment;
  const email = "agenda-filter-professional@example.invalid";
  const professionalResponse = await api.send("/api/users", "POST", {
    name: "Outro profissional sintético",
    email,
    password: "SYNTHETIC_AGENDA_FILTER_PASSWORD_71",
    role: "clinician",
  });
  expect(professionalResponse.status).toBe(201);
  const professional = Schema.decodeUnknownSync(userListOutputSchema)(
    await professionalResponse.json(),
  ).users.find((user) => user.email === email);
  if (!professional) throw new Error("Profissional sintético ausente.");
  expect(
    (
      await api.send("/api/appointments", "POST", {
        requestId: crypto.randomUUID(),
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: "2026-11-12T15:00:00.000Z",
        clinicianUserId: professional.id,
        reason: "Retorno intermediário",
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await api.send("/api/appointments", "POST", {
        requestId: crypto.randomUUID(),
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: "2026-11-20T10:00:00.000Z",
        reason: "Retorno futuro",
      })
    ).status,
  ).toBe(201);

  const rangeList = Schema.decodeUnknownSync(appointmentListOutputSchema)(
    await (await api.send("/api/appointments?from=2026-11-10&to=2026-11-12")).json(),
  );
  expect(rangeList.total).toBe(2);
  expect(rangeList.appointments.map((item) => item.startsAt)).toEqual([
    "2026-11-10T13:00:00.000Z",
    "2026-11-12T15:00:00.000Z",
  ]);
  const clinicianPage = Schema.decodeUnknownSync(appointmentListOutputSchema)(
    await (
      await api.send("/api/appointments?clinicianUserId=" + professional.id + "&limit=1")
    ).json(),
  );
  expect(clinicianPage.total).toBe(1);
  expect(clinicianPage.appointments.map(({ startsAt }) => startsAt)).toEqual([
    "2026-11-12T15:00:00.000Z",
  ]);
  const upcomingList = Schema.decodeUnknownSync(appointmentListOutputSchema)(
    await (await api.send("/api/appointments?from=2026-11-12")).json(),
  );
  expect(upcomingList.total).toBe(2);
  expect(upcomingList.appointments.map((item) => item.startsAt)).toEqual([
    "2026-11-12T15:00:00.000Z",
    "2026-11-20T10:00:00.000Z",
  ]);
  const linkedRes = await api.send("/api/appointments/" + unlinked.id, "PATCH", {
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: "2026-11-15T14:00:00.000Z",
    durationMinutes: 45,
    reason: "Retorno remarcado",
  });
  expect(linkedRes.status).toBe(200);
  const linked = Schema.decodeUnknownSync(appointmentOutputSchema)(
    await linkedRes.json(),
  ).appointment;
  expect(linked.patientId).toBe(patient.id);
  expect(linked.durationMinutes).toBe(45);
  const dayList = Schema.decodeUnknownSync(appointmentListOutputSchema)(
    await (await api.send("/api/appointments?date=2026-11-15")).json(),
  );
  expect(dayList.total).toBe(1);
  expect(dayList.appointments[0]?.id).toBe(unlinked.id);
  expect(dayList.appointments[0]?.patientId).toBe(patient.id);

  const late = await api.send("/api/appointments", "POST", {
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: "2026-11-16T01:30:00.000Z",
  });
  expect(late.status).toBe(201);
  const { appointment: lateAppointment } = Schema.decodeUnknownSync(appointmentOutputSchema)(
    await late.json(),
  );
  const window = "?startsFrom=2026-11-15T03:00:00Z&startsBefore=2026-11-16T03:00:00Z";
  const localAgenda = Schema.decodeUnknownSync(appointmentListOutputSchema)(
    await (await api.send("/api/appointments" + window)).json(),
  );
  const localDashboard = Schema.decodeUnknownSync(dashboardOutputSchema)(
    await (await api.send("/api/dashboard" + window)).json(),
  );
  expect(localAgenda.appointments.map(({ id }) => id)).toEqual([unlinked.id, lateAppointment.id]);
  const calendarPage = (suffix: string) => api.send("/api/appointments" + window + suffix);
  for (const [suffix, ids] of [
    ["&limit=1", [unlinked.id]],
    ["&limit=1&windowLimit=500", [unlinked.id, lateAppointment.id]],
    ["&limit=1&windowLimit=500&offset=1", [lateAppointment.id]],
  ] as const) {
    const page = Schema.decodeUnknownSync(appointmentListOutputSchema)(
      await (await calendarPage(suffix)).json(),
    );
    expect(page.total).toBe(2);
    expect(page.appointments.map(({ id }) => id)).toEqual([...ids]);
  }
  expect((await calendarPage("&windowLimit=501")).status).toBe(400);
  expect((await api.send("/api/appointments?windowLimit=500")).status).toBe(400);
  expect(
    (
      await api.send(
        "/api/appointments?startsFrom=2026-01-01T00:00:00Z&startsBefore=2026-12-31T00:00:00Z&windowLimit=500",
      )
    ).status,
  ).toBe(400);
  expect(await (await api.send("/api/dashboard" + window + "&view=queue")).json()).toEqual({
    todayAppointments: localDashboard.todayAppointments,
    ...(localDashboard.worklist && { worklist: localDashboard.worklist }),
  });
  expect((await api.send("/api/dashboard?view=queue&startsFrom=2026-11-15T03:00:00Z")).status).toBe(
    400,
  );
  expect(localDashboard.todayAppointments).toEqual(localAgenda.appointments);
  expect(localDashboard.stats).toMatchObject({
    totalPrescriptions: 1,
    totalExamRequests: 1,
    totalMedicalCertificates: 1,
  });

  for (const name of readdirSync(api.directory)) {
    const bytes = readFileSync(join(api.directory, name));
    for (const sentinel of [
      nativeSyntheticPassphrase,
      "SYNTHETIC_ASSESSMENT_çã",
      medicalCertificate.body,
      "SYNTHETIC_ATTACHMENT_PAYLOAD",
      patient.fullName,
    ]) {
      expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
      expect(bytes.includes(Buffer.from(sentinel, "utf16le"))).toBe(false);
    }
  }
}, 20000);

test("starting or reopening respects the active appointment and returns the rendered existing encounter", async () => {
  const api = await ready();
  const patient = await api.patient();
  const start = (appointmentId?: string) =>
    api.send("/api/consultations/start", "POST", { patientId: patient.id, appointmentId });
  const appointment = async (startsAt: string) => {
    const response = await api.send("/api/appointments", "POST", {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt,
    });
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(appointmentOutputSchema)(await response.json()).appointment;
  };
  const now = Date.now();
  const a = await appointment(new Date(now).toISOString());
  const b = await appointment(new Date(now + 2 * 60 * 60 * 1000).toISOString());
  const first = await readConsultation(await start(a.id));
  const endpoint = "/api/consultations/" + first.id;
  const updated = await readConsultation(
    await api.send(endpoint, "PATCH", {
      expectedUpdatedAt: first.updatedAt,
      assessment: "Síntese",
      plan: "Plano",
      reasonForEncounter: "Sintético",
      richTextContentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Evolução sintética" }] }],
      },
    }),
  );
  for (const value of [undefined, a.id]) {
    const existing = await readConsultation(await start(value));
    expect(existing.id).toBe(first.id);
    expect(existing.renderedHtml).toBe(updated.renderedHtml);
    expect(existing.renderedHtml).toContain("Evolução sintética");
  }
  expect((await start(b.id)).status).toBe(409);
  const completed = await readConsultation(
    await api.send(endpoint + "/complete", "POST", { expectedUpdatedAt: updated.updatedAt }),
  );
  expect(completed.status).toBe("completed");
  expect((await start(b.id)).status).toBe(201);
  expect(
    (
      await api.send(endpoint + "/reopen", "POST", {
        expectedUpdatedAt: completed.updatedAt,
        reason: "Reavaliação sintética",
      })
    ).status,
  ).toBe(409);
});

test("native clinical HTTP enforces cross-patient linkage, rejects invalid inputs and corrects lab results with revisions", async () => {
  const api = await ready(),
    patient = await api.patient(),
    foreign = await api.patient("52998224725");
  const encounter = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (await api.send("/api/consultations/start", "POST", { patientId: foreign.id })).json(),
  ).consultation;
  const foreignScope = {
    kind: "active" as const,
    patientId: patient.id,
    consultationId: encounter.id,
    expectedEncounterUpdatedAt: encounter.updatedAt,
    expectedDraftRevision: null,
  };
  const contents = [
    syntheticPrescriptionContent({ medications: [medication] }),
    syntheticExamRequestContent({ requestedExams: ["Teste"], clinicalIndication: "Teste" }),
    syntheticCertificateContent({
      certificateType: "attendance",
      body: "",
      startDate: null,
      durationDays: null,
      outsideEncounterReason: null,
      purpose: { kind: "attendance", attendanceDate: "2026-11-01", startTime: null, endTime: null },
    }),
  ];
  const responses = await Promise.all(
    contents.map((content) =>
      api.send("/api/document-reviews/prepare", "POST", {
        target: { operation: "create" },
        editorScope: foreignScope,
        mode: "clinical_record",
        content,
      }),
    ),
  );
  expect(responses.map((response) => response.status)).toEqual([409, 409, 409]);
  expect(
    (
      await api.send("/api/vital-signs", "POST", {
        patientId: patient.id,
        consultationId: encounter.id,
        notes: "Teste",
      })
    ).status,
  ).toBe(409);
  const outsideScope = { kind: "outside" as const, patientId: patient.id, consultationId: null };
  expect(
    (
      await api.send("/api/document-reviews/prepare", "POST", {
        target: { operation: "create" },
        editorScope: outsideScope,
        mode: "clinical_record",
        content: syntheticExamRequestContent({
          requestedExams: ["Teste"],
          clinicalIndication: "Teste",
        }),
      })
    ).status,
  ).toBe(400);
  const incompleteCertificate = await prepareSyntheticDocument(api.send, {
    target: { operation: "create" },
    editorScope: outsideScope,
    mode: "clinical_record",
    content: syntheticCertificateContent({
      certificateType: "medical_leave",
      body: "",
      startDate: null,
      durationDays: null,
      outsideEncounterReason: "Motivo sintético",
      purpose: {
        kind: "medical_leave",
        startDate: null,
        durationDays: null,
        diagnosisDisclosure: { kind: "absent" },
      },
    }),
  });
  expect(incompleteCertificate.status).toBe("blocked");
  expect(incompleteCertificate.reviewId).toBeNull();
  expect((await api.send("/api/appointments?limit=1&limit=2")).status).toBe(400);
  expect(
    (
      await api.send("/api/consultations/" + encounter.id + "/form-drafts/unknown", "PATCH", {
        expectedRevision: null,
        payload: {},
      })
    ).status,
  ).toBe(400);
  expect((await api.send("/api/appointments", "POST", {})).status).toBe(400);

  const summaryPath = "/api/patients/" + patient.id + "/clinical-summary";
  const { clinicalSummary: initial } = Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(
    await (await api.send(summaryPath)).json(),
  );
  const summaryUpdate = await api.send(summaryPath, "PATCH", {
    expectedUpdatedAt: initial.updatedAt,
    allergies: "Alergia sintética registrada",
  });
  expect(summaryUpdate.status).toBe(200);
  const { clinicalSummary: updatedSummary } = Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(
    await summaryUpdate.json(),
  );
  expect(
    (
      await api.send(summaryPath, "PATCH", {
        expectedUpdatedAt: initial.updatedAt,
        relevantHistory: "Histórico de uma aba desatualizada",
      })
    ).status,
  ).toBe(409);
  const clinicalSummary = Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(
    await (
      await api.send(summaryPath, "PATCH", {
        expectedUpdatedAt: updatedSummary.updatedAt,
        relevantHistory: "Histórico sintético confirmado",
      })
    ).json(),
  ).clinicalSummary;
  expect(clinicalSummary.allergies).toBe("Alergia sintética registrada");
  expect(clinicalSummary.relevantHistory).toBe("Histórico sintético confirmado");

  const created = await api.send("/api/patients/" + patient.id + "/labs", "POST", {
    requestId: crypto.randomUUID(),
    analyte: "creatinine",
    value: 1.4,
    unit: "mg/dL",
    measuredAt: "2026-11-05T10:00:45.000Z",
  });
  expect(created.status).toBe(201);
  const lab = Schema.decodeUnknownSync(VersionedEncounterLabResult)(await created.json());
  expect(
    (
      await api.send("/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
        expectedRevision: lab.revision,
        expectedSourceHead: lab.sourceHead,
        reason: "Sem campos",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api.send("/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
        expectedRevision: lab.revision,
        expectedSourceHead: lab.sourceHead,
        value: 1.8,
        reason: "ok",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api.send("/api/patients/" + foreign.id + "/labs/" + lab.id, "PATCH", {
        expectedRevision: lab.revision,
        expectedSourceHead: lab.sourceHead,
        value: 1.8,
        reason: "Tentativa em outro paciente",
      })
    ).status,
  ).toBe(409);

  const patchBody = {
    requestId: crypto.randomUUID(),
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    value: 1.8,
    reason: "Retificação conforme laudo oficial",
  };
  const corrected = await api.send(
    "/api/patients/" + patient.id + "/labs/" + lab.id,
    "PATCH",
    patchBody,
  );
  expect(corrected.status).toBe(200);
  const updatedLab = Schema.decodeUnknownSync(VersionedEncounterLabResult)(await corrected.json());
  expect(updatedLab.value).toBe(1.8);
  expect(updatedLab.id).toBe(lab.id);
  expect(updatedLab.measuredAt).toBe(lab.measuredAt);
  expect(updatedLab.revision).toBe(2);
  expect(
    (
      await api.send("/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
        ...patchBody,
        requestId: crypto.randomUUID(),
        measuredAt: "2026-11-05T10:00:30.000Z",
      })
    ).status,
  ).toBe(409);

  const replay = await api.send(
    "/api/patients/" + patient.id + "/labs/" + lab.id,
    "PATCH",
    patchBody,
  );
  expect(replay.status).toBe(200);
  expect(Schema.decodeUnknownSync(VersionedEncounterLabResult)(await replay.json())).toEqual(
    updatedLab,
  );
  expect(
    (
      await api.send("/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
        ...patchBody,
        value: 2.1,
      })
    ).status,
  ).toBe(409);

  const longitudinal = Schema.decodeUnknownSync(PatientLongitudinalContext)(
    await (await api.send("/api/patients/" + patient.id + "/longitudinal")).json(),
  );
  expect(longitudinal.labs).toHaveLength(1);
  expect(longitudinal.latestCreatinine?.value).toBe(1.8);

  const revisions = Schema.decodeUnknownSync(clinicalRevisionListOutputSchema)(
    await (await api.send("/api/revisions?entityType=labResult&entityId=" + lab.id)).json(),
  ).revisions;
  expect(revisions).toHaveLength(2);
  expect(revisions[0]?.previousSnapshot).toBe(null);
  expect(revisions[0]?.nextSnapshot).toMatchObject({ analyte: "creatinine", value: 1.4 });
  expect(revisions[1]?.previousSnapshot).toMatchObject({ analyte: "creatinine", value: 1.4 });
  expect(revisions[1]?.nextSnapshot).toMatchObject({ analyte: "creatinine", value: 1.8 });
  expect(revisions[1]?.reason).toBe("Retificação conforme laudo oficial");

  const auditEvents = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (await api.send("/api/audit-events?patientId=" + patient.id)).json(),
  ).auditEvents;
  expect(
    auditEvents.some(
      (event) =>
        event.entityType === "labResult" &&
        event.entityId === lab.id &&
        event.type === "LabResultCorrected.v1",
    ),
  ).toBe(true);

  const labs = `/api/patients/${patient.id}/labs`;
  const conflicting = await api.send(labs, "POST", {
    analyte: "creatinine",
    value: 4.2,
    unit: "mg/dL",
    measuredAt: updatedLab.measuredAt,
  });
  expect(conflicting.status).toBe(201);
  const unresolved = Schema.decodeUnknownSync(PatientLongitudinalContext)(
    await (await api.send(`/api/patients/${patient.id}/longitudinal`)).json(),
  );
  expect(unresolved.labs).toHaveLength(2);
  expect(unresolved.latestCreatinine).toBeNull();
}, 20000);

test("preview and issuance enforce blocking interactions after medication reconciliation changes", async () => {
  const api = await ready();
  const patient = await api.patient();
  const input: PrepareDocumentReview = {
    target: { operation: "create" },
    editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
    mode: "clinical_record",
    content: syntheticPrescriptionContent({
      outsideEncounterReason: "Revisão fora do atendimento",
      medications: [{ ...medication, medicationName: "tadalafila" }],
    }),
  };
  const initial = requireReviewableDocument(await prepareSyntheticDocument(api.send, input));
  const ack = (review: typeof initial) => ({
    acknowledged: true as const,
    reviewedWarnings: syntheticReviewWarnings(review),
    reason: "Justificativa sintética",
  });
  const original = await confirmSyntheticDocument(api.send, initial, {
    requestId: crypto.randomUUID(),
    warningOverride: ack(initial),
  });
  if (original.kind !== "prescription") throw new Error("Expected prescription.");
  const issued = original.entity;
  const stale = requireReviewableDocument(await prepareSyntheticDocument(api.send, input));
  const amendInput: PrepareDocumentReview = {
    ...input,
    target: {
      operation: "amend",
      id: issued.id,
      expectedUpdatedAt: issued.updatedAt,
      expectedSourceHead: original.sourceHead,
    },
    content: syntheticPrescriptionContent({
      outsideEncounterReason: "Revisão fora do atendimento",
      medications: [{ ...medication, medicationName: "tadalafila" }],
      notes: "Nova revisão",
    }),
  };
  const staleAmend = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, amendInput),
  );
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "medication",
        label: "Tridil",
      })
    ).status,
  ).toBe(201);
  const preview = await prepareSyntheticDocument(api.send, input);
  expect(preview.status).toBe("blocked");
  expect(preview.issues).toContainEqual(
    expect.objectContaining({
      code: "nitrate_pde5",
      severity: "blocking",
      reference: expect.any(String),
    }),
  );
  expect((await prepareSyntheticDocument(api.send, amendInput)).status).toBe("blocked");
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, stale, {
        requestId: crypto.randomUUID(),
        warningOverride: ack(stale),
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, staleAmend, {
        requestId: crypto.randomUUID(),
        warningOverride: ack(staleAmend),
        amendmentReason: "Revisão sintética",
      })
    ).status,
  ).toBe(409);
  const stored = await api.send("/api/prescriptions/" + issued.id);
  expect(await stored.json()).toMatchObject({ prescription: { updatedAt: issued.updatedAt } });
});

test("a narrative is not an allergy; explicit reconciliation binds exactly the clinical inputs viewed, including after ABA edits", async () => {
  const api = await ready();
  const { id } = await api.patient();
  const patient = "/api/patients/" + id;
  const snapshot = async () =>
    Schema.decodeUnknownSync(patientSafetyListOutputSchema)(
      await (await api.send(patient + "/safety")).json(),
    );
  const allergy = async () => {
    const review = (await snapshot()).reviews.find((item) => item.category === "allergy");
    if (!review) throw Error("Missing allergy state");
    return review;
  };
  const saveText = async (fields: Record<string, string>) => {
    const { clinicalSummary } = Schema.decodeUnknownSync(clinicalSummaryOutputSchema)(
      await (await api.send(patient + "/clinical-summary")).json(),
    );
    const result = await api.send(patient + "/clinical-summary", "PATCH", {
      expectedUpdatedAt: clinicalSummary.updatedAt,
      ...fields,
    });
    expect(result.status).toBe(200);
  };
  const input: PrepareDocumentReview = {
    target: { operation: "create" },
    editorScope: { kind: "outside", patientId: id, consultationId: null },
    mode: "clinical_record",
    content: syntheticPrescriptionContent({
      outsideEncounterReason: "Atendimento sintético",
      medications: manualFollowup.medications,
    }),
  };
  const preview = () => prepareSyntheticDocument(api.send, input);
  expect((await allergy()).state).toBe("unknown");
  const initial = requireReviewableDocument(await preview());
  const original = await confirmSyntheticDocument(api.send, initial, {
    requestId: crypto.randomUUID(),
    warningOverride: {
      acknowledged: true,
      reviewedWarnings: syntheticReviewWarnings(initial),
      reason: "Conferência sintética da situação desconhecida",
    },
  });
  if (original.kind !== "prescription") throw new Error("Expected prescription.");
  const prescription = original.entity;
  const stale = requireReviewableDocument(await preview());
  await saveText({ allergies: manualFollowup.narrativeOnly });
  const before = await allergy();
  expect(before.state).toBe("needs_review");
  const blocked = await preview();
  expect(blocked.status).toBe("blocked");
  expect(blocked.issues).toContainEqual(
    expect.objectContaining({ code: "safety_reconciliation", severity: "blocking" }),
  );
  expect(blocked.issues).not.toContainEqual(expect.objectContaining({ code: "allergy" }));
  expect(
    (
      await confirmSyntheticDocumentResponse(api.send, stale, {
        requestId: crypto.randomUUID(),
        warningOverride: {
          acknowledged: true,
          reviewedWarnings: syntheticReviewWarnings(stale),
          reason: "Conferência sintética da situação anterior",
        },
      })
    ).status,
  ).toBe(409);
  const amendment = await prepareSyntheticDocument(api.send, {
    ...input,
    target: {
      operation: "amend",
      id: prescription.id,
      expectedUpdatedAt: prescription.updatedAt,
      expectedSourceHead: original.sourceHead,
    },
    content: syntheticPrescriptionContent({
      outsideEncounterReason: "Atendimento sintético",
      medications: manualFollowup.medications,
      notes: "Novo texto sintético",
    }),
  });
  expect(amendment.status).toBe("blocked");
  const confirm = (expectedRevision: string, requestId: string, disposition = "none_known") =>
    api.send(patient + "/safety/review", "POST", {
      category: "allergy",
      expectedRevision,
      requestId,
      disposition,
    });
  await saveText({ allergies: manualFollowup.negatedNarrative });
  expect((await confirm(before.revision, crypto.randomUUID())).status).toBe(409);
  const negated = await allergy();
  expect(negated.state).toBe("needs_review");
  expect(negated.hasActive).toBe(false);
  expect((await snapshot()).entries).toEqual([]);
  const key = crypto.randomUUID();
  const reviewed = await confirm(negated.revision, key);
  expect(reviewed.status).toBe(200);
  const repeated = await confirm(negated.revision, key);
  expect(await repeated.json()).toEqual(await reviewed.json());
  expect((await confirm(negated.revision, key, "active_list")).status).toBe(409);
  expect((await allergy()).state).toBe("none_known");
  expect((await snapshot()).reviews.find((r) => r.category === "medication")?.state).toBe(
    "unknown",
  );
  await saveText({ importantNotes: "Nota não altera as listas." });
  expect((await allergy()).state).toBe("none_known");
  expect((await preview()).status).toBe("reviewable");
  await saveText({ allergies: manualFollowup.narrativeOnly });
  await saveText({ allergies: manualFollowup.negatedNarrative });
  expect((await allergy()).state).toBe("needs_review");
  expect((await confirm(negated.revision, crypto.randomUUID())).status).toBe(409);
  const active = await api.send("/api/patient-safety", "POST", {
    ...manualFollowup.allergy,
    patientId: id,
  });
  expect(active.status).toBe(201);
  const updated = await allergy();
  expect((await confirm(updated.revision, crypto.randomUUID())).status).toBe(409);
  expect((await confirm(updated.revision, crypto.randomUUID(), "active_list")).status).toBe(200);
  expect((await allergy()).state).toBe("active_list");
  const after = await preview();
  expect(after.issues).toContainEqual(
    expect.objectContaining({ code: "allergy", severity: "blocking" }),
  );
  expect(after.issues).not.toContainEqual(
    expect.objectContaining({ code: "safety_reconciliation" }),
  );
  const originalRecord = await api.send("/api/prescriptions/" + prescription.id);
  expect(
    Schema.decodeUnknownSync(prescriptionOutputSchema)(await originalRecord.json()).prescription,
  ).toEqual(prescription);
}, 30000);

test("manual laboratory records preserve exact points, detection limits and date-only collections across retries and corrections", async () => {
  const api = await ready(),
    patient = await api.patient();
  const path = "/api/patients/" + patient.id + "/labs";
  const intent = {
    requestId: crypto.randomUUID(),
    analyte: "Sódio",
    value: { kind: "censored", operator: "<", threshold: 5 },
    unit: "mmol/l",
    measuredAt: "2025-03-01",
  };
  const send = async (data: object) => {
    const response = await api.send(path, "POST", data);
    expect(response.status, await response.clone().text()).toBe(201);
    return Schema.decodeUnknownSync(VersionedEncounterLabResult)(await response.json());
  };
  const old = await send(intent);
  expect(old).toMatchObject({
    analyte: "sodium",
    value: intent.value,
    unit: "mmol/L",
    measuredAt: "2025-03-01",
  });
  expect(old.sourceHead).toHaveLength(43);
  const corrected = {
    requestId: crypto.randomUUID(),
    expectedRevision: old.revision,
    expectedSourceHead: old.sourceHead,
    value: 0,
    reason: "Valor exato confirmado no laudo sintético",
  };
  const endpoint = path + "/" + old.id;
  expect(
    (await api.send(endpoint, "PATCH", { ...corrected, expectedSourceHead: undefined })).status,
  ).toBe(409);
  expect(
    (await api.send(endpoint, "PATCH", { ...corrected, expectedSourceHead: "x".repeat(43) }))
      .status,
  ).toBe(409);
  const response = await api.send(endpoint, "PATCH", corrected);
  expect(response.status).toBe(200);
  const next = Schema.decodeUnknownSync(VersionedEncounterLabResult)(await response.json());
  expect(next).toMatchObject({ id: old.id, value: 0, revision: 2, measuredAt: "2025-03-01" });
  expect(next.sourceHead).not.toBe(old.sourceHead);
  expect(await send(intent)).toEqual(old);
  const qualitative = await send({
    ...intent,
    requestId: crypto.randomUUID(),
    analyte: "Sorologia sintética",
    unit: null,
    value: { kind: "qualitative", text: "Não reagente" },
  });
  expect(qualitative.unit).toBe(null);
  expect(qualitative.value).toEqual({ kind: "qualitative", text: "Não reagente" });
  expect(
    (
      await send({
        ...intent,
        requestId: crypto.randomUUID(),
        analyte: "RNI",
        unit: null,
        value: 1,
      })
    ).analyte,
  ).toBe("inr");
  for (const invalid of [
    { unit: null },
    { unit: "mg/dL" },
    { value: { kind: "qualitative", text: "<5" } },
    { measuredAt: "2099-01-01" },
    { measuredAt: "2025-02-30" },
  ]) {
    expect(
      (await api.send(path, "POST", { ...intent, requestId: crypto.randomUUID(), ...invalid }))
        .status,
    ).toBe(400);
  }
  expect((await api.send(path, "POST", { ...intent, value: 5 })).status).toBe(409);
}, 20000);
