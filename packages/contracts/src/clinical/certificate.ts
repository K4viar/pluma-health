import { documentIssueSnapshotSchema } from "./document-issue";
import { documentHeadSchema } from "./document-identity";
import { hasUpdateFields } from "../schema";
import { withFieldDefault } from "../schema";
import { Struct, Schema } from "effect";
import { idSchema, isoDateTimeSchema, localDateSchema } from "../shared";

import { certificatePurposeSchema, certificateTypeSchema } from "./document-purpose-fields";

export const medicalCertificateSchema = Schema.Struct({
  issue: Schema.optionalKey(documentIssueSnapshotSchema),
  sourceHead: Schema.optionalKey(documentHeadSchema),
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  outsideEncounterReason: Schema.NullOr(Schema.String),
  certificateType: certificateTypeSchema,
  purpose: Schema.optionalKey(certificatePurposeSchema),
  body: Schema.String,
  startDate: Schema.NullOr(localDateSchema),
  durationDays: Schema.NullOr(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0))),
  deliveredAt: Schema.optionalKey(Schema.NullOr(isoDateTimeSchema)),
  signatureDigital: Schema.String,
  createdByUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createMedicalCertificateInputSchema = Schema.Struct({
  expectedDraftRevision: Schema.optional(Schema.NullOr(idSchema)),
  requestId: Schema.optional(idSchema),
  patientId: idSchema,
  consultationId: Schema.optional(Schema.NullOr(idSchema)),
  outsideEncounterReason: withFieldDefault(
    Schema.NullOr(Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000))),
    () => null,
  ),
  certificateType: certificateTypeSchema,
  body: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  startDate: Schema.optional(Schema.NullOr(localDateSchema)),
  durationDays: Schema.optional(
    Schema.NullOr(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0))),
  ),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(
    Schema.makeFilter((value) => {
      const issues: Schema.FilterIssue[] = [];
      if (value.certificateType === "medical_leave" && !value.startDate) {
        issues.push({ path: ["startDate"], issue: "Data inicial obrigatória" });
      }
      if (value.certificateType === "medical_leave" && !value.durationDays) {
        issues.push({ path: ["durationDays"], issue: "Período obrigatório" });
      }
      return issues;
    }),
  );

const certificateUpdate = Schema.Struct({
  expectedUpdatedAt: isoDateTimeSchema,
  certificateType: Schema.optional(certificateTypeSchema),
  body: Schema.optional(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(4000))),
  startDate: Schema.optional(Schema.NullOr(localDateSchema)),
  durationDays: Schema.optional(
    Schema.NullOr(Schema.Finite.check(Schema.isInt(), Schema.isGreaterThan(0))),
  ),
}).mapFields(Struct.map(Schema.mutableKey));
export const updateMedicalCertificateInputSchema = certificateUpdate.check(
  Schema.makeFilter(
    (value) => hasUpdateFields(certificateUpdate.fields, value, "expectedUpdatedAt"),
    {
      message: "Informe ao menos uma alteração",
    },
  ),
);

export const medicalCertificateListQuerySchema = Schema.Struct({
  patientId: idSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const medicalCertificateOutputSchema = Schema.Struct({
  medicalCertificate: medicalCertificateSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const medicalCertificateListOutputSchema = Schema.Struct({
  medicalCertificates: Schema.Array(medicalCertificateSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));

export type MedicalCertificate = Schema.Schema.Type<typeof medicalCertificateSchema>;
export type CreateMedicalCertificateInput = Schema.Schema.Type<
  typeof createMedicalCertificateInputSchema
>;
export type UpdateMedicalCertificateInput = Schema.Schema.Type<
  typeof updateMedicalCertificateInputSchema
>;
