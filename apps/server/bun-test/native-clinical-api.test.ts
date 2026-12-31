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
import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { readFileSync } from "node:fs";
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
import {
  readJson,
  assertNoPlaintextSentinels,
  createNativeHttpFixture,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";

const readConsultation = async (response: Response) =>
  (await readJson(consultationOutputSchema, response)).consultation;

const medication = {
  medicationName: "Ibuprofeno",
  dosage: "dose sintética",
  route: "oral",
  frequency: "frequência sintética",
  duration: "período sintético",
  quantity: "quantidade sintética",
};

test("encounter AI choice is encrypted, revisioned and does not stop manual care", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
  const initial = await api.startConsultation({ patientId: patient.id });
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
  const { consultation: informedRecord } = await readJson(
    consultationOutputSchema,
    patch(manual.updatedAt, {
      aiPreference: "informed",
      aiDecisionSupportNote: "SYNTHETIC_AI_SUPPORT_NOTE",
    }),
    200,
  );
  const { consultation: declinedRecord } = await readJson(
    consultationOutputSchema,
    patch(informedRecord.updatedAt, { aiPreference: "declined" }),
    200,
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
  const { consultation: reviewed } = await readJson(consultationOutputSchema, saved);
  const completed = await api.send(endpoint + "/complete", "POST", {
    expectedUpdatedAt: reviewed.updatedAt,
  });
  expect(completed.status).toBe(200);
  const { consultation: persisted } = await readJson(
    consultationOutputSchema,
    await api.send(endpoint),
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
  await api.expectStatus(400, endpoint + "/reopen", "POST", { reason: reopenInput.reason });
  const reopened = await readConsultation(
    await api.send(endpoint + "/reopen", "POST", reopenInput),
  );
  expect(reopened.status).toBe("in_progress");
  expect(reopened.aiPreference).toBe("declined");
  expect(reopened.aiPreferenceRecordedAt).toBe(declinedRecord.aiPreferenceRecordedAt);
  expect(reopened.aiPreferenceRecordedByUserId).toBe(declinedRecord.aiPreferenceRecordedByUserId);
  await expectNoEncounterAi();
  await api.expectStatus(409, endpoint + "/reopen", "POST", reopenInput);
  const { cookie: otherSession } = await api.createUserSession("clinician", {
    name: "Clínico sintético de revisão",
    email: "reopen-review@example.invalid",
    password: "SYNTHETIC_REOPEN_REVIEW_PASSWORD",
  });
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
  await api.expectStatus(409, endpoint + "/reopen", "POST", reopenInput);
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
  await using api = await createNativeHttpFixture();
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
  await api.expectStatus(401, receiptPath, "POST", input, "");
  await api.expectStatus(400, receiptPath, "POST", { ...input, sizeBytes: payload.length + 1 });
  const response = await api.send(receiptPath, "POST", input);
  expect(response.status).toBe(201);
  const body: unknown = await response.json();
  const { patientDocument } = Schema.decodeUnknownSync(patientDocumentReceiptOutputSchema)(body);
  expect(body).toEqual({ patientDocument: { id: patientDocument.id, sizeBytes: payload.length } });

  const filePath = path + "/" + patientDocument.id + "/file";
  await api.expectStatus(401, filePath, "GET", undefined, "");
  const download = await api.send(filePath);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-type")).toBe("application/octet-stream");
  expect(download.headers.get("cache-control")).toBe("no-store");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(payload);
  await api.expectStatus(409, filePath + "?sha256=" + "0".repeat(64));

  const full = await api.read(patientDocumentOutputSchema, 201, path, "POST", input);
  expect(full.patientDocument.id).toBe(patientDocument.id);
  expect(full.patientDocument.contentBase64).toBe(input.contentBase64);
  expect(await (await api.send(receiptPath, "POST", input)).json()).toEqual(body);
  await api.expectStatus(409, receiptPath, "POST", { ...input, title: "Outro" });
  const listing = await (await api.send(path + "?patientId=" + patient.id)).json();
  expect(listing.patientDocuments).toHaveLength(1);
}, 20_000);

test("a recording-consent receipt still requires the linked encounter and a PDF header", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
  const consultation = await api.startConsultation({ patientId: patient.id });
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
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
  const appointment = (
    await api.read(appointmentOutputSchema, 201, "/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2026-11-01T12:00:00.000Z",
      reason: "Motivo sintético",
    })
  ).appointment;
  const encounter = await api.startConsultation({
    patientId: patient.id,
    appointmentId: appointment.id,
  });
  const { draft } = await api.read(
    clinicalFormDraftOutputSchema,
    200,
    "/api/consultations/" + encounter.id + "/form-drafts/prescription",
    "PATCH",
    {
      expectedRevision: null,
      payload: { medication: "SYNTHETIC_RESTORABLE_DRAFT" },
    },
  );
  if (!draft) throw new Error("Expected prescription draft");
  await api.expectStatus(201, "/api/patient-safety", "POST", {
    patientId: patient.id,
    category: "medication",
    label: "Losartana",
  });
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
  await api.expectStatus(409, "/api/prescriptions", "POST", {
    patientId: patient.id,
    consultationId: encounter.id,
    medications: [medication],
  });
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
  await api.expectStatus(200, "/api/patient-safety/" + allergy.id, "PATCH", {
    expectedUpdatedAt: allergy.updatedAt,
    requestId: crypto.randomUUID(),
    status: "resolved",
    statusChangeReason: "Correção sintética do registro",
  });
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
  await api.expectStatus(409, prescriptionPath, "PATCH", { expectedUpdatedAt: reviewed.updatedAt });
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
      await api.expectStatus(409, entry.path, "PATCH", { expectedUpdatedAt: entry.updatedAt });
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
  const { consultation: savedEncounter } = await api.read(
    consultationOutputSchema,
    200,
    "/api/consultations/" + encounter.id,
    "PATCH",
    {
      expectedUpdatedAt: encounter.updatedAt,
      assessment: "SYNTHETIC_ASSESSMENT_çã",
      plan: "SYNTHETIC_PLAN_çã",
    },
  );
  const completePath = "/api/consultations/" + encounter.id + "/complete";
  await api.expectStatus(409, completePath, "POST", { expectedUpdatedAt: encounter.updatedAt });
  const completed = (
    await api.read(consultationOutputSchema, 200, completePath, "POST", {
      expectedUpdatedAt: savedEncounter.updatedAt,
    })
  ).consultation;
  await api.expectStatus(200, completePath, "POST", {
    expectedUpdatedAt: savedEncounter.updatedAt,
  });
  await Promise.all(
    [{ assessment: "", plan: "" }, { richTextContentJson: { type: "doc", content: [] } }].map(
      async (changes) => {
        await api.expectStatus(409, "/api/consultations/" + encounter.id, "PATCH", {
          ...changes,
          expectedUpdatedAt: completed.updatedAt,
        });
      },
    ),
  );
  const history = (
    await readJson(
      clinicalRevisionListOutputSchema,
      await api.send("/api/revisions?entityType=consultation&entityId=" + encounter.id),
    )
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
  const amendedEncounter = (
    await api.read(consultationOutputSchema, 200, consultationPath, "PATCH", {
      assessment: "Avaliação corrigida",
      expectedUpdatedAt: reopenedEncounter.updatedAt,
    })
  ).consultation;
  await api.expectStatus(200, completePath, "POST", {
    expectedUpdatedAt: amendedEncounter.updatedAt,
  });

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
  const document = (
    await api.read(patientDocumentOutputSchema, 201, "/api/patient-documents", "POST", docInput)
  ).patientDocument;
  expect(document.contentBase64).toBe(docInput.contentBase64);
  const replay = (
    await readJson(
      patientDocumentOutputSchema,
      await api.send("/api/patient-documents", "POST", docInput),
    )
  ).patientDocument;
  expect(replay.id).toBe(document.id);
  const listed = await (await api.send("/api/patient-documents?patientId=" + patient.id)).json();
  expect(listed.patientDocuments).toHaveLength(1);
  expect(listed.patientDocuments[0].contentBase64).toBe("");
  const fetched = (
    await readJson(
      patientDocumentOutputSchema,
      await api.send("/api/patient-documents/" + document.id),
    )
  ).patientDocument;
  expect(Buffer.from(fetched.contentBase64, "base64")).toEqual(content);
  await api.expectStatus(400, "/api/patient-documents", "POST", {
    ...docInput,
    requestId: crypto.randomUUID(),
    mimeType: "text/html",
  });
  await api.expectStatus(413, "/api/prescriptions", "POST", {
    patientId: patient.id,
    notes: "x".repeat(70000),
  });
  await api.expectStatus(413, "/api/document-reviews/prepare", "POST", {
    oversized: "x".repeat(70000),
  });

  const unlinked = (
    await api.read(appointmentOutputSchema, 201, "/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: null,
      patientName: "Paciente sem vínculo",
      startsAt: "2026-11-10T13:00:00.000Z",
      reason: "Encaixe",
    })
  ).appointment;
  const email = "agenda-filter-professional@example.invalid";
  const professional = (
    await api.read(userListOutputSchema, 201, "/api/users", "POST", {
      name: "Outro profissional sintético",
      email,
      password: "SYNTHETIC_AGENDA_FILTER_PASSWORD_71",
      role: "clinician",
    })
  ).users.find((user) => user.email === email);
  if (!professional) throw new Error("Profissional sintético ausente.");
  await api.expectStatus(201, "/api/appointments", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: "2026-11-12T15:00:00.000Z",
    clinicianUserId: professional.id,
    reason: "Retorno intermediário",
  });
  await api.expectStatus(201, "/api/appointments", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: "2026-11-20T10:00:00.000Z",
    reason: "Retorno futuro",
  });

  const rangeList = await readJson(
    appointmentListOutputSchema,
    await api.send("/api/appointments?from=2026-11-10&to=2026-11-12"),
  );
  expect(rangeList.total).toBe(2);
  expect(rangeList.appointments.map((item) => item.startsAt)).toEqual([
    "2026-11-10T13:00:00.000Z",
    "2026-11-12T15:00:00.000Z",
  ]);
  const clinicianPage = await readJson(
    appointmentListOutputSchema,
    await api.send("/api/appointments?clinicianUserId=" + professional.id + "&limit=1"),
  );
  expect(clinicianPage.total).toBe(1);
  expect(clinicianPage.appointments.map(({ startsAt }) => startsAt)).toEqual([
    "2026-11-12T15:00:00.000Z",
  ]);
  const upcomingList = await readJson(
    appointmentListOutputSchema,
    await api.send("/api/appointments?from=2026-11-12"),
  );
  expect(upcomingList.total).toBe(2);
  expect(upcomingList.appointments.map((item) => item.startsAt)).toEqual([
    "2026-11-12T15:00:00.000Z",
    "2026-11-20T10:00:00.000Z",
  ]);
  const linked = (
    await api.read(appointmentOutputSchema, 200, "/api/appointments/" + unlinked.id, "PATCH", {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2026-11-15T14:00:00.000Z",
      durationMinutes: 45,
      reason: "Retorno remarcado",
    })
  ).appointment;
  expect(linked.patientId).toBe(patient.id);
  expect(linked.durationMinutes).toBe(45);
  const dayList = await readJson(
    appointmentListOutputSchema,
    await api.send("/api/appointments?date=2026-11-15"),
  );
  expect(dayList.total).toBe(1);
  expect(dayList.appointments[0]?.id).toBe(unlinked.id);
  expect(dayList.appointments[0]?.patientId).toBe(patient.id);

  const { appointment: lateAppointment } = await api.read(
    appointmentOutputSchema,
    201,
    "/api/appointments",
    "POST",
    {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: "2026-11-16T01:30:00.000Z",
    },
  );
  const window = "?startsFrom=2026-11-15T03:00:00Z&startsBefore=2026-11-16T03:00:00Z";
  const localAgenda = await readJson(
    appointmentListOutputSchema,
    await api.send("/api/appointments" + window),
  );
  const localDashboard = await readJson(
    dashboardOutputSchema,
    await api.send("/api/dashboard" + window),
  );
  expect(localAgenda.appointments.map(({ id }) => id)).toEqual([unlinked.id, lateAppointment.id]);
  const calendarPage = (suffix: string) => api.send("/api/appointments" + window + suffix);
  for (const [suffix, ids] of [
    ["&limit=1", [unlinked.id]],
    ["&limit=1&windowLimit=500", [unlinked.id, lateAppointment.id]],
    ["&limit=1&windowLimit=500&offset=1", [lateAppointment.id]],
  ] as const) {
    const page = await readJson(appointmentListOutputSchema, await calendarPage(suffix));
    expect(page.total).toBe(2);
    expect(page.appointments.map(({ id }) => id)).toEqual([...ids]);
  }
  expect((await calendarPage("&windowLimit=501")).status).toBe(400);
  await api.expectStatus(400, "/api/appointments?windowLimit=500");
  await api.expectStatus(
    400,
    "/api/appointments?startsFrom=2026-01-01T00:00:00Z&startsBefore=2026-12-31T00:00:00Z&windowLimit=500",
  );
  expect(await (await api.send("/api/dashboard" + window + "&view=queue")).json()).toEqual({
    todayAppointments: localDashboard.todayAppointments,
    ...(localDashboard.worklist && { worklist: localDashboard.worklist }),
  });
  await api.expectStatus(400, "/api/dashboard?view=queue&startsFrom=2026-11-15T03:00:00Z");
  expect(localDashboard.todayAppointments).toEqual(localAgenda.appointments);
  expect(localDashboard.stats).toMatchObject({
    totalPrescriptions: 1,
    totalExamRequests: 1,
    totalMedicalCertificates: 1,
  });

  assertNoPlaintextSentinels(api.directory, [
    nativeSyntheticPassphrase,
    "SYNTHETIC_ASSESSMENT_çã",
    medicalCertificate.body,
    "SYNTHETIC_ATTACHMENT_PAYLOAD",
    patient.fullName,
  ]);
}, 20000);

test("starting or reopening respects the active appointment and returns the rendered existing encounter", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
  const start = (appointmentId?: string) =>
    api.send("/api/consultations/start", "POST", { patientId: patient.id, appointmentId });
  const appointment = async (startsAt: string) => {
    return (
      await api.read(appointmentOutputSchema, 201, "/api/appointments", "POST", {
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt,
      })
    ).appointment;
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
  await api.expectStatus(409, endpoint + "/reopen", "POST", {
    expectedUpdatedAt: completed.updatedAt,
    reason: "Reavaliação sintética",
  });
});

test("native clinical HTTP enforces cross-patient linkage, rejects invalid inputs and corrects lab results with revisions", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient(),
    foreign = await api.patient("52998224725");
  const encounter = await api.startConsultation({ patientId: foreign.id });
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
  await api.expectStatus(409, "/api/vital-signs", "POST", {
    patientId: patient.id,
    consultationId: encounter.id,
    notes: "Teste",
  });
  const outsideScope = { kind: "outside" as const, patientId: patient.id, consultationId: null };
  await api.expectStatus(400, "/api/document-reviews/prepare", "POST", {
    target: { operation: "create" },
    editorScope: outsideScope,
    mode: "clinical_record",
    content: syntheticExamRequestContent({
      requestedExams: ["Teste"],
      clinicalIndication: "Teste",
    }),
  });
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
  await api.expectStatus(400, "/api/appointments?limit=1&limit=2");
  await api.expectStatus(
    400,
    "/api/consultations/" + encounter.id + "/form-drafts/unknown",
    "PATCH",
    {
      expectedRevision: null,
      payload: {},
    },
  );
  await api.expectStatus(400, "/api/appointments", "POST", {});

  const summaryPath = "/api/patients/" + patient.id + "/clinical-summary";
  const { clinicalSummary: initial } = await readJson(
    clinicalSummaryOutputSchema,
    await api.send(summaryPath),
  );
  const { clinicalSummary: updatedSummary } = await api.read(
    clinicalSummaryOutputSchema,
    200,
    summaryPath,
    "PATCH",
    {
      expectedUpdatedAt: initial.updatedAt,
      allergies: "Alergia sintética registrada",
    },
  );
  await api.expectStatus(409, summaryPath, "PATCH", {
    expectedUpdatedAt: initial.updatedAt,
    relevantHistory: "Histórico de uma aba desatualizada",
  });
  const clinicalSummary = (
    await readJson(
      clinicalSummaryOutputSchema,
      await api.send(summaryPath, "PATCH", {
        expectedUpdatedAt: updatedSummary.updatedAt,
        relevantHistory: "Histórico sintético confirmado",
      }),
    )
  ).clinicalSummary;
  expect(clinicalSummary.allergies).toBe("Alergia sintética registrada");
  expect(clinicalSummary.relevantHistory).toBe("Histórico sintético confirmado");

  const lab = await api.read(
    VersionedEncounterLabResult,
    201,
    "/api/patients/" + patient.id + "/labs",
    "POST",
    {
      requestId: crypto.randomUUID(),
      analyte: "creatinine",
      value: 1.4,
      unit: "mg/dL",
      measuredAt: "2026-11-05T10:00:45.000Z",
    },
  );
  await api.expectStatus(400, "/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    reason: "Sem campos",
  });
  await api.expectStatus(400, "/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    value: 1.8,
    reason: "ok",
  });
  await api.expectStatus(409, "/api/patients/" + foreign.id + "/labs/" + lab.id, "PATCH", {
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    value: 1.8,
    reason: "Tentativa em outro paciente",
  });

  const patchBody = {
    requestId: crypto.randomUUID(),
    expectedRevision: lab.revision,
    expectedSourceHead: lab.sourceHead,
    value: 1.8,
    reason: "Retificação conforme laudo oficial",
  };
  const updatedLab = await api.read(
    VersionedEncounterLabResult,
    200,
    "/api/patients/" + patient.id + "/labs/" + lab.id,
    "PATCH",
    patchBody,
  );
  expect(updatedLab.value).toBe(1.8);
  expect(updatedLab.id).toBe(lab.id);
  expect(updatedLab.measuredAt).toBe(lab.measuredAt);
  expect(updatedLab.revision).toBe(2);
  await api.expectStatus(409, "/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
    ...patchBody,
    requestId: crypto.randomUUID(),
    measuredAt: "2026-11-05T10:00:30.000Z",
  });

  expect(
    await api.read(
      VersionedEncounterLabResult,
      200,
      "/api/patients/" + patient.id + "/labs/" + lab.id,
      "PATCH",
      patchBody,
    ),
  ).toEqual(updatedLab);
  await api.expectStatus(409, "/api/patients/" + patient.id + "/labs/" + lab.id, "PATCH", {
    ...patchBody,
    value: 2.1,
  });

  const longitudinal = await readJson(
    PatientLongitudinalContext,
    await api.send("/api/patients/" + patient.id + "/longitudinal"),
  );
  expect(longitudinal.labs).toHaveLength(1);
  expect(longitudinal.latestCreatinine?.value).toBe(1.8);

  const revisions = (
    await readJson(
      clinicalRevisionListOutputSchema,
      await api.send("/api/revisions?entityType=labResult&entityId=" + lab.id),
    )
  ).revisions;
  expect(revisions).toHaveLength(2);
  expect(revisions[0]?.previousSnapshot).toBe(null);
  expect(revisions[0]?.nextSnapshot).toMatchObject({ analyte: "creatinine", value: 1.4 });
  expect(revisions[1]?.previousSnapshot).toMatchObject({ analyte: "creatinine", value: 1.4 });
  expect(revisions[1]?.nextSnapshot).toMatchObject({ analyte: "creatinine", value: 1.8 });
  expect(revisions[1]?.reason).toBe("Retificação conforme laudo oficial");

  const auditEvents = (
    await readJson(
      auditEventListOutputSchema,
      await api.send("/api/audit-events?patientId=" + patient.id),
    )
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
  const unresolved = await readJson(
    PatientLongitudinalContext,
    await api.send(`/api/patients/${patient.id}/longitudinal`),
  );
  expect(unresolved.labs).toHaveLength(2);
  expect(unresolved.latestCreatinine).toBeNull();
}, 20000);

test("preview and issuance enforce blocking interactions after medication reconciliation changes", async () => {
  await using api = await createNativeHttpFixture();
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
  await api.expectStatus(201, "/api/patient-safety", "POST", {
    patientId: patient.id,
    category: "medication",
    label: "Tridil",
  });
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
  await using api = await createNativeHttpFixture();
  const { id } = await api.patient();
  const patient = "/api/patients/" + id;
  const snapshot = async () =>
    await readJson(patientSafetyListOutputSchema, await api.send(patient + "/safety"));
  const allergy = async () => {
    const review = (await snapshot()).reviews.find((item) => item.category === "allergy");
    if (!review) throw Error("Missing allergy state");
    return review;
  };
  const saveText = async (fields: Record<string, string>) => {
    const { clinicalSummary } = await readJson(
      clinicalSummaryOutputSchema,
      await api.send(patient + "/clinical-summary"),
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
  expect((await readJson(prescriptionOutputSchema, originalRecord)).prescription).toEqual(
    prescription,
  );
}, 30000);

test("manual laboratory records preserve exact points, detection limits and date-only collections across retries and corrections", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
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
    return await readJson(VersionedEncounterLabResult, response);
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
  await api.expectStatus(409, endpoint, "PATCH", { ...corrected, expectedSourceHead: undefined });
  await api.expectStatus(409, endpoint, "PATCH", {
    ...corrected,
    expectedSourceHead: "x".repeat(43),
  });
  const response = await api.send(endpoint, "PATCH", corrected);
  expect(response.status).toBe(200);
  const next = await readJson(VersionedEncounterLabResult, response);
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
    await api.expectStatus(400, path, "POST", {
      ...intent,
      requestId: crypto.randomUUID(),
      ...invalid,
    });
  }
  await api.expectStatus(409, path, "POST", { ...intent, value: 5 });
}, 20000);
