import { createDocumentOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
  listDocumentDeliveries,
  recordDocumentDelivery,
  listExamTracking,
  enableExamTracking,
  updateExamTracking,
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
