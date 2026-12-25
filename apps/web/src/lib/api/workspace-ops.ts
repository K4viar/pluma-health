import { carePlanViewSchema, type CarePlanCommand } from "@pluma/contracts/clinical/care-plan";
import { returnReviewSchema } from "@pluma/contracts/clinical/return-review";
import { Schema, Struct } from "effect";
import { requestJson, type RpcMethod } from "@pluma/client-runtime/rpc";
import { TransportError } from "@pluma/contracts/errors";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import {
  apiKeyRecordSchema,
  googleCalendarChoicesSchema,
  googleCalendarConsentSchema,
  googleCalendarIntegrationSchema,
  googleCalendarJobSchema,
  mcpServerConfigSchema,
  notificationAlertSchema,
  notificationPreferencesSchema,
  patientCompletenessSummarySchema,
  patientExtendedProfileSchema,
  patientGroupSchema,
  pendingItemSchema,
  trashItemSummarySchema,
} from "@pluma/contracts/clinical/workspace-ops";
import type {
  CreateApiKeyInput,
  CreateMcpServerInput,
  CreatePatientGroupInput,
  CreatePendingItemInput,
  GoogleCalendarSettings,
  NotificationAlert,
  NotificationPreferences,
  PendingItem,
  TrashEntityType,
  UpsertPatientExtendedProfileInput,
} from "@pluma/contracts/clinical/workspace-ops";
import { clientRuntime } from "../../connection/runtime";
import { getAccessEpoch } from "../access-scope";
import { getActiveApiBaseUrl } from "./client";

export const workspaceKey = (...parts: (string | number | null)[]) =>
  ["private", clientRuntime.authorization.getAccessScope().epoch, "workspace", ...parts] as const;
export const workspaceRefresh = 30_000;

async function apiFetch<A, I>(
  schema: Schema.Codec<A, I>,
  path: string,
  method: RpcMethod = "$get",
  json?: unknown,
  query?: Record<string, string | undefined>,
  signal?: AbortSignal,
) {
  const epoch = getAccessEpoch();
  const base = getActiveApiBaseUrl();
  if (epoch === null) throw new TransportError({ status: 401, message: "A sessão foi encerrada." });
  const result = await requestJson(
    base,
    ["api", ...path.split("/")],
    method,
    {
      ...(json === undefined ? {} : { json }),
      ...(query ? { query } : {}),
      ...(signal ? { signal, timeoutMs: 15_000 } : {}),
    },
    clientRuntime.http.fetch,
    undefined,
    clientRuntime.http.run,
  );
  if (getAccessEpoch() !== epoch || getActiveApiBaseUrl() !== base)
    throw new TransportError({ status: 401, message: "A sessão foi encerrada." });
  const decoded = Schema.decodeUnknownResult(schema)(result);
  if (decoded._tag === "Success") return decoded.success;
  throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

const groupResult = Schema.Struct({ group: patientGroupSchema });
const groupsResult = Schema.Struct({ groups: Schema.Array(patientGroupSchema) });
const profileResult = Schema.Struct({ profile: patientExtendedProfileSchema });
const pendingResult = Schema.Struct({ item: pendingItemSchema });
const pendingsResult = Schema.Struct({ items: Schema.Array(pendingItemSchema) });
const alertsResult = Schema.Struct({ alerts: Schema.Array(notificationAlertSchema) });
const alertResult = Schema.Struct({ alert: notificationAlertSchema });
const preferencesResult = Schema.Struct({ preferences: notificationPreferencesSchema });
const trashResult = Schema.Struct({ items: Schema.Array(trashItemSummarySchema) });
const publicKey = apiKeyRecordSchema.mapFields(Struct.omit(["tokenHash"]));
const keyResult = Schema.Struct({ key: publicKey, token: Schema.String });
const keysResult = Schema.Struct({ keys: Schema.Array(publicKey) });
const publicServer = mcpServerConfigSchema
  .mapFields(Struct.omit(["authHeaderSecret"]))
  .pipe(Schema.fieldsAssign({ hasSecret: Schema.Boolean }));
const serverResult = Schema.Struct({ server: publicServer });
const serversResult = Schema.Struct({ servers: Schema.Array(publicServer) });
const testResult = Schema.Struct({
  server: publicServer,
  discoveredTools: Schema.Array(Schema.String),
});
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const completeness = patientCompletenessSummarySchema;
const directoryResult = NativePatientSearchResultSchema.pipe(
  Schema.fieldsAssign({ completeness: Schema.optionalKey(completeness) }),
);
export type PatientMissingField = keyof typeof completeness.Type;
export type PendingScope = "mine" | "area" | "all";
export type PublicMcpServer = typeof publicServer.Type;
export type NotificationPreferenceInput = Omit<
  NotificationPreferences,
  "id" | "userId" | "updatedAt"
>;

export const workspaceApi = {
  carePlan: (patientId: string) => apiFetch(carePlanViewSchema, `patients/${patientId}/care-plan`),
  confirmCarePlan: (patientId: string, input: CarePlanCommand) =>
    apiFetch(carePlanViewSchema, `patients/${patientId}/care-plan`, "$post", input),
  returnReview: (patientId: string, consultationId: string) =>
    apiFetch(returnReviewSchema, `patients/${patientId}/return-review`, "$get", undefined, {
      consultationId,
    }),

  listPatients: (
    input: {
      search: string;
      order: "recent" | "name";
      groupId?: string;
      missing?: PatientMissingField;
      includeCompleteness?: boolean;
      limit: number;
      offset: number;
    },
    signal?: AbortSignal,
  ) => apiFetch(directoryResult, "patient-directory/search", "$post", input, undefined, signal),
  listGroups: () => apiFetch(groupsResult, "patient-groups"),
  createGroup: (input: Partial<CreatePatientGroupInput> & Pick<CreatePatientGroupInput, "name">) =>
    apiFetch(groupResult, "patient-groups", "$post", input),
  updateGroup: (id: string, patch: Partial<CreatePatientGroupInput>) =>
    apiFetch(groupResult, `patient-groups/${id}`, "$patch", patch),
  deleteGroup: (id: string) => apiFetch(ok, `patient-groups/${id}`, "$delete"),
  groupMembers: (id: string, patientIds: string[], action: "add" | "remove") =>
    apiFetch(groupResult, `patient-groups/${id}/members`, "$post", { patientIds, action }),
  getExtended: (id: string) => apiFetch(profileResult, `patients/${id}/extended`),
  saveExtended: (id: string, input: UpsertPatientExtendedProfileInput) =>
    apiFetch(profileResult, `patients/${id}/extended`, "$put", input),
  archive: (id: string, reason: string) =>
    apiFetch(profileResult, `patients/${id}/archive`, "$post", { reason }),
  listPending: (
    filter: {
      scope?: PendingScope;
      search?: string;
      status?: PendingItem["status"];
      patientId?: string;
    } = {},
    signal?: AbortSignal,
  ) => apiFetch(pendingsResult, "pending-items", "$get", undefined, filter, signal),
  createPending: (input: Partial<CreatePendingItemInput> & Pick<CreatePendingItemInput, "title">) =>
    apiFetch(pendingResult, "pending-items", "$post", input),
  updatePending: (
    id: string,
    input: Partial<CreatePendingItemInput> & { status?: PendingItem["status"] },
  ) => apiFetch(pendingResult, `pending-items/${id}`, "$patch", input),
  trashPending: (id: string, reason: string) =>
    apiFetch(ok, `pending-items/${id}`, "$delete", { reason }),
  listAlerts: () => apiFetch(alertsResult, "notifications"),
  createAlert: (input: Omit<NotificationAlert, "id" | "readAt" | "createdAt">) =>
    apiFetch(alertsResult, "notifications", "$post", input),
  readAlert: (id: string) => apiFetch(alertResult, `notifications/${id}/read`, "$post"),
  readAllAlerts: () => apiFetch(ok, "notifications/read-all", "$post"),
  getPreferences: () => apiFetch(preferencesResult, "notifications/preferences"),
  savePreferences: (input: NotificationPreferenceInput) =>
    apiFetch(preferencesResult, "notifications/preferences", "$put", input),
  trashAppointment: (id: string, reason: string) =>
    apiFetch(ok, `appointments/${id}`, "$delete", { reason }),
  listTrash: (filter: { entityType?: TrashEntityType; search?: string } = {}) =>
    apiFetch(trashResult, "trash", "$get", undefined, filter),
  restore: (entityType: TrashEntityType, entityId: string) =>
    apiFetch(ok, "trash/restore", "$post", { entityType, entityId }),
  listKeys: () => apiFetch(keysResult, "integrations/api-keys"),
  createKey: (input: CreateApiKeyInput) =>
    apiFetch(keyResult, "integrations/api-keys", "$post", input),
  revokeKey: (id: string) => apiFetch(ok, `integrations/api-keys/${id}`, "$delete"),
  listMcp: () => apiFetch(serversResult, "integrations/mcp-servers"),
  createMcp: (input: CreateMcpServerInput) =>
    apiFetch(serverResult, "integrations/mcp-servers", "$post", input),
  updateMcp: (id: string, input: Partial<CreateMcpServerInput>) =>
    apiFetch(serverResult, `integrations/mcp-servers/${id}`, "$patch", input),
  deleteMcp: (id: string) => apiFetch(ok, `integrations/mcp-servers/${id}`, "$delete"),
  testMcp: (id: string) => apiFetch(testResult, `integrations/mcp-servers/${id}/test`, "$post"),
  getCalendar: () => apiFetch(googleCalendarIntegrationSchema, "integrations/google-calendar"),
  connectCalendar: () =>
    apiFetch(googleCalendarConsentSchema, "integrations/google-calendar/connect", "$post"),
  listCalendars: () =>
    apiFetch(googleCalendarChoicesSchema, "integrations/google-calendar/calendars"),
  saveCalendar: (input: GoogleCalendarSettings) =>
    apiFetch(googleCalendarIntegrationSchema, "integrations/google-calendar", "$put", input),
  syncCalendar: (requestId: string) =>
    apiFetch(googleCalendarJobSchema, "integrations/google-calendar/sync", "$post", { requestId }),
  disconnectCalendar: () =>
    apiFetch(googleCalendarIntegrationSchema, "integrations/google-calendar/disconnect", "$post"),
  exportCase: (id: string) =>
    apiFetch(
      Schema.Record(Schema.String, Schema.Unknown),
      `exports/patients/${id}/anonymized-case`,
      "$post",
      { confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA" },
    ),
};
