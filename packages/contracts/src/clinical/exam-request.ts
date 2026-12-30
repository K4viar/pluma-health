import { documentIssueSnapshotSchema } from "./document-issue";
import { documentHeadSchema } from "./document-identity";
import { hasUpdateFields } from "../schema";
import { withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema } from "../shared";
import { examRequestPurposeSchema } from "./document-purpose-fields";

export const examRequestSchema = Schema.Struct({
  issue: Schema.optionalKey(documentIssueSnapshotSchema),
  sourceHead: Schema.optionalKey(documentHeadSchema),
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  outsideEncounterReason: Schema.NullOr(Schema.String),
  purpose: Schema.optionalKey(examRequestPurposeSchema),
  requestedExams: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)))
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(1)),
  clinicalIndication: Schema.String,
  notes: Schema.String,
  deliveredAt: Schema.optionalKey(Schema.NullOr(isoDateTimeSchema)),
  signatureDigital: Schema.String,
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createExamRequestInputSchema = Schema.Struct({
  expectedDraftRevision: Schema.optional(Schema.NullOr(idSchema)),
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: Schema.optional(Schema.NullOr(idSchema)),
  outsideEncounterReason: withFieldDefault(
    Schema.NullOr(Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000))),
    () => null,
  ),
  requestedExams: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)))
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(1)),
  clinicalIndication: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(4000)), () => ""),
}).mapFields(Struct.map(Schema.mutableKey));

const examRequestUpdate = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  requestedExams: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)))
      .pipe(Schema.mutable)
      .check(Schema.isMinLength(1)),
  ),
  clinicalIndication: Schema.optional(
    Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(2000)),
  ),
  notes: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
}).mapFields(Struct.map(Schema.mutableKey));
export const updateExamRequestInputSchema = examRequestUpdate.check(
  Schema.makeFilter(
    (value) => hasUpdateFields(examRequestUpdate.fields, value, "expectedUpdatedAt"),
    {
      message: "Informe ao menos uma alteração",
    },
  ),
);

export const examRequestListQuerySchema = Schema.Struct({
  patientId: idSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const examRequestOutputSchema = Schema.Struct({
  examRequest: examRequestSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const examRequestListOutputSchema = Schema.Struct({
  examRequests: Schema.Array(examRequestSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type ExamRequest = Schema.Schema.Type<typeof examRequestSchema>;
export type CreateExamRequestInput = Schema.Schema.Type<typeof createExamRequestInputSchema>;
export type UpdateExamRequestInput = Schema.Schema.Type<typeof updateExamRequestInputSchema>;
