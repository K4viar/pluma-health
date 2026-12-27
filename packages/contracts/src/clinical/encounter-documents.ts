import { documentIssueSnapshotSchema } from "./document-issue";
import { documentHeadSchema } from "./document-identity";
import { unsignedDocumentFooter } from "../settings";
import { Schema, Struct } from "effect";
import { withFieldDefault } from "../schema";
import { idSchema, isoDateTimeSchema, jsonValueSchema } from "../shared";
import { richDocumentPurposeSchema } from "./document-purpose-fields";

export const encounterModalitySchema = Schema.Literals(["in_person", "telemedicine"]);

export const encounterDocumentKindSchema = Schema.Literals([
  "anamnesis",
  "evolution",
  "certificate",
  "referral",
  "report",
  "guidance",
  "blank",
  "custom",
]);

export const richTextNodeSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    content: Schema.optional(Schema.Array(jsonValueSchema).pipe(Schema.mutable)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const documentRevisionReason = Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500));
export const encounterDocumentSchema = Schema.Struct({
  issue: Schema.optionalKey(documentIssueSnapshotSchema),
  sourceHead: Schema.optionalKey(documentHeadSchema),
  id: idSchema,
  patientId: idSchema,
  consultationId: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  kind: encounterDocumentKindSchema,
  purpose: Schema.optionalKey(richDocumentPurposeSchema),
  templateId: Schema.NullOr(idSchema),
  contentJson: richTextNodeSchema,
  renderedHtml: Schema.String,
  deliveredAt: Schema.optionalKey(Schema.NullOr(isoDateTimeSchema)),
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  certification: Schema.optionalKey(
    Schema.Struct({
      kind: Schema.Literal("clinician_approved"),
      version: Schema.Int.check(Schema.isGreaterThan(0)),
      approvedAt: isoDateTimeSchema,
      approvedByUserId: Schema.String,
      reason: documentRevisionReason,
    }),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const createEncounterDocumentInputSchema = Schema.Struct({
  requestId: Schema.optional(idSchema),
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  kind: withFieldDefault(encounterDocumentKindSchema, () => "custom" as const),
  templateId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  contentJson: Schema.optional(richTextNodeSchema),
  purpose: Schema.optionalKey(richDocumentPurposeSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateEncounterDocumentInputSchema = Schema.Struct({
  title: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  kind: Schema.optional(encounterDocumentKindSchema),
  contentJson: Schema.optional(richTextNodeSchema),
  purpose: Schema.optionalKey(richDocumentPurposeSchema),
  expectedUpdatedAt: isoDateTimeSchema,
  approval: Schema.optionalKey(
    Schema.Struct({
      action: Schema.Literals(["certify", "amend"]),
      reason: documentRevisionReason,
    }),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const letterheadSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  clinicName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  physicianName: Schema.String.check(Schema.isMaxLength(200)),
  crmUf: Schema.String.check(Schema.isMaxLength(80)),
  clinicAddress: Schema.String.check(Schema.isMaxLength(300)),
  clinicPhone: Schema.String.check(Schema.isMaxLength(80)),
  headerSubtitle: Schema.String.check(Schema.isMaxLength(300)),
  footerText: Schema.String.check(Schema.isMaxLength(1000)),
  logoDataUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024))),
  accentColor: Schema.String.check(Schema.isMaxLength(32)),
  marginMm: Schema.Finite.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(5),
    Schema.isLessThanOrEqualTo(40),
  ),
  isDefault: Schema.Boolean,
  sharedWithClinic: Schema.Boolean,
  ownerUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createLetterheadInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  clinicName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  physicianName: withFieldDefault(Schema.String.check(Schema.isMaxLength(200)), () => ""),
  crmUf: withFieldDefault(Schema.String.check(Schema.isMaxLength(80)), () => ""),
  clinicAddress: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  clinicPhone: withFieldDefault(Schema.String.check(Schema.isMaxLength(80)), () => ""),
  headerSubtitle: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  footerText: withFieldDefault(
    Schema.String.check(Schema.isMaxLength(1000)),
    () => unsignedDocumentFooter,
  ),
  logoDataUrl: withFieldDefault(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024))),
    () => null,
  ),
  accentColor: withFieldDefault(Schema.String.check(Schema.isMaxLength(32)), () => "#0f4c45"),
  marginMm: withFieldDefault(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(40),
    ),
    () => 16,
  ),
  isDefault: withFieldDefault(Schema.Boolean, () => false),
  sharedWithClinic: withFieldDefault(Schema.Boolean, () => true),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateLetterheadInputSchema = Schema.Struct({
  name: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160))),
  clinicName: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  physicianName: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  crmUf: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  clinicAddress: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  clinicPhone: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
  headerSubtitle: Schema.optional(Schema.String.check(Schema.isMaxLength(300))),
  footerText: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
  logoDataUrl: Schema.optional(
    Schema.NullOr(Schema.String.check(Schema.isMaxLength(2 * 1024 * 1024))),
  ),
  accentColor: Schema.optional(Schema.String.check(Schema.isMaxLength(32))),
  marginMm: Schema.optional(
    Schema.Finite.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(5),
      Schema.isLessThanOrEqualTo(40),
    ),
  ),
  isDefault: Schema.optional(Schema.Boolean),
  sharedWithClinic: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));

export const globalEncounterListQuerySchema = Schema.Struct({
  search: Schema.optional(Schema.String.check(Schema.isMaxLength(160))),
  month: Schema.optional(Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}$/u))),
  status: Schema.optional(Schema.Literals(["in_progress", "completed"])),
  patientId: Schema.optional(idSchema),
  sort: Schema.optional(Schema.Literals(["recent", "oldest", "patient"])),
}).mapFields(Struct.map(Schema.mutableKey));

export type EncounterModality = Schema.Schema.Type<typeof encounterModalitySchema>;
export type EncounterDocumentKind = Schema.Schema.Type<typeof encounterDocumentKindSchema>;
export type EncounterDocument = Schema.Schema.Type<typeof encounterDocumentSchema>;
export type CreateEncounterDocumentInput = Schema.Schema.Type<
  typeof createEncounterDocumentInputSchema
>;
export type UpdateEncounterDocumentInput = Schema.Schema.Type<
  typeof updateEncounterDocumentInputSchema
>;
export type Letterhead = Schema.Schema.Type<typeof letterheadSchema>;
export type CreateLetterheadInput = Schema.Schema.Type<typeof createLetterheadInputSchema>;
export type UpdateLetterheadInput = Schema.Schema.Type<typeof updateLetterheadInputSchema>;
export type GlobalEncounterListQuery = Schema.Schema.Type<typeof globalEncounterListQuerySchema>;
