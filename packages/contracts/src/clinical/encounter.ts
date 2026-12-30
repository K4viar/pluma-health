import { hasUpdateFields } from "../schema";
import { ActorIdString, UuidString, withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema, jsonValueSchema, calendarDateSchema } from "../shared";

import { clinicalVisitTypeSchema } from "./template-workflow";
export {
  clinicalVisitTypeSchema,
  clinicalVisitTypes,
  type ClinicalVisitType,
} from "./template-workflow";

const richTextContentSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    content: Schema.optional(Schema.Array(jsonValueSchema).pipe(Schema.mutable)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

const consultationStatusSchema = Schema.Literals(["in_progress", "completed"]);

export const consultationAiPreferenceSchema = Schema.Literals(["manual", "declined", "informed"]);
export type ConsultationAiPreference = typeof consultationAiPreferenceSchema.Type;

export function consultationAllowsAi(preference?: ConsultationAiPreference) {
  return preference === "informed";
}

export function matchesConsultationAiGrant(
  encounter: Pick<Consultation, "status" | "aiPreference" | "aiPreferenceRecordedAt">,
  choiceAt: string | null | undefined,
) {
  return (
    choiceAt !== undefined &&
    encounter.status === "in_progress" &&
    consultationAllowsAi(encounter.aiPreference) &&
    (encounter.aiPreferenceRecordedAt ?? null) === choiceAt
  );
}

export const consultationAiPreferenceOptions = [
  ["manual", "Atender sem IA"],
  ["declined", "Paciente recusou o uso de IA"],
  ["informed", "Paciente informado sobre o uso de IA"],
] as const satisfies ReadonlyArray<readonly [ConsultationAiPreference, string]>;

const aiDecisionSupportNote = Schema.String.check(Schema.isMaxLength(1000));

export const clinicalReviewStatusSchema = Schema.Literals(["unknown", "present", "absent"]);
const clinicalReview = Schema.optional(
  Schema.Struct({
    pregnancy: Schema.optional(clinicalReviewStatusSchema),
    lactation: Schema.optional(clinicalReviewStatusSchema),
    unstableCreatinine: Schema.optional(clinicalReviewStatusSchema),
    kidneyReplacementTherapy: Schema.optional(clinicalReviewStatusSchema),
  }),
);
export const consultationSchema = Schema.Struct({
  sourceHead: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u))),
  id: idSchema,
  patientId: idSchema,
  appointmentId: Schema.NullOr(idSchema),
  status: consultationStatusSchema,
  title: Schema.String,
  consultationDate: calendarDateSchema,
  clinicalReview,
  aiPreference: Schema.optional(consultationAiPreferenceSchema),
  aiPreferenceRecordedAt: Schema.optional(isoDateTimeSchema),
  aiPreferenceRecordedByUserId: Schema.optional(ActorIdString),
  aiDecisionSupportNote: Schema.optional(aiDecisionSupportNote),
  reasonForEncounter: Schema.String,
  assessment: Schema.String,
  plan: Schema.String,
  richTextContentJson: richTextContentSchema,
  renderedHtml: Schema.String,
  yjsSnapshotBlobId: Schema.optional(UuidString),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  backgroundContext: Schema.optional(Schema.String.check(Schema.isMaxLength(8000))),
  visitType: Schema.optionalKey(Schema.NullOr(clinicalVisitTypeSchema)),
  templateId: Schema.optional(Schema.NullOr(idSchema)),
  createdByUserId: Schema.String,
  startedAt: isoDateTimeSchema,
  completedAt: Schema.NullOr(isoDateTimeSchema),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const encounterDraftRecordSchema = Schema.Struct({
  consultationId: idSchema,
  patientId: idSchema,
  authorUserId: Schema.String.check(Schema.isMinLength(1)),
  title: Schema.String.check(Schema.isMaxLength(200)),
  consultationDate: calendarDateSchema,
  clinicalReview,
  reasonForEncounter: Schema.String.check(Schema.isMaxLength(2000)),
  assessment: Schema.String.check(Schema.isMaxLength(4000)),
  plan: Schema.String.check(Schema.isMaxLength(4000)),
  richTextContentJson: richTextContentSchema,
  revision: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0)),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const encounterDraftSchema = encounterDraftRecordSchema.mapFields((fields) => ({
  ...fields,
  revision: idSchema,
}));

export const saveEncounterDraftInputSchema = encounterDraftSchema
  .mapFields(
    Struct.pick([
      "title",
      "consultationDate",
      "clinicalReview",
      "reasonForEncounter",
      "assessment",
      "plan",
      "richTextContentJson",
    ]),
  )
  .pipe(
    Schema.fieldsAssign(
      Schema.Struct({
        expectedRevision: Schema.NullOr(idSchema),
      }).mapFields(Struct.map(Schema.mutableKey)).fields,
    ),
  );

export const encounterDraftOutputSchema = Schema.Struct({
  draft: Schema.NullOr(encounterDraftSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const discardDraftInputSchema = Schema.Struct({ expectedRevision: Schema.NullOr(idSchema) });

export const deleteEncounterDraftOutputSchema = Schema.Struct({
  deleted: Schema.Literal(true),
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalFormDraftTypeSchema = Schema.Literals([
  "vitals",
  "prescription",
  "examRequest",
  "medicalCertificate",
]);

export const clinicalFormDraftRecordSchema = Schema.Struct({
  consultationId: idSchema,
  patientId: idSchema,
  authorUserId: Schema.String.check(Schema.isMinLength(1)),
  formType: clinicalFormDraftTypeSchema,
  payload: Schema.Record(Schema.String, jsonValueSchema),
  revision: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0)),
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalFormDraftSchema = clinicalFormDraftRecordSchema.mapFields((fields) => ({
  ...fields,
  revision: idSchema,
}));

export const saveClinicalFormDraftInputSchema = Schema.Struct({
  payload: Schema.Record(Schema.String, jsonValueSchema),
  expectedRevision: Schema.NullOr(idSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalFormDraftOutputSchema = Schema.Struct({
  draft: Schema.NullOr(clinicalFormDraftSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const deleteClinicalFormDraftOutputSchema = Schema.Struct({
  deleted: Schema.Literal(true),
}).mapFields(Struct.map(Schema.mutableKey));

const consultationUpdate = Schema.Struct({
  expectedDraftRevision: Schema.optional(Schema.NullOr(idSchema)),
  expectedUpdatedAt: isoDateTimeSchema,
  title: Schema.optional(Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200))),
  consultationDate: Schema.optional(calendarDateSchema),
  clinicalReview,
  clinicalReviewDate: Schema.optional(calendarDateSchema),
  aiPreference: Schema.optional(consultationAiPreferenceSchema),
  aiDecisionSupportNote: Schema.optional(aiDecisionSupportNote),
  reasonForEncounter: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
  assessment: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  plan: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  richTextContentJson: Schema.optional(richTextContentSchema),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  backgroundContext: Schema.optional(Schema.String.check(Schema.isMaxLength(8000))),
  visitType: Schema.optionalKey(Schema.NullOr(clinicalVisitTypeSchema)),
  templateId: Schema.optional(Schema.NullOr(idSchema)),
}).mapFields(Struct.map(Schema.mutableKey));
export const updateConsultationInputSchema = consultationUpdate.check(
  Schema.makeFilter(
    ({ expectedDraftRevision: _, ...value }) =>
      hasUpdateFields(consultationUpdate.fields, value, "expectedUpdatedAt") &&
      (value.clinicalReviewDate === undefined || value.clinicalReview !== undefined),
    {
      message: "Informe ao menos um campo para atualizar",
    },
  ),
);

export const startConsultationInputSchema = Schema.Struct({
  aiPreference: Schema.optional(consultationAiPreferenceSchema),
  patientId: idSchema,
  appointmentId: withFieldDefault(Schema.NullOr(idSchema), () => null),
  title: Schema.optional(Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200))),
  modality: Schema.optional(Schema.Literals(["in_person", "telemedicine"])),
  backgroundContext: Schema.optional(Schema.String.check(Schema.isMaxLength(8000))),
  visitType: Schema.optionalKey(Schema.NullOr(clinicalVisitTypeSchema)),
  templateId: Schema.optional(Schema.NullOr(idSchema)),
  expectedTemplateContentRevision: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const completeConsultationInputSchema = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
});

export const reopenConsultationInputSchema = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  reason: Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500)),
}).mapFields(Struct.map(Schema.mutableKey));

export const consultationListQuerySchema = Schema.Struct({
  patientId: idSchema,
  status: Schema.optional(consultationStatusSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const consultationOutputSchema = Schema.Struct({
  consultation: consultationSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const consultationListOutputSchema = Schema.Struct({
  consultations: Schema.Array(consultationSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type RichTextContent = Schema.Schema.Type<typeof richTextContentSchema>;
export type Consultation = Schema.Schema.Type<typeof consultationSchema>;
export type ConsultationStatus = Schema.Schema.Type<typeof consultationStatusSchema>;
export type EncounterDraft = Schema.Schema.Type<typeof encounterDraftSchema>;
export type ClinicalFormDraft = Schema.Schema.Type<typeof clinicalFormDraftSchema>;
export type ClinicalFormDraftType = Schema.Schema.Type<typeof clinicalFormDraftTypeSchema>;
export type SaveClinicalFormDraftInput = Schema.Schema.Type<
  typeof saveClinicalFormDraftInputSchema
>;
export type SaveEncounterDraftInput = Schema.Schema.Type<typeof saveEncounterDraftInputSchema>;
export type UpdateConsultationInput = Schema.Schema.Type<typeof updateConsultationInputSchema>;
export type StartConsultationInput = Schema.Schema.Type<typeof startConsultationInputSchema>;
export type CompleteConsultationInput = typeof completeConsultationInputSchema.Type;
export type ReopenConsultationInput = Schema.Schema.Type<typeof reopenConsultationInputSchema>;
