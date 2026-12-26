import { documentHeadSchema } from "../clinical/document-identity";
import { Schema, Struct } from "effect";
import { withFieldDefault } from "../schema";
import { idSchema, isoDateTimeSchema } from "../shared";
import { SemanticFieldKind, SemanticFieldStatus, SemanticFieldValue } from "./semantic-fields";

export const assistantEffortSchema = Schema.Literals(["low", "medium", "high"]);

export const assistantQuickActionSchema = Schema.Literals([
  "clinical_support",
  "medications",
  "guidance",
  "documents",
  "files_reports",
  "general",
]);

export const assistantMessageRoleSchema = Schema.Literals(["user", "assistant"]);

export const assistantCitationSchema = Schema.Struct({
  sourceKind: Schema.Literals(["knowledge_base", "medcalc", "chart", "transcript"]),
  sourceId: Schema.String,
  title: Schema.String,
  excerpt: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

const overviewSnapshot = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
export const overviewOriginSchema = Schema.Struct({
  kind: Schema.Literals([
    "clinicalSummary",
    "patientSafetyEntry",
    "consultation",
    "labResult",
    "vitalSigns",
    "examOrderItem",
    "patientExtended",
  ]),
  sourceId: idSchema,
  sourceHead: documentHeadSchema,
  field: Schema.NonEmptyString,
  rowId: Schema.optionalKey(idSchema),
});
export type OverviewOrigin = typeof overviewOriginSchema.Type;
export const overviewFollowUpSchema = Schema.Struct({
  kind: Schema.Literals(["exam", "goal", "intervention"]),
  title: Schema.NonEmptyString,
  status: Schema.NonEmptyString,
  due: Schema.NullOr(Schema.String),
  origin: overviewOriginSchema,
  order: Schema.optionalKey(
    Schema.Struct({
      id: idSchema,
      issuedHead: documentHeadSchema,
      occurrence: Schema.Int,
      evidence: Schema.Array(
        Schema.Struct({
          id: idSchema,
          kind: Schema.Literals(["labResult", "patientDocument"]),
          sourceHead: documentHeadSchema,
        }),
      ),
    }),
  ),
});
export type OverviewFollowUp = typeof overviewFollowUpSchema.Type;
export const patientOverviewVersionSchema = Schema.Struct({ snapshot: overviewSnapshot });
export const patientOverviewSummarySchema = Schema.Struct({
  snapshot: overviewSnapshot,
  generatedAt: isoDateTimeSchema,
  includedSources: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  omittedSources: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  truncatedSources: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  followUps: Schema.Array(overviewFollowUpSchema).check(Schema.isMaxLength(24)),
  selection: Schema.Literal("source-slots-v1"),
  items: Schema.Array(
    Schema.Struct({
      origin: overviewOriginSchema,
      text: Schema.NonEmptyString,
      citations: Schema.Array(assistantCitationSchema).check(Schema.isMinLength(1)),
    }),
  ),
});
export type PatientOverviewSummary = typeof patientOverviewSummarySchema.Type;
export const patientOverviewRequestSchema = Schema.Struct({
  knownSnapshot: Schema.optional(overviewSnapshot),
});
export const patientOverviewResponseSchema = Schema.Union([
  patientOverviewSummarySchema,
  Schema.Struct({ unchanged: Schema.Literal(true), snapshot: overviewSnapshot }),
]);

export const assistantAttachmentSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  mimeType: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  excerpt: Schema.String.check(Schema.isMaxLength(40000)),
}).mapFields(Struct.map(Schema.mutableKey));

export const assistantMessageSchema = Schema.Struct({
  id: idSchema,
  role: assistantMessageRoleSchema,
  content: Schema.String,
  effort: assistantEffortSchema,
  quickAction: assistantQuickActionSchema,
  citations: Schema.Array(assistantCitationSchema).pipe(Schema.mutable),
  attachments: Schema.Array(assistantAttachmentSchema).pipe(Schema.mutable),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const assistantThreadSchema = Schema.Struct({
  id: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  patientId: Schema.NullOr(idSchema),
  consultationId: Schema.NullOr(idSchema),
  ownerUserId: Schema.String,
  messages: Schema.Array(assistantMessageSchema).pipe(Schema.mutable),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

// Only negotiated clients receive a revision or compact receipt. Older hubs return a plain thread.
export const assistantSnapshotSchema = Schema.Struct({
  ...assistantThreadSchema.fields,
  revision: Schema.optionalKey(idSchema),
});
export const assistantTurnReceiptSchema = Schema.Struct({
  kind: Schema.Literal("assistant.turn.v1"),
  baseRevision: idSchema,
  messageCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
  thread: Schema.Struct({
    ...assistantThreadSchema.mapFields(Struct.omit(["messages"])).fields,
    revision: idSchema,
  }),
  messages: Schema.Tuple([assistantMessageSchema, assistantMessageSchema]),
});
export const assistantSendResultSchema = Schema.Union([
  assistantTurnReceiptSchema,
  assistantSnapshotSchema,
]);
export type AssistantSnapshot = typeof assistantSnapshotSchema.Type;
export type AssistantTurnReceipt = typeof assistantTurnReceiptSchema.Type;

export const createAssistantThreadInputSchema = Schema.Struct({
  title: withFieldDefault(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
    () => "Nova conversa",
  ),
  patientId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  consultationId: withFieldDefault(Schema.NullOr(idSchema), () => null),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateAssistantThreadInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
}).mapFields(Struct.map(Schema.mutableKey));

export const sendAssistantMessageInputSchema = Schema.Struct({
  content: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20000)),
  effort: withFieldDefault(assistantEffortSchema, () => "low" as const),
  quickAction: withFieldDefault(assistantQuickActionSchema, () => "general" as const),
  promptId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  attachments: withFieldDefault(
    Schema.Array(assistantAttachmentSchema).pipe(Schema.mutable),
    () => [],
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const assistantDocumentAssistInputSchema = Schema.Struct({
  expectedAiChoiceAt: Schema.optional(Schema.NullOr(isoDateTimeSchema)),
  consultationId: idSchema,
  documentTitle: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  templateField: Schema.optional(
    Schema.Struct({
      kind: Schema.optional(SemanticFieldKind),
      label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
      instruction: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
    }),
  ),
  currentText: Schema.String.check(Schema.isMaxLength(40000)),
  instruction: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  effort: withFieldDefault(assistantEffortSchema, () => "medium" as const),
}).mapFields(Struct.map(Schema.mutableKey));

export const assistantDocumentAssistOutputSchema = Schema.Struct({
  fieldStatus: Schema.optional(SemanticFieldStatus),
  fieldValue: Schema.optional(SemanticFieldValue),
  proposedText: Schema.String,
  summary: Schema.String,
  citations: Schema.Array(assistantCitationSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type AssistantEffort = Schema.Schema.Type<typeof assistantEffortSchema>;
export type AssistantQuickAction = Schema.Schema.Type<typeof assistantQuickActionSchema>;
export type AssistantCitation = Schema.Schema.Type<typeof assistantCitationSchema>;
export type AssistantAttachment = Schema.Schema.Type<typeof assistantAttachmentSchema>;
export type AssistantMessage = Schema.Schema.Type<typeof assistantMessageSchema>;
export type AssistantThread = Schema.Schema.Type<typeof assistantThreadSchema>;
export type CreateAssistantThreadInput = Schema.Schema.Type<
  typeof createAssistantThreadInputSchema
>;
export type SendAssistantMessageInput = Schema.Schema.Type<typeof sendAssistantMessageInputSchema>;
export type AssistantDocumentAssistInput = Schema.Schema.Type<
  typeof assistantDocumentAssistInputSchema
>;
export type AssistantDocumentAssistOutput = Schema.Schema.Type<
  typeof assistantDocumentAssistOutputSchema
>;
