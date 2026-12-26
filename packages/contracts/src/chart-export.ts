import { ScribeDecisionReceipt } from "./ai/scribe-decision";
import { carePlanViewSchema } from "./clinical/care-plan";
import { examOrderItemViewSchema } from "./clinical/exam-order-tracking";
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
import { isoDateTimeSchema } from "./shared";
import { withFieldDefault } from "./schema";

export const chartExportSchema = Schema.Struct({
  exportedAt: isoDateTimeSchema,
  patient: patientSchema,
  clinicalSummary: Schema.NullOr(clinicalSummarySchema),
  vitalSigns: Schema.Array(vitalSignsViewSchema).pipe(Schema.mutable),
  recordedScribeUses: withFieldDefault(
    Schema.Array(ScribeDecisionReceipt).pipe(Schema.mutable),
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

export const plaintextChartExportQuerySchema = Schema.Struct({
  confirmation: Schema.Literal("EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA"),
  purpose: Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(500)),
}).mapFields(Struct.map(Schema.mutableKey));
