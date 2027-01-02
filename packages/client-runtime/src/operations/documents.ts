import {
  documentDeliveryListOutputSchema,
  recordDocumentDeliveryOutputSchema,
  type DocumentDeliveryListQuery,
  type RecordDocumentDeliveryInput,
} from "@pluma/contracts/clinical/document-delivery";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type PrepareDocumentReview,
  type ConfirmDocumentReview,
  type DocumentOutputInput,
  documentOutputSchema,
} from "@pluma/contracts/clinical/document-review";
import {
  examOrderListSchema,
  type ExamOrderCommand,
} from "@pluma/contracts/clinical/exam-order-tracking";
import { Schema } from "effect";
import type {
  CreateMedicalCertificateInput,
  UpdateMedicalCertificateInput,
} from "@pluma/contracts/certificate";
import {
  medicalCertificateListOutputSchema,
  medicalCertificateOutputSchema,
} from "@pluma/contracts/certificate";
import type { CreateExamRequestInput, UpdateExamRequestInput } from "@pluma/contracts/exam-request";
import {
  examRequestListOutputSchema,
  examRequestOutputSchema,
} from "@pluma/contracts/exam-request";
import type {
  AudioArchiveGovernanceInput,
  CreatePatientDocumentInput,
  PatientDocument,
  SigningSourceKind,
} from "@pluma/contracts/patient-document";
import {
  patientDocumentListOutputSchema,
  patientDocumentOutputSchema,
  patientDocumentReceiptOutputSchema,
} from "@pluma/contracts/patient-document";
import type { RpcClientNode } from "../rpc/protocol";

export function createDocumentOperations(api: RpcClientNode) {
  async function listDocumentDeliveries(query: DocumentDeliveryListQuery, signal?: AbortSignal) {
    const response = await api.api["document-delivery"].$get({
      query,
      ...(signal && { signal }),
    });
    return Schema.decodeUnknownSync(documentDeliveryListOutputSchema)(response);
  }
  async function recordDocumentDelivery(input: RecordDocumentDeliveryInput) {
    const response = await api.api["document-delivery"].$post({ json: input });
    return Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)(response);
  }
  async function getDocumentOutput(input: DocumentOutputInput) {
    const result = Schema.decodeUnknownSync(documentOutputSchema)(
      await api.api["document-output"].$post({ json: input }),
    );
    if (
      result.kind !== input.kind ||
      result.patientId !== input.patientId ||
      result.sourceId !== input.sourceId ||
      result.sourceHead !== input.expectedSourceHead
    )
      throw new Error("A revisão recebida não corresponde ao documento selecionado.");
    return result;
  }
  async function prepareDocumentReview(input: PrepareDocumentReview) {
    return Schema.decodeUnknownSync(documentReviewResultSchema)(
      await api.api["document-reviews"].prepare.$post({ json: input }),
    );
  }
  async function confirmDocumentReview(input: ConfirmDocumentReview) {
    return Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await api.api["document-reviews"].confirm.$post({ json: input }),
    );
  }
  const tracking = () => api.api.patients[":id"]["exam-tracking"];
  const ok = Schema.decodeUnknownSync(Schema.Struct({ ok: Schema.Literal(true) }));
  async function listExamTracking(id: string) {
    return Schema.decodeUnknownSync(examOrderListSchema)(await tracking().$get({ param: { id } }));
  }
  async function enableExamTracking(
    id: string,
    orderId: string,
    input: { expectedSourceHead: string; requestId: string },
  ) {
    return ok(await tracking().orders[":orderId"].$post({ param: { id, orderId }, json: input }));
  }
  async function updateExamTracking(id: string, itemId: string, command: ExamOrderCommand) {
    return ok(await tracking().items[":itemId"].$post({ param: { id, itemId }, json: command }));
  }
  async function listExamRequests(patientId: string) {
    const response = await api.api["exam-requests"].$get({ query: { patientId } });
    return Schema.decodeUnknownSync(examRequestListOutputSchema)(response);
  }

  async function createExamRequest(input: CreateExamRequestInput) {
    const response = await api.api["exam-requests"].$post({ json: input });
    return Schema.decodeUnknownSync(examRequestOutputSchema)(response);
  }

  async function getExamRequest(id: string) {
    const response = await api.api["exam-requests"][":id"].$get({ param: { id } });
    return Schema.decodeUnknownSync(examRequestOutputSchema)(response);
  }

  async function updateExamRequest(id: string, input: UpdateExamRequestInput) {
    const response = await api.api["exam-requests"][":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(examRequestOutputSchema)(response);
  }

  async function listPatientDocuments(patientId: string) {
    const response = await api.api["patient-documents"].$get({ query: { patientId } });
    return Schema.decodeUnknownSync(patientDocumentListOutputSchema)(response);
  }

  async function createPatientDocument(input: CreatePatientDocumentInput) {
    const response = await api.api["patient-documents"].$post({ json: input, timeoutMs: 120000 });
    return Schema.decodeUnknownSync(patientDocumentOutputSchema)(response);
  }

  async function uploadPatientDocument(input: CreatePatientDocumentInput) {
    const response = await api.api["patient-documents"].$post({
      query: { response: "receipt" },
      json: input,
      timeoutMs: 120000,
    });
    return Schema.decodeUnknownSync(patientDocumentReceiptOutputSchema)(response);
  }

  async function updateArchiveGovernance(id: string, input: AudioArchiveGovernanceInput) {
    const response = await api.api["patient-documents"][":id"].$patch({
      param: { id },
      json: input,
    });
    return Schema.decodeUnknownSync(patientDocumentOutputSchema)(response);
  }

  async function getPatientDocument(id: string) {
    const response = await api.api["patient-documents"][":id"].$get({ param: { id } });
    return Schema.decodeUnknownSync(patientDocumentOutputSchema)(response);
  }

  async function listCertificates(patientId: string) {
    const response = await api.api.certificates.$get({ query: { patientId } });
    return Schema.decodeUnknownSync(medicalCertificateListOutputSchema)(response);
  }

  async function createCertificate(input: CreateMedicalCertificateInput) {
    const response = await api.api.certificates.$post({ json: input });
    return Schema.decodeUnknownSync(medicalCertificateOutputSchema)(response);
  }

  async function getCertificate(id: string) {
    const response = await api.api.certificates[":id"].$get({ param: { id } });
    return Schema.decodeUnknownSync(medicalCertificateOutputSchema)(response);
  }

  async function updateCertificate(id: string, input: UpdateMedicalCertificateInput) {
    const response = await api.api.certificates[":id"].$patch({ param: { id }, json: input });
    return Schema.decodeUnknownSync(medicalCertificateOutputSchema)(response);
  }

  return {
    listDocumentDeliveries,
    recordDocumentDelivery,
    listExamTracking,
    enableExamTracking,
    updateExamTracking,
    getDocumentOutput,
    prepareDocumentReview,
    confirmDocumentReview,
    listExamRequests,
    createExamRequest,
    getExamRequest,
    updateExamRequest,
    listPatientDocuments,
    createPatientDocument,
    uploadPatientDocument,
    getPatientDocument,
    updateArchiveGovernance,
    listCertificates,
    createCertificate,
    getCertificate,
    updateCertificate,
  };
}

// The archive list is authoritative; compare the exact source revision, never just its ID.
export function activeSignedDocument(
  documents: readonly PatientDocument[],
  patientId: string,
  kind: SigningSourceKind,
  sourceId: string,
  sourceHead: string | undefined,
) {
  if (!sourceHead) return undefined;
  return documents.find(
    (entry) =>
      entry.patientId === patientId &&
      entry.signedPdf?.sourceKind === kind &&
      entry.signedPdf.sourceId === sourceId &&
      entry.signedPdf.sourceHead === sourceHead &&
      entry.signedPdf.sourceOrigin !== "external_reviewed" &&
      (kind === "consultation" || entry.signedPdf.issueReviewDigest !== undefined),
  );
}
