import { documentHeadSchema } from "./document-identity";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema, jsonValueSchema } from "../shared";

const revisionEntityTypeSchema = Schema.Literals([
  "consultation",
  "encounterDocument",
  "prescription",
  "examRequest",
  "examOrderItem",
  "medicalCertificate",
  "clinicalSummary",
  "patientSafetyEntry",
  "patientCarePlan",
  "labResult",
  "vitalSigns",
  "patient",
]);

export const clinicalRevisionSchema = Schema.Struct({
  id: idSchema,
  sourceHead: Schema.optionalKey(documentHeadSchema),
  entityType: revisionEntityTypeSchema,
  entityId: Schema.String,
  patientId: Schema.NullOr(idSchema),
  consultationId: Schema.NullOr(idSchema),
  actorUserId: Schema.NullOr(Schema.String),
  reason: Schema.String,
  conflictStatus: Schema.optionalKey(Schema.Literal("pending-review")),
  previousSnapshot: Schema.NullOr(jsonValueSchema),
  nextSnapshot: Schema.NullOr(jsonValueSchema),
  auditEventId: Schema.NullOr(idSchema),
  createdAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalRevisionListQuerySchema = Schema.Struct({
  entityType: revisionEntityTypeSchema,
  entityId: Schema.String.check(Schema.isMinLength(1)),
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalRevisionListOutputSchema = Schema.Struct({
  revisions: Schema.Array(clinicalRevisionSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type RevisionEntityType = Schema.Schema.Type<typeof revisionEntityTypeSchema>;
export type ClinicalRevision = Schema.Schema.Type<typeof clinicalRevisionSchema>;
