import { Schema } from "effect";
import { isValidCpf } from "./patient";
import { idSchema, isoDateTimeSchema } from "../shared";

export const documentHeadSchema = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
const nameSchema = Schema.Trim.check(Schema.isMinLength(2), Schema.isMaxLength(200));
const cpfSchema = Schema.String.check(Schema.isPattern(/^\d{11}$/u), Schema.makeFilter(isValidCpf));
const addressSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(500));
export const professionalCrmUfs = [
  "AC",
  "AL",
  "AP",
  "AM",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MT",
  "MS",
  "MG",
  "PA",
  "PB",
  "PR",
  "PE",
  "PI",
  "RJ",
  "RN",
  "RS",
  "RO",
  "RR",
  "SC",
  "SP",
  "SE",
  "TO",
] as const;
export const professionalDocumentProfileSchema = Schema.Struct({
  crmNumber: Schema.String.check(Schema.isPattern(/^\d{1,12}$/u)),
  crmUf: Schema.Literals(professionalCrmUfs),
  rqe: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("number"),
      number: Schema.String.check(Schema.isPattern(/^\d{1,12}$/u)),
    }),
    Schema.Struct({ kind: Schema.Literal("none_declared") }),
  ]),
  phone: Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  email: Schema.NullOr(
    Schema.Trim.check(Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u), Schema.isMaxLength(254)),
  ),
  address: addressSchema,
}).check(
  Schema.makeFilter(({ phone, email }) => phone !== null || email !== null, {
    message: "Informe um contato profissional.",
  }),
);

export const identityPersonSchema = Schema.Struct({ name: nameSchema, cpf: cpfSchema });
const checkedPersonSchema = Schema.Struct({
  person: identityPersonSchema,
  photoIdentityChecked: Schema.Literal(true),
  cpfChecked: Schema.Literal(true),
});
export const identityCheckInputSchema = Schema.Struct({
  patient: Schema.Struct({
    expectedDemographicsHead: documentHeadSchema,
    photoIdentityChecked: Schema.Literal(true),
    cpfChecked: Schema.Literal(true),
  }),
  requester: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("self") }),
    Schema.Struct({ kind: Schema.Literal("legal_representative"), ...checkedPersonSchema.fields }),
  ]),
  subjectCompanion: Schema.optionalKey(checkedPersonSchema),
});
const issuerFields = {
  userId: Schema.NonEmptyString,
  name: nameSchema,
  profileRevision: Schema.NonEmptyString,
  registrationVerification: Schema.Literal("self_declared"),
  signingIdentityDigest: Schema.NullOr(documentHeadSchema),
};
const issuerSnapshotSchema = Schema.Struct({
  ...issuerFields,
  professionalProfile: Schema.NullOr(professionalDocumentProfileSchema),
});
const completeIssuerSchema = Schema.Struct({
  ...issuerFields,
  professionalProfile: professionalDocumentProfileSchema,
});
const patientSubjectSchema = Schema.Struct({
  kind: Schema.Literal("patient"),
  patientId: idSchema,
  patientDemographicsHead: documentHeadSchema,
  person: identityPersonSchema,
  residentialAddress: Schema.optionalKey(addressSchema),
});
const companionSubjectSchema = Schema.Struct({
  kind: Schema.Literal("companion"),
  person: identityPersonSchema,
});
const subjectSnapshotSchema = Schema.Union([patientSubjectSchema, companionSubjectSchema]);
const requesterSnapshotSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("self") }),
  Schema.Struct({ kind: Schema.Literal("legal_representative"), person: identityPersonSchema }),
]);
const attestationSchema = Schema.Struct({
  reviewedByUserId: Schema.NonEmptyString,
  reviewedAt: isoDateTimeSchema,
  patientChecked: Schema.Literal(true),
  patientDemographicsHead: documentHeadSchema,
  requesterCheck: Schema.optionalKey(Schema.Literal(true)),
  companionCheck: Schema.optionalKey(Schema.Literal(true)),
});

export const documentIdentityStateSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("complete"),
    issuer: completeIssuerSchema,
    subject: subjectSnapshotSchema,
    requester: requesterSnapshotSchema,
    attestation: attestationSchema,
  }).check(
    Schema.makeFilter(
      ({ issuer, subject, requester, attestation }) =>
        issuer.userId === attestation.reviewedByUserId &&
        (subject.kind !== "patient" ||
          subject.patientDemographicsHead === attestation.patientDemographicsHead) &&
        (requester.kind === "self" || attestation.requesterCheck === true) &&
        (subject.kind !== "companion" || attestation.companionCheck === true),
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("internal_only"),
    issuer: issuerSnapshotSchema,
    subject: Schema.Struct({
      ...patientSubjectSchema.fields,
      person: Schema.Struct({ name: nameSchema, cpf: Schema.NullOr(cpfSchema) }),
    }),
    missing: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
  }),
]);

export type ProfessionalDocumentProfile = Schema.Schema.Type<
  typeof professionalDocumentProfileSchema
>;
export type IdentityCheckInput = Schema.Schema.Type<typeof identityCheckInputSchema>;
export type DocumentIdentityState = Schema.Schema.Type<typeof documentIdentityStateSchema>;

export type ProfessionalDocumentProfileForm = {
  enabled: boolean;
  crmNumber: string;
  crmUf: string;
  rqeStatus: "" | "number" | "none_declared";
  rqeNumber: string;
  phone: string;
  email: string;
  address: string;
};
export function initialProfessionalDocumentProfileForm(
  value: ProfessionalDocumentProfile | null | undefined,
): ProfessionalDocumentProfileForm {
  return {
    enabled: !!value,
    crmNumber: value?.crmNumber ?? "",
    crmUf: value?.crmUf ?? "",
    rqeStatus: value?.rqe.kind ?? "",
    rqeNumber: value?.rqe.kind === "number" ? value.rqe.number : "",
    phone: value?.phone ?? "",
    email: value?.email ?? "",
    address: value?.address ?? "",
  };
}
export function readProfessionalDocumentProfileForm(
  form: ProfessionalDocumentProfileForm,
): ProfessionalDocumentProfile | null {
  if (!form.enabled) return null;
  return Schema.decodeUnknownSync(professionalDocumentProfileSchema, { onExcessProperty: "error" })(
    {
      crmNumber: form.crmNumber.trim(),
      crmUf: form.crmUf,
      rqe:
        form.rqeStatus === "number"
          ? { kind: "number", number: form.rqeNumber.trim() }
          : { kind: form.rqeStatus },
      phone: form.phone.trim() || null,
      email: form.email.trim() || null,
      address: form.address.trim(),
    },
  );
}

/** Decoration only; do not carry mutable physician data, arbitrary footer/header or logo bytes in a review token. */
export const documentLayoutSnapshotSchema = Schema.Struct({
  letterheadId: idSchema,
  sourceHead: documentHeadSchema,
  name: Schema.NonEmptyString,
  clinicName: Schema.NonEmptyString,
  hasLogo: Schema.Boolean,
  marginMm: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 40 })),
});
export const documentLayoutListSchema = Schema.Struct({
  letterheads: Schema.Array(documentLayoutSnapshotSchema),
});
export type DocumentLayoutSnapshot = Schema.Schema.Type<typeof documentLayoutSnapshotSchema>;
