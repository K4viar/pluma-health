import { createDocumentOperations } from "@pluma/client-runtime/operations";
import { api } from "./client";

export const {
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
