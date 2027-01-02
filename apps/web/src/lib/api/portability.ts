import {
  createExportOperations,
  exportPatientBundle as requestPatientBundle,
} from "@pluma/client-runtime/operations/exports";
import { createImportOperations } from "@pluma/client-runtime/operations/imports";
import type { ChartExportRecipient } from "@pluma/contracts/chart-export";
import { clientRuntime } from "../../connection/runtime";
import { api, getActiveApiBaseUrl } from "./client";

const exportsOps = createExportOperations(api);
const importsOps = createImportOperations(getActiveApiBaseUrl, clientRuntime.http);

export const exportPatientChart = exportsOps.exportPatientChart;
export const previewPatientImport = importsOps.previewPatientImport;
export const applyPatientImport = importsOps.applyPatientImport;
export const previewHistoricalPdfImport = importsOps.previewHistoricalPdfImport;
export const commitHistoricalPdfImport = importsOps.commitHistoricalPdfImport;
export const previewHistoricalPdfReassociation = importsOps.previewHistoricalPdfReassociation;
export const commitHistoricalPdfReassociation = importsOps.commitHistoricalPdfReassociation;

export function exportPatientBundle(
  patientId: string,
  input: { readonly purpose: string; readonly recipient: ChartExportRecipient },
) {
  return requestPatientBundle(getActiveApiBaseUrl, clientRuntime.http, patientId, input);
}

export function downloadBinaryFile(fileName: string, bytes: Uint8Array, mimeType: string): void {
  const safeBytes = Uint8Array.from(bytes);
  const blob = new Blob([safeBytes], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.replace(/[^\w.-]+/gu, "-").toLowerCase();
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
