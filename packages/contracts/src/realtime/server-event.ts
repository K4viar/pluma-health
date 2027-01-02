import { Struct, Schema } from "effect";
import { clinicalFormDraftTypeSchema } from "../clinical/encounter";
import { plumaEnvironmentSchema, plumaServerStatusSchema } from "../environment";
import { jobProgressSchema, jobSummarySchema } from "../jobs";
import { idSchema, isoDateTimeSchema } from "../shared";

const recordChangedEntitySchema = Schema.Literals([
  "patient",
  "appointment",
  "consultation",
  "encounterDocument",
  "letterhead",
  "documentTemplate",
  "savedPrompt",
  "assistantMemory",
  "knowledgeDocument",
  "clinicalLibraryReview",
  "assistantThread",
  "clinicService",
  "clinicLocation",
  "scheduleAvailability",
  "scheduleBlock",
  "holidayPreference",
  "waitlistEntry",
  "patientGroup",
  "patientExtended",
  "pendingItem",
  "notificationAlert",
  "notificationPreferences",
  "apiKey",
  "mcpServer",
  "googleCalendarBinding",
  "prescription",
  "examOrderItem",
  "examRequest",
  "documentDelivery",
  "returnRequest",
  "patientDocument",
  "medicalCertificate",
  "patientSafetyEntry",
  "clinicalSummary",
  "vitalSigns",
  "labResult",
  "acceptedScore",
  "transcriptFinal",
]);

// Additive refinement: older clients still recognize the consultation event.
const draftIdentity = {
  authorUserId: Schema.String.check(Schema.isMinLength(1)),
  revision: Schema.NullOr(idSchema),
};
const draftChangeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("encounterDraft"), ...draftIdentity }),
  Schema.Struct({
    kind: Schema.Literal("clinicalFormDraft"),
    formType: clinicalFormDraftTypeSchema,
    ...draftIdentity,
  }),
]);

export const plumaServerEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("server.ready"),
    environment: plumaEnvironmentSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("server.status.changed"),
    status: plumaServerStatusSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({ type: Schema.Literal("vault.security.changed") }),
  Schema.Struct({
    type: Schema.Literal("record.changed"),
    entityType: recordChangedEntitySchema,
    draft: Schema.optionalKey(draftChangeSchema),
    entityId: idSchema,
    patientId: Schema.NullOr(idSchema),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("audit.appended"),
    auditEventId: idSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("job.created"),
    job: jobSummarySchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("job.progress"),
    jobId: Schema.String.check(Schema.isMinLength(1)),
    progress: jobProgressSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("job.completed"),
    jobId: idSchema,
    result: Schema.optional(Schema.Unknown),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("job.failed"),
    jobId: idSchema,
    error: Schema.Struct({
      code: Schema.String.check(Schema.isMinLength(1)),
      message: Schema.String.check(Schema.isMinLength(1)),
    }).mapFields(Struct.map(Schema.mutableKey)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("backup.started"),
    jobId: Schema.String.check(Schema.isMinLength(1)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("backup.completed"),
    jobId: Schema.String.check(Schema.isMinLength(1)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("restore.preflight.completed"),
    jobId: Schema.String.check(Schema.isMinLength(1)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("pairing.token.created"),
    tokenId: idSchema,
    expiresAt: isoDateTimeSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("pairing.token.consumed"),
    tokenId: idSchema,
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("ai.settings.changed"),
  }).mapFields(Struct.map(Schema.mutableKey)),
  Schema.Struct({
    type: Schema.Literal("encounter.focus.changed"),
    encounterId: Schema.NullOr(idSchema),
    patientId: Schema.NullOr(idSchema),
    sourceDevice: Schema.NullOr(Schema.Literals(["desktop", "mobile"])),
  }).mapFields(Struct.map(Schema.mutableKey)),
]);

export type PlumaServerEvent = Schema.Schema.Type<typeof plumaServerEventSchema>;
