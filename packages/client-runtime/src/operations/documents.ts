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
  updatedAt: string,
) {
  return documents.find(
    (entry) =>
      entry.patientId === patientId &&
      entry.signedPdf?.sourceKind === kind &&
      entry.signedPdf.sourceId === sourceId &&
      entry.signedPdf.sourceUpdatedAt === updatedAt,
  );
}
