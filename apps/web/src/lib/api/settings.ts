import { createSettingsOperations } from "@medsuite/client-runtime/operations";
import { api, clinicalApi } from "./client";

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
