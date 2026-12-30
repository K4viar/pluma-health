import { documentIssueSnapshotSchema } from "./document-issue";
import { documentHeadSchema } from "./document-identity";
import { withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { SafetyAlert } from "../rx/proposal";
import { catalogSelectionSchema } from "../rx/prescription-safety";
import { idSchema, isoDateTimeSchema } from "../shared";

export const prescriptionMedicationSchema = Schema.Struct({
  catalogSelection: Schema.optionalKey(catalogSelectionSchema),
  medicationName: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  dosage: Schema.Trim.check(
    Schema.isMinLength(1, { message: "Dose obrigatória" }),
    Schema.isMaxLength(120),
  ),
  route: Schema.Trim.check(
    Schema.isMinLength(1, { message: "Via obrigatória" }),
    Schema.isMaxLength(80),
  ),
  frequency: Schema.Trim.check(
    Schema.isMinLength(1, { message: "Frequência obrigatória" }),
    Schema.isMaxLength(120),
  ),
  duration: Schema.Trim.check(
    Schema.isMinLength(1, { message: "Duração obrigatória" }),
    Schema.isMaxLength(120),
  ),
  quantity: Schema.Trim.check(
    Schema.isMinLength(1, { message: "Quantidade obrigatória" }),
    Schema.isMaxLength(120),
  ),
  instructions: withFieldDefault(Schema.String.check(Schema.isMaxLength(1000)), () => ""),
}).mapFields(Struct.map(Schema.mutableKey));

export const prescriptionWarningOverrideSchema = Schema.Struct({
  acknowledged: Schema.Literal(true),
  reviewedWarnings: Schema.Array(Schema.NonEmptyString),
  reason: Schema.Trim.check(
    Schema.isMinLength(5, { message: "Informe o motivo da decisão clínica" }),
    Schema.isMaxLength(1000),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const prescriptionSchema = Schema.Struct({
  issue: Schema.optionalKey(documentIssueSnapshotSchema),
  sourceHead: Schema.optionalKey(documentHeadSchema),
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  outsideEncounterReason: Schema.NullOr(Schema.String),
  medications: Schema.Array(prescriptionMedicationSchema)
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(1)),
  notes: Schema.String,
  signatureDigital: Schema.String,
  protocolId: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  interactionWarnings: Schema.Array(Schema.String).pipe(Schema.mutable),
  warningAcknowledgementReason: Schema.NullOr(Schema.String),
  warningAcknowledgedAt: Schema.NullOr(isoDateTimeSchema),
  deliveredAt: Schema.optionalKey(Schema.NullOr(isoDateTimeSchema)),
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createPrescriptionInputSchema = Schema.Struct({
  expectedDraftRevision: Schema.optional(Schema.NullOr(idSchema)),
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: Schema.optional(Schema.NullOr(idSchema)),
  outsideEncounterReason: withFieldDefault(
    Schema.NullOr(Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000))),
    () => null,
  ),
  medications: Schema.Array(prescriptionMedicationSchema)
    .pipe(Schema.mutable)
    .check(Schema.isMinLength(1)),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(4000)), () => ""),
  warningOverride: withFieldDefault(Schema.NullOr(prescriptionWarningOverrideSchema), () => null),
}).mapFields(Struct.map(Schema.mutableKey));

export const updatePrescriptionInputSchema = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  medications: Schema.optional(
    Schema.Array(prescriptionMedicationSchema).pipe(Schema.mutable).check(Schema.isMinLength(1)),
  ),
  notes: Schema.optional(Schema.String.check(Schema.isMaxLength(4000))),
  warningOverride: Schema.optional(Schema.NullOr(prescriptionWarningOverrideSchema)),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter(
      ({ medications, notes, warningOverride }) =>
        medications !== undefined || notes !== undefined || warningOverride !== undefined,
      { message: "Informe ao menos uma alteração" },
    ),
  );

export const prescriptionPreviewInputSchema = createPrescriptionInputSchema.mapFields(
  Struct.omit(["requestId", "warningOverride", "expectedDraftRevision"]),
);

export const prescriptionPreviewOutputSchema = Schema.Struct({
  alerts: Schema.Array(SafetyAlert),
  blocked: Schema.Boolean,
  priorAcknowledgementReason: Schema.optionalKey(Schema.NonEmptyString),
  interactionWarnings: Schema.Array(Schema.String).pipe(Schema.mutable),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter(
      ({ alerts, blocked }) => blocked === alerts.some(({ severity }) => severity === "blocking"),
    ),
  );

export const prescriptionListQuerySchema = Schema.Struct({
  patientId: idSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const prescriptionOutputSchema = Schema.Struct({
  prescription: prescriptionSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const prescriptionListOutputSchema = Schema.Struct({
  prescriptions: Schema.Array(prescriptionSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type PrescriptionMedication = Schema.Schema.Type<typeof prescriptionMedicationSchema>;
export type Prescription = Schema.Schema.Type<typeof prescriptionSchema>;
export type CreatePrescriptionInput = Schema.Schema.Type<typeof createPrescriptionInputSchema>;
export type UpdatePrescriptionInput = Schema.Schema.Type<typeof updatePrescriptionInputSchema>;
export type PrescriptionPreviewInput = Schema.Schema.Type<typeof prescriptionPreviewInputSchema>;
export type PrescriptionPreviewOutput = Schema.Schema.Type<typeof prescriptionPreviewOutputSchema>;

export const prescriptionDispensationNotice =
  "O Pluma não integra o SNCR. Para receitas controladas e sujeitas à retenção (inclusive antimicrobianos), utilize o receituário físico regulamentar, assinado e carimbado quando exigido, ou um serviço eletrônico integrado, como a Prescrição Eletrônica do CFM ou o Memed quando habilitado. O registro de emissão não equivale a um PDF assinado ICP-Brasil.";
