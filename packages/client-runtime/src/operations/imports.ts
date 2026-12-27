import { Schema } from "effect";
import {
  patientImportApplyInputSchema,
  patientImportApplyOutputSchema,
  patientImportPreviewInputSchema,
  patientImportPreviewOutputSchema,
  type PatientImportApplyInput,
  type PatientImportApplyOutput,
  type PatientImportFieldKey,
  type PatientImportPreviewInput,
  type PatientImportPreviewOutput,
} from "@pluma/contracts/patient-import";
import { requestJson, type Fetch, type RunHttpEffect } from "../rpc/http";

export const patientImportFieldKeys: readonly PatientImportFieldKey[] = [
  "fullName",
  "cpf",
  "birthDate",
  "sex",
  "phone",
  "email",
  "address",
  "notes",
];

export const patientImportFieldLabels: Record<PatientImportFieldKey, string> = {
  fullName: "Nome completo",
  cpf: "CPF",
  birthDate: "Data de nascimento",
  sex: "Sexo",
  phone: "Telefone",
  email: "E-mail",
  address: "Endereço",
  notes: "Observações",
};

export const requiredPatientImportFields = new Set<PatientImportFieldKey>([
  "fullName",
  "cpf",
  "birthDate",
]);

function resolveBaseUrl(baseUrl: string | (() => string)): string {
  return typeof baseUrl === "function" ? baseUrl() : baseUrl;
}

export function createImportOperations(
  baseUrl: string | (() => string),
  http: { readonly fetch?: Fetch; readonly run?: RunHttpEffect },
) {
  async function previewPatientImport(
    input: PatientImportPreviewInput,
  ): Promise<PatientImportPreviewOutput> {
    const payload = Schema.decodeUnknownSync(patientImportPreviewInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      ["api", "imports", "patients", "preview"],
      "$post",
      { json: payload, timeoutMs: 60_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(patientImportPreviewOutputSchema)(response);
  }

  async function applyPatientImport(
    input: PatientImportApplyInput,
  ): Promise<PatientImportApplyOutput> {
    const payload = Schema.decodeUnknownSync(patientImportApplyInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      ["api", "imports", "patients", "apply"],
      "$post",
      { json: payload, timeoutMs: 120_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(patientImportApplyOutputSchema)(response);
  }

  return {
    previewPatientImport,
    applyPatientImport,
  };
}
