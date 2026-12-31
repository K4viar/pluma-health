import { Schema } from "effect";
import {
  confirmDocumentReviewResultSchema,
  documentReviewResultSchema,
  type ConfirmDocumentReview,
  type DocumentReviewResult,
  type PrepareDocumentReview,
  type IdentityCheckInput,
  type ProfessionalDocumentProfile,
  type EditorScope,
  type PrepareAiPrescriptionReview,
} from "@pluma/contracts/clinical/document-review";

import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  prescriptionDocumentContentSchema,
  examRequestDocumentContentSchema,
  certificateDocumentContentSchema,
  type CertificateDocumentContent,
} from "@pluma/contracts/clinical/document-purpose";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
  type ClinicalFormDraftType,
} from "@pluma/contracts/consultation";

type Send = (path: string, method: "POST", body: unknown) => Promise<Response>;
type IdentitySend = (path: string, method: "GET" | "PATCH", body?: unknown) => Promise<Response>;
type Reviewable = Extract<DocumentReviewResult, { status: "reviewable" }>;
type Decision = Omit<ConfirmDocumentReview, "reviewId" | "kind" | "approved">;

// Synthetic fixtures exercise the same authenticated prepare and confirm endpoints as the UI.
export async function prepareSyntheticDocument(send: Send, input: PrepareDocumentReview) {
  const response = await send("/api/document-reviews/prepare", "POST", input);
  const body: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      "Synthetic review preparation failed (" + response.status + "): " + JSON.stringify(body),
    );
  return Schema.decodeUnknownSync(documentReviewResultSchema)(body);
}

export function requireReviewableDocument(review: DocumentReviewResult): Reviewable {
  if (review.status !== "reviewable")
    throw new Error("Synthetic document blocked: " + JSON.stringify(review.issues));
  return review;
}

export async function confirmSyntheticDocumentResponse(
  send: Send,
  review: Reviewable,
  decision: Decision,
) {
  const input: ConfirmDocumentReview = {
    ...decision,
    kind: review.snapshot.kind,
    reviewId: review.reviewId,
    approved: true,
  };
  return send("/api/document-reviews/confirm", "POST", input);
}

export async function confirmSyntheticDocument(send: Send, review: Reviewable, decision: Decision) {
  const response = await confirmSyntheticDocumentResponse(send, review, decision);
  const body: unknown = await response.json();
  if (!response.ok)
    throw new Error(
      "Synthetic review confirmation failed (" + response.status + "): " + JSON.stringify(body),
    );
  const result = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(body);
  if (result.kind !== review.snapshot.kind || result.entity.id === "")
    throw new Error("Synthetic review confirmed a mismatched document.");
  return result;
}

// Only request formal output for fixtures that explicitly arrange professional and patient identity.
export async function configureSyntheticProfessional(
  send: IdentitySend,
  profile: ProfessionalDocumentProfile = {
    crmNumber: "123456",
    crmUf: "SP",
    rqe: { kind: "none_declared" },
    phone: "00000000000",
    email: null,
    address: "Endereço profissional exclusivamente sintético",
  },
) {
  const response = await send("/api/auth/profile", "PATCH", {
    professionalDocumentProfile: profile,
  });
  if (!response.ok)
    throw new Error("Synthetic professional profile rejected (" + response.status + ")");
}

export async function attestSyntheticPatient(
  send: IdentitySend,
  patientId: string,
): Promise<IdentityCheckInput> {
  const response = await send("/api/patients/" + encodeURIComponent(patientId), "GET");
  if (!response.ok) throw new Error("Synthetic patient identity could not be retrieved.");
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await response.json());
  if (patient.id !== patientId || !patient.documentId)
    throw new Error("Synthetic identity fixture needs the correct patient with a CPF.");
  return {
    patient: {
      expectedDemographicsHead: patient.revision.head,
      photoIdentityChecked: true,
      cpfChecked: true,
    },
    requester: { kind: "self" },
  };
}

// Read the actual context and current author-owned form revision, rather than inventing a CAS token.
// Tests of stale context must instead retain the previously observed scope explicitly.
export async function readActiveSyntheticEditorScope(
  send: IdentitySend,
  patientId: string,
  consultationId: string,
  formType?: ClinicalFormDraftType,
): Promise<Extract<EditorScope, { kind: "active" }>> {
  const path = "/api/consultations/" + encodeURIComponent(consultationId);
  const response = await send(path, "GET");
  if (!response.ok) throw new Error("Could not read the synthetic encounter.");
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await response.json(),
  );
  if (
    consultation.id !== consultationId ||
    consultation.patientId !== patientId ||
    consultation.status !== "in_progress"
  )
    throw new Error("Synthetic encounter is not current for this patient.");
  let expectedDraftRevision: string | null = null;
  if (formType) {
    const draftResponse = await send(path + "/form-drafts/" + formType, "GET");
    if (!draftResponse.ok) throw new Error("Could not read the synthetic private draft.");
    const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await draftResponse.json(),
    );
    expectedDraftRevision = draft?.revision ?? null;
  }
  return {
    kind: "active",
    patientId,
    consultationId,
    expectedEncounterUpdatedAt: consultation.updatedAt,
    expectedDraftRevision,
  };
}

export function syntheticPrescriptionContent(input: {
  medications: readonly unknown[];
  notes?: string;
  outsideEncounterReason?: string | null;
}) {
  return Schema.decodeUnknownSync(prescriptionDocumentContentSchema)({
    kind: "prescription",
    purpose: { kind: "prescription" },
    medications: input.medications,
    notes: input.notes ?? "",
    outsideEncounterReason: input.outsideEncounterReason ?? null,
  });
}

export function syntheticExamRequestContent(input: {
  requestedExams: readonly string[];
  clinicalIndication: string;
  notes?: string;
  outsideEncounterReason?: string | null;
  minimumNecessaryConfirmed?: boolean;
}) {
  return Schema.decodeUnknownSync(examRequestDocumentContentSchema)({
    kind: "examRequest",
    purpose: {
      kind: "exam_request",
      diagnosisDisclosure: { kind: "absent" },
      minimumNecessaryConfirmed: input.minimumNecessaryConfirmed ?? false,
    },
    requestedExams: input.requestedExams,
    clinicalIndication: input.clinicalIndication,
    notes: input.notes ?? "",
    outsideEncounterReason: input.outsideEncounterReason ?? null,
  });
}

export function syntheticCertificateContent(input: Omit<CertificateDocumentContent, "kind">) {
  return Schema.decodeUnknownSync(certificateDocumentContentSchema)({
    ...input,
    kind: "medicalCertificate",
  });
}

export function syntheticReviewWarnings(review: DocumentReviewResult): string[] {
  return [
    ...new Set(
      review.issues.filter((issue) => issue.severity === "warning").map((issue) => issue.message),
    ),
  ];
}

export function syntheticWarningOverride(review: DocumentReviewResult, reason: string) {
  const reviewedWarnings = syntheticReviewWarnings(review);
  return reviewedWarnings.length
    ? { acknowledged: true as const, reviewedWarnings, reason }
    : undefined;
}

export function confirmWithWarnings(
  send: Send,
  review: Reviewable,
  reason: string,
  decision: Omit<Partial<Decision>, "warningOverride"> = {},
) {
  const warningOverride = syntheticWarningOverride(review, reason);
  return confirmSyntheticDocument(send, review, {
    ...decision,
    requestId: decision.requestId ?? crypto.randomUUID(),
    ...(warningOverride ? { warningOverride } : {}),
  });
}

export async function prepareSyntheticAiReviewResponse(
  send: (path: string, method: "GET" | "POST", body?: unknown) => Promise<Response>,
  patientId: string,
  consultationId: string,
  selection: Omit<PrepareAiPrescriptionReview, "editorScope" | "mode"> & {
    mode?: PrepareAiPrescriptionReview["mode"];
  },
) {
  const { mode = "clinical_record", ...command } = selection;
  const editorScope = await readActiveSyntheticEditorScope(
    (path) => send(path, "GET"),
    patientId,
    consultationId,
    "prescription",
  );
  return send("/api/encounters/" + encodeURIComponent(consultationId) + "/rx/preview", "POST", {
    ...command,
    editorScope,
    mode,
  });
}

export async function readSyntheticReviewResponse(response: Response): Promise<Reviewable> {
  const body: unknown = await response.json();
  if (!response.ok)
    throw new Error("Synthetic review refused (" + response.status + "): " + JSON.stringify(body));
  return requireReviewableDocument(Schema.decodeUnknownSync(documentReviewResultSchema)(body));
}
