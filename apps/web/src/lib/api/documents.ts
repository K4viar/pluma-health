import { createDocumentOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
  getDocumentOutput,
  prepareDocumentReview,
  confirmDocumentReview,
  listExamRequests,
  getExamRequest,
  listPatientDocuments,
  uploadPatientDocument,
  updateArchiveGovernance,
  listCertificates,
  getCertificate,
} = createDocumentOperations(api);
