import { Schema } from "effect";
import {
  recordDocumentDeliveryOutputSchema,
  type RecordDocumentDeliveryInput,
} from "@pluma/contracts/clinical/document-delivery";
import { TransportError } from "@pluma/contracts/errors";
import { createDocumentOperations } from "@pluma/client-runtime/operations";
import { requestJson } from "@pluma/client-runtime/rpc";
import { clientRuntime } from "../../connection/runtime";
import { api, getActiveApiBaseUrl } from "./client";

export const {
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

export async function recordDocumentDelivery(input: RecordDocumentDeliveryInput) {
  const baseUrl = getActiveApiBaseUrl();
  const epoch = clientRuntime.http.accessEpoch();
  if (epoch === null) throw new TransportError({ status: 401, message: "Sua sessão expirou." });
  const response = await requestJson(
    baseUrl,
    ["api", "document-delivery"],
    "$post",
    { json: input },
    clientRuntime.http.fetch,
    undefined,
    clientRuntime.http.run,
  );
  if (epoch !== clientRuntime.http.accessEpoch() || baseUrl !== getActiveApiBaseUrl())
    throw new TransportError({ status: 409, message: "O acesso ao prontuário mudou." });
  return Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)(response);
}
