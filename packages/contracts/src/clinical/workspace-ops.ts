import { examOrderOriginSchema, examOrderStatusSchema } from "./exam-order-tracking";
import { Schema, Struct } from "effect";
import { patientCareGoalSchema, patientCareInterventionSchema } from "./care-plan";
export { patientCareGoalSchema } from "./care-plan";
import { withFieldDefault } from "../schema";
import { idSchema, isoDateTimeSchema, localDateSchema } from "../shared";

export const patientPhoneSchema = Schema.Struct({
  countryCode: Schema.String.check(Schema.isMaxLength(8)),
  number: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(40)),
  kind: Schema.Literals(["mobile", "home", "work", "whatsapp", "other"]),
  note: Schema.String.check(Schema.isMaxLength(160)),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientCompanionSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  relationship: Schema.String.check(Schema.isMaxLength(80)),
  phone: Schema.String.check(Schema.isMaxLength(40)),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientVaccineSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  dose: Schema.String.check(Schema.isMaxLength(80)),
  administeredOn: Schema.NullOr(localDateSchema),
  notes: Schema.String.check(Schema.isMaxLength(300)),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientGroupSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  color: Schema.String.check(Schema.isMaxLength(32)),
  description: Schema.String.check(Schema.isMaxLength(300)),
  patientIds: Schema.Array(idSchema).pipe(Schema.mutable),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createPatientGroupInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  color: withFieldDefault(Schema.String.check(Schema.isMaxLength(32)), () => "sage"),
  description: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  patientIds: withFieldDefault(Schema.Array(idSchema).pipe(Schema.mutable), () => []),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientExtendedProfileSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  cns: Schema.String.check(Schema.isMaxLength(32)),
  maritalStatus: Schema.String.check(Schema.isMaxLength(60)),
  cep: Schema.String.check(Schema.isMaxLength(16)),
  additionalPhones: Schema.Array(patientPhoneSchema).pipe(Schema.mutable),
  acquisitionChannel: Schema.String.check(Schema.isMaxLength(120)),
  acquisitionDetails: Schema.String.check(Schema.isMaxLength(300)),
  familyHistory: Schema.String.check(Schema.isMaxLength(4000)),
  companions: Schema.Array(patientCompanionSchema).pipe(Schema.mutable),
  vaccines: Schema.Array(patientVaccineSchema).pipe(Schema.mutable),
  careGoals: Schema.Array(patientCareGoalSchema).pipe(Schema.mutable),
  careInterventions: Schema.optionalKey(
    Schema.Array(patientCareInterventionSchema).pipe(Schema.mutable),
  ),
  consentNotes: Schema.String.check(Schema.isMaxLength(2000)),
  archivedAt: Schema.NullOr(isoDateTimeSchema),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

const completenessCount = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
export const patientCompletenessSummarySchema = Schema.Struct({
  birth: completenessCount,
  address: completenessCount,
  phone: completenessCount,
  email: completenessCount,
}).mapFields(Struct.map(Schema.mutableKey));
export type PatientCompletenessSummary = Schema.Schema.Type<
  typeof patientCompletenessSummarySchema
>;

export const upsertPatientExtendedProfileInputSchema = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  cns: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
  maritalStatus: Schema.optional(Schema.String.check(Schema.isMaxLength(60))),
  cep: Schema.optional(Schema.String.check(Schema.isMaxLength(16))),
  additionalPhones: Schema.optional(Schema.Array(patientPhoneSchema).pipe(Schema.mutable)),
  acquisitionChannel: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  acquisitionDetails: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  familyHistory: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  companions: Schema.optional(Schema.Array(patientCompanionSchema).pipe(Schema.mutable)),
  vaccines: Schema.optional(Schema.Array(patientVaccineSchema).pipe(Schema.mutable)),
  careGoals: Schema.optional(Schema.Array(patientCareGoalSchema).pipe(Schema.mutable)),
  consentNotes: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  archivedAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
}).mapFields(Struct.map(Schema.mutableKey));

export const pendingItemAreaSchema = Schema.Literals([
  "clinical",
  "schedule",
  "documentation",
  "administrative",
]);

export const pendingItemStatusSchema = Schema.Literals(["open", "done"]);

export const pendingItemSchema = Schema.Struct({
  id: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  description: Schema.String.check(Schema.isMaxLength(2000)),
  area: pendingItemAreaSchema,
  origin: Schema.optionalKey(examOrderOriginSchema),
  trackingStatus: Schema.optionalKey(examOrderStatusSchema),
  status: pendingItemStatusSchema,
  priority: Schema.Literals(["low", "medium", "high"]),
  assigneeUserId: Schema.NullOr(Schema.String),
  patientId: Schema.NullOr(idSchema),
  consultationId: Schema.NullOr(idSchema),
  dueAt: Schema.NullOr(isoDateTimeSchema),
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createPendingItemInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  description: withFieldDefault(Schema.String.check(Schema.isMaxLength(2000)), () => ""),
  area: withFieldDefault(pendingItemAreaSchema, () => "clinical" as const),
  priority: withFieldDefault(Schema.Literals(["low", "medium", "high"]), () => "medium" as const),
  assigneeUserId: withFieldDefault(Schema.NullOr(Schema.String), () => null),
  patientId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  consultationId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  dueAt: withFieldDefault(Schema.NullOr(isoDateTimeSchema), () => null),
}).mapFields(Struct.map(Schema.mutableKey));

export const notificationCategorySchema = Schema.Literals([
  "encounter",
  "schedule",
  "clinical",
  "administration",
  "audit",
  "deadline",
]);

export const notificationAlertSchema = Schema.Struct({
  id: idSchema,
  category: notificationCategorySchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  body: Schema.String.check(Schema.isMaxLength(1000)),
  targetUserId: Schema.NullOr(Schema.String),
  href: Schema.NullOr(Schema.String.check(Schema.isMaxLength(300))),
  readAt: Schema.NullOr(isoDateTimeSchema),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const notificationRuleTimingSchema = Schema.Struct({
  onReceive: Schema.Boolean,
  open15m: Schema.Boolean,
  open1h: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

export const notificationPreferencesSchema = Schema.Struct({
  id: idSchema,
  userId: Schema.String,
  browserEnabled: Schema.Boolean,
  bellSoundEnabled: Schema.Boolean,
  dailySummaryEnabled: Schema.Boolean,
  dailySummaryTime: Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)),
  rules: Schema.Struct({
    encounter: notificationRuleTimingSchema,
    schedule: notificationRuleTimingSchema,
    clinical: notificationRuleTimingSchema,
    administration: notificationRuleTimingSchema,
    audit: notificationRuleTimingSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  deadlines: Schema.Struct({
    halfway: Schema.Boolean,
    quarterRemaining: Schema.Boolean,
    onDue: Schema.Boolean,
  }).mapFields(Struct.map(Schema.mutableKey)),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const trashEntityTypeSchema = Schema.Literals([
  "patient",
  "consultation",
  "encounterDocument",
  "documentTemplate",
  "savedPrompt",
  "assistantThread",
  "appointment",
  "pendingItem",
]);

export const trashItemSummarySchema = Schema.Struct({
  entityType: trashEntityTypeSchema,
  entityId: idSchema,
  title: Schema.String,
  subtitle: Schema.String,
  deletedAt: isoDateTimeSchema,
  deletedByName: Schema.String,
  reason: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export const apiKeyScopeSchema = Schema.Literals([
  "patients:read",
  "patients:write",
  "appointments:read",
  "appointments:write",
  "encounters:read",
  "encounters:write",
  "library:read",
  "library:write",
  "assistant:read",
  "assistant:write",
  "medcalc:evaluate",
  "audit:read",
]);

export const apiKeyRecordSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  keyType: Schema.Literals(["member", "system"]),
  ownerUserId: Schema.String,
  tokenPrefix: Schema.String,
  tokenHash: Schema.optionalKey(Schema.String),
  scopes: Schema.Array(apiKeyScopeSchema).pipe(Schema.mutable),
  revokedAt: Schema.NullOr(isoDateTimeSchema),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createApiKeyInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  keyType: withFieldDefault(Schema.Literals(["member", "system"]), () => "member" as const),
  scopes: Schema.Array(apiKeyScopeSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export const mcpServerConfigSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  authHeaderSecret: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  active: Schema.Boolean,
  allowAllFutureTools: Schema.Boolean,
  allowedTools: Schema.Array(Schema.String).pipe(Schema.mutable),
  lastTestedAt: Schema.NullOr(isoDateTimeSchema),
  lastTestStatus: Schema.NullOr(Schema.Literals(["ok", "error"])),
  lastTestMessage: Schema.String.check(Schema.isMaxLength(500)),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createMcpServerInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  authHeaderSecret: withFieldDefault(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
    () => null,
  ),
  active: withFieldDefault(Schema.Boolean, () => true),
  allowAllFutureTools: withFieldDefault(Schema.Boolean, () => false),
  allowedTools: withFieldDefault(Schema.Array(Schema.String).pipe(Schema.mutable), () => []),
}).mapFields(Struct.map(Schema.mutableKey));

export const googleCalendarDirections = [
  "pull_busy_blocks",
  "push_busy_blocks",
  "bidirectional_busy_only",
] as const;
export const googleCalendarDirectionSchema = Schema.Literals(googleCalendarDirections);

const googleCalendarIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
  Schema.isPattern(/^(?!\.{1,2}$)[^\s/?#%\\]+$/u),
);
export const googleCalendarSettingsSchema = Schema.Struct({
  calendarId: googleCalendarIdSchema,
  direction: googleCalendarDirectionSchema,
  syncBusyBlocksOnly: Schema.Literal(true),
});
export const googleCalendarStatusSchema = Schema.Literals([
  "disconnected",
  "connected",
  "token_expired",
  "error",
]);
export const googleCalendarBindingSchema = Schema.Struct({
  id: idSchema,
  userId: Schema.String,
  status: googleCalendarStatusSchema,
  calendarId: Schema.NullOr(googleCalendarIdSchema),
  direction: googleCalendarDirectionSchema,
  syncBusyBlocksOnly: Schema.Literal(true),
  lastSyncedAt: Schema.NullOr(isoDateTimeSchema),
  lastError: Schema.NullOr(Schema.String),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const googleCalendarIntegrationSchema = Schema.Struct({
  configured: Schema.Boolean,
  status: googleCalendarStatusSchema,
  binding: Schema.NullOr(googleCalendarBindingSchema),
  authorizing: Schema.Boolean,
  syncing: Schema.Boolean,
  lastError: Schema.NullOr(Schema.String),
});
export const googleCalendarChoicesSchema = Schema.Array(
  Schema.Struct({
    id: googleCalendarIdSchema,
    label: Schema.String,
    writable: Schema.Boolean,
    primary: Schema.Boolean,
  }),
);
export const googleCalendarConsentSchema = Schema.Struct({
  authorizationUrl: Schema.String.check(
    Schema.makeFilter((value) => {
      try {
        const url = new URL(value);
        return (
          url.origin === "https://accounts.google.com" &&
          url.pathname === "/o/oauth2/v2/auth" &&
          !url.username &&
          !url.password &&
          !url.hash
        );
      } catch {
        return false;
      }
    }),
  ),
});
export const googleCalendarSyncRequestSchema = Schema.Struct({ requestId: idSchema });
export const googleCalendarJobSchema = Schema.Struct({ jobId: idSchema });
export type GoogleCalendarSettings = typeof googleCalendarSettingsSchema.Type;
export type GoogleCalendarIntegration = typeof googleCalendarIntegrationSchema.Type;
export type GoogleCalendarDirection = typeof googleCalendarDirectionSchema.Type;

export type PatientPhone = Schema.Schema.Type<typeof patientPhoneSchema>;
export type PatientGroup = Schema.Schema.Type<typeof patientGroupSchema>;
export type CreatePatientGroupInput = Schema.Schema.Type<typeof createPatientGroupInputSchema>;
export type PatientExtendedProfile = Schema.Schema.Type<typeof patientExtendedProfileSchema>;
export type UpsertPatientExtendedProfileInput = Schema.Schema.Type<
  typeof upsertPatientExtendedProfileInputSchema
>;
export type PendingItem = Schema.Schema.Type<typeof pendingItemSchema>;
export type CreatePendingItemInput = Schema.Schema.Type<typeof createPendingItemInputSchema>;
export type NotificationAlert = Schema.Schema.Type<typeof notificationAlertSchema>;
export type NotificationPreferences = Schema.Schema.Type<typeof notificationPreferencesSchema>;
export type TrashEntityType = Schema.Schema.Type<typeof trashEntityTypeSchema>;
export type TrashItemSummary = Schema.Schema.Type<typeof trashItemSummarySchema>;
export type ApiKeyScope = Schema.Schema.Type<typeof apiKeyScopeSchema>;
export type ApiKeyRecord = Schema.Schema.Type<typeof apiKeyRecordSchema>;
export type CreateApiKeyInput = Schema.Schema.Type<typeof createApiKeyInputSchema>;
export type McpServerConfig = Schema.Schema.Type<typeof mcpServerConfigSchema>;
export type CreateMcpServerInput = Schema.Schema.Type<typeof createMcpServerInputSchema>;
export type GoogleCalendarBinding = Schema.Schema.Type<typeof googleCalendarBindingSchema>;
