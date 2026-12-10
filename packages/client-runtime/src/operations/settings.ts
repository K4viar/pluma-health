import { Schema } from "effect";
import { auditEventListOutputSchema } from "@medsuite/contracts/audit";
import { plumaEnvironmentResponseSchema } from "@medsuite/contracts/environment";
import type { AppSettings, TelemetryPreferences } from "@medsuite/contracts/settings";
import {
  appSettingsSchema,
  settingsStatusSchema,
  telemetryStatusSchema,
} from "@medsuite/contracts/settings";
import type { RpcClientNode } from "../rpc/protocol";
import type { ClinicalHttpClient } from "../rpc/clinical";

export function createSettingsOperations(api: RpcClientNode, clinicalApi: ClinicalHttpClient) {
  async function listAuditEvents() {
    const response = await api.api["audit-events"].$get({ query: { limit: "100" } });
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
