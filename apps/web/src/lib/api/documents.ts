import { createDocumentOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
  getDocumentOutput,
  prepareDocumentReview,
  confirmDocumentReview,
  listExamRequests,
  createExamRequest,
  getExamRequest,
  updateExamRequest,
  listPatientDocuments,
  uploadPatientDocument,
  updateArchiveGovernance,
  listCertificates,
  createCertificate,
  getCertificate,
  updateCertificate,
} = createDocumentOperations(api);
