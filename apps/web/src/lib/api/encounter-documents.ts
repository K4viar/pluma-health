import { documentLayoutListSchema } from "@pluma/contracts/clinical/document-review";
import { TransportError } from "@pluma/contracts/errors";
import { Schema } from "effect";
import { requestJson, type RpcMethod, type RpcRequestInput } from "@pluma/client-runtime/rpc";
import { consultationOutputSchema, consultationSchema } from "@pluma/contracts/consultation";
import {
  encounterDocumentSchema,
  letterheadSchema,
  type CreateEncounterDocumentInput,
  type GlobalEncounterListQuery,
  type UpdateEncounterDocumentInput,
} from "@pluma/contracts/clinical/encounter-documents";
import { clientRuntime } from "../../connection/runtime";
import { getActiveApiBaseUrl } from "./client";

const encounterWithPatient = consultationSchema.pipe(
  Schema.fieldsAssign({ patientName: Schema.String }),
);
const encounterList = Schema.Struct({ encounters: Schema.Array(encounterWithPatient) });
const documentList = Schema.Struct({ documents: Schema.Array(encounterDocumentSchema) });
const documentResponse = Schema.Struct({ document: encounterDocumentSchema });
const letterheadList = Schema.Struct({ letterheads: Schema.Array(letterheadSchema) });
const letterheadResponse = Schema.Struct({ letterhead: letterheadSchema });

export type GlobalEncounter = typeof encounterWithPatient.Type;

async function apiFetch<S extends Schema.Decoder<unknown>>(
  schema: S,
  path: string,
  method: RpcMethod,
  input?: RpcRequestInput,
): Promise<S["Type"]> {
  const baseUrl = getActiveApiBaseUrl();
  const access = clientRuntime.http.accessEpoch();
  if (access === null) throw new TransportError({ status: 401, message: "Sua sessão expirou." });
  const assertAccess = () => {
    if (access !== clientRuntime.http.accessEpoch() || baseUrl !== getActiveApiBaseUrl())
      throw new TransportError({ status: 409, message: "O acesso ao prontuário mudou." });
  };
  const response = await requestJson(
    baseUrl,
    path.split("/"),
    method,
    input,
    clientRuntime.http.fetch,
    undefined,
    clientRuntime.http.run,
  ).catch((error: unknown) => {
    assertAccess();
    throw error;
  });
  assertAccess();
  const decoded = Schema.decodeUnknownResult(schema)(response);
  if (decoded._tag === "Success") return decoded.success;
  throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

const documents = "api/encounters/:id/documents";

export const listGlobalEncounters = (query: GlobalEncounterListQuery, trashed = false) =>
  apiFetch(encounterList, "api/encounters", "$get", {
    query: { ...query, trashed: trashed ? "1" : undefined },
  });

export const trashConsultation = (id: string, reason?: string) =>
  apiFetch(consultationOutputSchema, "api/consultations/:id", "$delete", {
    param: { id },
    json: { reason },
  });

export const restoreConsultation = (id: string) =>
  apiFetch(consultationOutputSchema, "api/consultations/:id/restore", "$post", { param: { id } });

export const listEncounterDocuments = (id: string, trashed = false) =>
  apiFetch(documentList, documents, "$get", {
    param: { id },
    query: { trashed: trashed ? "1" : undefined },
  });

export const createEncounterDocument = (
  id: string,
  input: Pick<CreateEncounterDocumentInput, "title"> & Partial<CreateEncounterDocumentInput>,
) => apiFetch(documentResponse, documents, "$post", { param: { id }, json: input });

export const updateEncounterDocument = (
  id: string,
  docId: string,
  input: UpdateEncounterDocumentInput,
) =>
  apiFetch(documentResponse, `${documents}/:docId`, "$patch", {
    param: { id, docId },
    json: input,
  });

export const deleteEncounterDocument = (id: string, docId: string, reason?: string) =>
  apiFetch(documentResponse, `${documents}/:docId`, "$delete", {
    param: { id, docId },
    json: { reason },
  });

export const restoreEncounterDocument = (id: string, docId: string) =>
  apiFetch(documentResponse, `${documents}/:docId/restore`, "$post", { param: { id, docId } });

export const listLetterheads = () => apiFetch(letterheadList, "api/letterheads", "$get");
export const listReviewLetterheads = () =>
  apiFetch(documentLayoutListSchema, "api/letterheads", "$get", { query: { view: "review" } });

export const getLetterhead = (id: string) =>
  apiFetch(letterheadResponse, "api/letterheads/:id", "$get", { param: { id } });
