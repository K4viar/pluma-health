import { ScribeDecisionReceipt } from "./ai/scribe-decision";
import { carePlanViewSchema } from "./clinical/care-plan";
import { examOrderItemViewSchema } from "./clinical/exam-order-tracking";
import { patientExtendedProfileSchema } from "./clinical/workspace-ops";
import { Struct, Schema } from "effect";
import { auditEventSchema } from "./clinical/audit";
import { medicalCertificateSchema } from "./clinical/certificate";
import { clinicalSummarySchema, vitalSignsViewSchema } from "./clinical/clinical-summary";
import { consultationSchema } from "./clinical/encounter";
import { encounterDocumentSchema } from "./clinical/encounter-documents";
import { examRequestSchema } from "./clinical/exam-request";
import { patientDocumentSchema } from "./clinical/patient-document";
import { patientSchema } from "./clinical/patient";
import { patientSafetyEntrySchema } from "./clinical/safety";
import { prescriptionSchema } from "./clinical/prescription";
import { clinicalRevisionSchema } from "./clinical/revision";
import { AcceptedEncounterScore, VersionedEncounterLabResult } from "./realtime/encounter-api";
import { idSchema, isoDateTimeSchema } from "./shared";
import { withFieldDefault } from "./schema";

export const chartExportRecipientSchema = Schema.Literals([
  "patient",
  "referral",
  "legal_archive",
  "internal_full",
]);
export type ChartExportRecipient = Schema.Schema.Type<typeof chartExportRecipientSchema>;

export const chartExportAttachmentManifestItemSchema = Schema.Struct({
  documentId: idSchema,
  fileName: Schema.String,
  bundlePath: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  signedPdf: Schema.Boolean,
  detachedSignatureBundlePath: Schema.optionalKey(Schema.String),
  detachedSignatureSha256: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  ),
}).mapFields(Struct.map(Schema.mutableKey));
export type ChartExportAttachmentManifestItem = Schema.Schema.Type<
  typeof chartExportAttachmentManifestItemSchema
>;

export const chartExportRedactionItemSchema = Schema.Struct({
  section: Schema.String,
  reason: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));
export type ChartExportRedactionItem = Schema.Schema.Type<typeof chartExportRedactionItemSchema>;

export const chartExportSchema = Schema.Struct({
  schemaVersion: withFieldDefault(Schema.Literals([1, 2]), () => 2 as const),
  recipient: Schema.optionalKey(chartExportRecipientSchema),
  purpose: Schema.optionalKey(Schema.String),
  minimizationNotice: Schema.optionalKey(Schema.String),
  exportedAt: isoDateTimeSchema,
  patient: patientSchema,
  extendedProfile: Schema.optionalKey(Schema.NullOr(patientExtendedProfileSchema)),
  clinicalSummary: Schema.NullOr(clinicalSummarySchema),
  vitalSigns: Schema.Array(vitalSignsViewSchema).pipe(Schema.mutable),
  recordedScribeUses: withFieldDefault(
    Schema.Array(ScribeDecisionReceipt).pipe(Schema.mutable),
    () => [],
  ),
  labResults: withFieldDefault(
    Schema.Array(VersionedEncounterLabResult).pipe(Schema.mutable),
    () => [],
  ),
  acceptedScores: withFieldDefault(
    Schema.Array(AcceptedEncounterScore).pipe(Schema.mutable),
    () => [],
  ),
  consultations: Schema.Array(consultationSchema).pipe(Schema.mutable),
  encounterDocuments: Schema.Array(encounterDocumentSchema).pipe(Schema.mutable),
  prescriptions: Schema.Array(prescriptionSchema).pipe(Schema.mutable),
  examOrderItems: withFieldDefault(
    Schema.Array(examOrderItemViewSchema).pipe(Schema.mutable),
    () => [],
  ),
  examRequests: Schema.Array(examRequestSchema).pipe(Schema.mutable),
  patientDocuments: Schema.Array(patientDocumentSchema).pipe(Schema.mutable),
  attachmentManifest: withFieldDefault(
    Schema.Array(chartExportAttachmentManifestItemSchema).pipe(Schema.mutable),
    () => [],
  ),
  medicalCertificates: Schema.Array(medicalCertificateSchema).pipe(Schema.mutable),
  carePlan: Schema.optionalKey(carePlanViewSchema),
  patientSafetyEntries: withFieldDefault(
    Schema.Array(patientSafetyEntrySchema).pipe(Schema.mutable),
    () => [],
  ),
  clinicalRevisions: withFieldDefault(
    Schema.Array(clinicalRevisionSchema).pipe(Schema.mutable),
    () => [],
  ),
  auditEvents: Schema.Array(auditEventSchema).pipe(Schema.mutable),
  redactionReport: withFieldDefault(
    Schema.Array(chartExportRedactionItemSchema).pipe(Schema.mutable),
    () => [],
  ),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter(
      ({ patient, consultations, encounterDocuments }) => {
        const ids = new Set(
          consultations
            .filter((encounter) => encounter.patientId === patient.id)
            .map(({ id }) => id),
        );
        return encounterDocuments.every(
          (document) => document.patientId === patient.id && ids.has(document.consultationId),
        );
      },
      { message: "Documento sem vínculo com o paciente e o atendimento exportados." },
    ),
  );

export type ChartExport = Schema.Schema.Type<typeof chartExportSchema>;

export const plaintextChartExportQuerySchema = Schema.Struct({
  confirmation: Schema.Literal("EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA"),
  purpose: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
  recipient: Schema.optionalKey(chartExportRecipientSchema),
}).mapFields(Struct.map(Schema.mutableKey));
