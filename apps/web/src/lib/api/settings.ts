import { TransportError } from "@pluma/contracts/errors";
import { createSettingsOperations } from "@pluma/client-runtime/operations";
import { clientRuntime } from "../../connection/runtime";
import { api, clinicalApi, getActiveApiBaseUrl } from "./client";

export const {
  getTelemetryStatus,
  updateTelemetryPreferences,
  listAuditEvents,
  getSettingsStatus,
  getEnvironment,
  getAppSettings,
  updateAppSettings,
  getAiSettings,
  updateAiSettings,
} = createSettingsOperations(api, clinicalApi);

export type AuditEventsFilter = Parameters<typeof listAuditEvents>[0];

export async function exportAuditEventsCsv(query: AuditEventsFilter = {}): Promise<Uint8Array> {
  const baseUrl = getActiveApiBaseUrl();
  const epoch = clientRuntime.http.accessEpoch();
  if (epoch === null) throw new TransportError({ status: 401, message: "Sua sessão expirou." });
  const params = new URLSearchParams();
  if (query.search?.trim()) params.set("search", query.search.trim());
  if (query.entityType) params.set("entityType", query.entityType);
  if (query.excludeReads !== undefined) params.set("excludeReads", String(query.excludeReads));
  if (query.snapshot) params.set("snapshot", query.snapshot);
  if (query.from) params.set("from", query.from);
  if (query.to) params.set("to", query.to);
  const qs = params.toString();
  const url = `${baseUrl}/api/audit-events/export.csv${qs ? `?${qs}` : ""}`;
  const response = await clientRuntime.http.fetch(url, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "text/csv" },
    signal: AbortSignal.timeout(30_000),
  });
  if (epoch !== clientRuntime.http.accessEpoch() || baseUrl !== getActiveApiBaseUrl())
    throw new TransportError({ status: 409, message: "O acesso mudou durante a exportação." });
  if (!response.ok) {
    let message = "Não foi possível exportar a auditoria em CSV.";
    try {
      const parsed: unknown = await response.json();
      if (
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof parsed.error === "string" &&
        parsed.error.trim()
      ) {
        message = parsed.error;
      }
    } catch {
      // Keep default localized fallback when body is not JSON.
    }
    throw new TransportError({ status: response.status, message });
  }
  return new Uint8Array(await response.arrayBuffer());
}
