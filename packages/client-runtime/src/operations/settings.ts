import { Schema } from "effect";
import type { AuditEntityType } from "@pluma/contracts/audit";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { plumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import type { AppSettings, TelemetryPreferences } from "@pluma/contracts/settings";
import {
  appSettingsSchema,
  settingsStatusSchema,
  telemetryStatusSchema,
} from "@pluma/contracts/settings";
import type { RpcClientNode } from "../rpc/protocol";
import type { ClinicalHttpClient } from "../rpc/clinical";

export interface AuditEventsQuery {
  readonly search?: string | undefined;
  readonly entityType?: AuditEntityType | undefined;
  readonly excludeReads?: boolean | undefined;
  readonly cursor?: string | undefined;
  readonly snapshot?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit?: number | undefined;
}

function buildAuditEventQueryParams(query: AuditEventsQuery = {}) {
  const params: Record<string, string> = {};
  if (query.search?.trim()) params.search = query.search.trim();
  if (query.entityType) params.entityType = query.entityType;
  if (query.excludeReads !== undefined) params.excludeReads = String(query.excludeReads);
  if (query.cursor) params.cursor = query.cursor;
  if (query.snapshot) params.snapshot = query.snapshot;
  if (query.from) params.from = query.from;
  if (query.to) params.to = query.to;
  if (query.limit !== undefined) params.limit = String(query.limit);
  return params;
}

export function createSettingsOperations(api: RpcClientNode, clinicalApi: ClinicalHttpClient) {
  async function listAuditEvents(query: AuditEventsQuery = {}) {
    const response = await api.api["audit-events"].$get({
      query: buildAuditEventQueryParams({ limit: 50, ...query }),
    });
    return Schema.decodeUnknownSync(auditEventListOutputSchema)(response);
  }

  async function getSettingsStatus() {
    const response = await api.api.settings.status.$get();
    return Schema.decodeUnknownSync(settingsStatusSchema)(response);
  }

  async function getEnvironment(signal?: AbortSignal) {
    const response = await api.api.environment.$get({
      credentials: "omit",
      ...(signal && { signal }),
    });
    return Schema.decodeUnknownSync(plumaEnvironmentResponseSchema)(response);
  }

  async function getAppSettings() {
    const response = await api.api.settings.$get();
    return Schema.decodeUnknownSync(appSettingsSchema)(response);
  }

  async function updateAppSettings(input: Partial<AppSettings>) {
    const response = await api.api.settings.$patch({ json: input });
    return Schema.decodeUnknownSync(appSettingsSchema)(response);
  }

  async function getTelemetryStatus() {
    return Schema.decodeUnknownSync(telemetryStatusSchema)(await api.api.settings.telemetry.$get());
  }

  async function updateTelemetryPreferences(input: TelemetryPreferences) {
    return Schema.decodeUnknownSync(telemetryStatusSchema)(
      await api.api.settings.telemetry.$patch({ json: input }),
    );
  }

  return {
    getTelemetryStatus,
    updateTelemetryPreferences,
    listAuditEvents,
    getSettingsStatus,
    getEnvironment,
    getAppSettings,
    updateAppSettings,
    getAiSettings: clinicalApi.getAiSettings,
    getAiServicesStatus: clinicalApi.getAiServicesStatus,
    updateAiSettings: clinicalApi.updateAiSettings,
  };
}
