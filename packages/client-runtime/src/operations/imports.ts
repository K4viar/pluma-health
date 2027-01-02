import { Schema } from "effect";
import {
  historicalPdfImportCommitInputSchema,
  historicalPdfImportCommitOutputSchema,
  historicalPdfImportPreviewInputSchema,
  historicalPdfImportPreviewOutputSchema,
  historicalPdfReassociateCommitInputSchema,
  historicalPdfReassociateCommitOutputSchema,
  historicalPdfReassociatePreviewInputSchema,
  historicalPdfReassociatePreviewOutputSchema,
  patientImportApplyInputSchema,
  patientImportApplyOutputSchema,
  patientImportPreviewInputSchema,
  patientImportPreviewOutputSchema,
  type HistoricalPdfImportCommitInput,
  type HistoricalPdfImportCommitOutput,
  type HistoricalPdfImportPreviewInput,
  type HistoricalPdfImportPreviewOutput,
  type HistoricalPdfReassociateCommitInput,
  type HistoricalPdfReassociateCommitOutput,
  type HistoricalPdfReassociatePreviewInput,
  type HistoricalPdfReassociatePreviewOutput,
  type PatientImportApplyInput,
  type PatientImportApplyOutput,
  type PatientImportFieldKey,
  type PatientImportFormat,
  type PatientImportMapping,
  type PatientImportMappingOverride,
  type PatientImportPreviewInput,
  type PatientImportPreviewOutput,
  type PatientImportResolutionAction,
} from "@pluma/contracts/patient-import";
import { formatCsvDocument } from "@pluma/shared/csv";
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

export const patientImportOutcomeLabels: Record<
  PatientImportApplyOutput["results"][number]["outcome"],
  string
> = {
  created: "Criado",
  replayed: "Reaproveitado",
  skipped: "Ignorado",
  failed: "Falha",
};

export function emptyPatientImportMapping(): PatientImportMapping {
  return {
    fullName: "",
    cpf: "",
    birthDate: "",
    sex: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
  };
}

export function detectPatientImportFormat(fileName: string, mimeType = ""): PatientImportFormat {
  return fileName.toLowerCase().endsWith(".json") || mimeType.toLowerCase().includes("json")
    ? "json"
    : "csv";
}

export function unresolvedPatientImportHomonyms(
  preview: PatientImportPreviewOutput | null,
  resolutions: Readonly<Record<number, PatientImportResolutionAction>>,
) {
  return (
    preview?.rows.filter((row) => row.status === "homonym_warning" && !resolutions[row.rowIndex]) ??
    []
  );
}

export function setPatientImportResolution(
  previous: Readonly<Record<number, PatientImportResolutionAction>>,
  rowIndex: number,
  value: string,
): Record<number, PatientImportResolutionAction> {
  const updated = { ...previous };
  if (value === "create" || value === "skip") updated[rowIndex] = value;
  else delete updated[rowIndex];
  return updated;
}

export function buildPatientImportApplyInput(input: {
  batchRequestId: string;
  format: PatientImportFormat;
  content?: string;
  contentBase64?: string;
  mapping: PatientImportMappingOverride;
  preview: PatientImportPreviewOutput;
  resolutions: Readonly<Record<number, PatientImportResolutionAction>>;
}): PatientImportApplyInput {
  return {
    batchRequestId: input.batchRequestId,
    format: input.format,
    ...(input.contentBase64 !== undefined
      ? { contentBase64: input.contentBase64 }
      : { content: input.content ?? "" }),
    mapping: input.mapping,
    expectedPreviewDigest: input.preview.previewDigest,
    resolutions: Object.entries(input.resolutions).map(([rowIndex, action]) => ({
      rowIndex: Number(rowIndex),
      action,
    })),
  };
}

export function buildPatientImportErrorCsv(
  preview: PatientImportPreviewOutput,
  result: PatientImportApplyOutput,
): string {
  const rows = result.results
    .filter((item) => item.outcome === "failed")
    .map((item) => {
      const previewRow = preview.rows.find((row) => row.rowIndex === item.rowIndex);
      return [
        String(item.rowIndex + 1),
        previewRow?.sourceSummary ?? "",
        item.reason ?? "Falha ao importar",
      ];
    });
  return formatCsvDocument(["Linha", "Resumo", "Erro"], rows, true);
}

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

  async function previewHistoricalPdfImport(
    input: HistoricalPdfImportPreviewInput,
  ): Promise<HistoricalPdfImportPreviewOutput> {
    const payload = Schema.decodeUnknownSync(historicalPdfImportPreviewInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      ["api", "imports", "historical-pdfs", "preview"],
      "$post",
      { json: payload, timeoutMs: 60_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(historicalPdfImportPreviewOutputSchema)(response);
  }

  async function commitHistoricalPdfImport(
    input: HistoricalPdfImportCommitInput,
  ): Promise<HistoricalPdfImportCommitOutput> {
    const payload = Schema.decodeUnknownSync(historicalPdfImportCommitInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      ["api", "imports", "historical-pdfs", "commit"],
      "$post",
      { json: payload, timeoutMs: 120_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(historicalPdfImportCommitOutputSchema)(response);
  }

  async function previewHistoricalPdfReassociation(
    documentId: string,
    input: HistoricalPdfReassociatePreviewInput,
  ): Promise<HistoricalPdfReassociatePreviewOutput> {
    const payload = Schema.decodeUnknownSync(historicalPdfReassociatePreviewInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      [
        "api",
        "imports",
        "historical-pdfs",
        encodeURIComponent(documentId),
        "reassociate",
        "preview",
      ],
      "$post",
      { json: payload, timeoutMs: 60_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(historicalPdfReassociatePreviewOutputSchema)(response);
  }

  async function commitHistoricalPdfReassociation(
    documentId: string,
    input: HistoricalPdfReassociateCommitInput,
  ): Promise<HistoricalPdfReassociateCommitOutput> {
    const payload = Schema.decodeUnknownSync(historicalPdfReassociateCommitInputSchema)(input);
    const response = await requestJson(
      resolveBaseUrl(baseUrl),
      ["api", "imports", "historical-pdfs", encodeURIComponent(documentId), "reassociate"],
      "$post",
      { json: payload, timeoutMs: 120_000 },
      http.fetch,
      undefined,
      http.run,
    );
    return Schema.decodeUnknownSync(historicalPdfReassociateCommitOutputSchema)(response);
  }

  return {
    previewPatientImport,
    applyPatientImport,
    previewHistoricalPdfImport,
    commitHistoricalPdfImport,
    previewHistoricalPdfReassociation,
    commitHistoricalPdfReassociation,
  };
}
