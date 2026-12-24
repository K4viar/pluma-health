import { Schema } from "effect";
import { calendarDateSchema } from "../shared";

const shortText = Schema.String.check(Schema.isMaxLength(500));
const clinicalText = Schema.String.check(Schema.isMaxLength(2000));
const longClinicalText = Schema.String.check(Schema.isMaxLength(4000));
const date = Schema.NullOr(calendarDateSchema);
const days = Schema.NullOr(
  Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(3650)),
);
const time = Schema.NullOr(Schema.String.check(Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)));
const diagnosis = {
  diagnosisText: clinicalText,
  code: Schema.NullOr(Schema.String.check(Schema.isMaxLength(60))),
};
export const diagnosisDisclosureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("absent") }),
  Schema.Struct({
    kind: Schema.Literal("requested"),
    requester: Schema.Literals(["patient", "legal_representative"]),
    writtenConsentRecorded: Schema.Boolean,
    ...diagnosis,
  }),
  Schema.Struct({ kind: Schema.Literal("legal_duty"), basis: clinicalText, ...diagnosis }),
  Schema.Struct({ kind: Schema.Literal("just_cause"), basis: clinicalText, ...diagnosis }),
]);
export type DiagnosisDisclosure = typeof diagnosisDisclosureSchema.Type;
export const absentDiagnosisDisclosure: DiagnosisDisclosure = { kind: "absent" };

export const prescriptionPurposeSchema = Schema.Struct({ kind: Schema.Literal("prescription") });
export const examRequestPurposeSchema = Schema.Struct({
  kind: Schema.Literal("exam_request"),
  diagnosisDisclosure: diagnosisDisclosureSchema,
  minimumNecessaryConfirmed: Schema.Boolean,
});
export const certificateTypeSchema = Schema.Literals([
  "attendance",
  "medical_leave",
  "accompaniment",
  "health_statement",
  "fitness",
  "other",
]);
export const certificatePurposeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("attendance"),
    attendanceDate: date,
    startTime: time,
    endTime: time,
  }),
  Schema.Struct({
    kind: Schema.Literal("medical_leave"),
    startDate: date,
    durationDays: days,
    diagnosisDisclosure: diagnosisDisclosureSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("accompaniment"),
    attendanceDate: date,
    durationDays: days,
  }),
  Schema.Struct({
    kind: Schema.Literal("health_statement"),
    evaluationDate: date,
    finality: shortText,
    assessment: clinicalText,
    ordinaryHealthStatementConfirmed: Schema.Boolean,
    diagnosisDisclosure: diagnosisDisclosureSchema,
    minimumNecessaryConfirmed: Schema.Boolean,
  }),
  // Existing untyped certificates remain readable as internal records; never infer their purpose.
  Schema.Struct({ kind: Schema.Literal("internal_legacy") }),
]);
export const richDocumentPurposeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("referral"),
    destination: shortText,
    reason: clinicalText,
    summary: longClinicalText,
    priority: Schema.Literals(["not_specified", "routine", "urgent"]),
    diagnosisDisclosure: diagnosisDisclosureSchema,
    minimumNecessaryConfirmed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("circumstantial_report"),
    addressee: shortText,
    finality: shortText,
    followUpStart: date,
    course: longClinicalText,
    therapy: longClinicalText,
    prognosis: clinicalText,
    notExpertAssessmentConfirmed: Schema.Boolean,
    diagnosisDisclosure: diagnosisDisclosureSchema,
    minimumNecessaryConfirmed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("specialized_report"),
    addressee: shortText,
    finality: shortText,
    followUpStart: date,
    course: longClinicalText,
    therapy: longClinicalText,
    prognosis: clinicalText,
    results: longClinicalText,
    discussion: longClinicalText,
    references: longClinicalText,
    legalBasis: clinicalText,
    conclusion: clinicalText,
    notExpertAssessmentConfirmed: Schema.Boolean,
    diagnosisDisclosure: diagnosisDisclosureSchema,
    minimumNecessaryConfirmed: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("guidance"),
    instructions: longClinicalText,
    returnAdvice: clinicalText,
    minimumNecessaryConfirmed: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("internal_record") }),
]);
// A mobile keyboard has partial date/time text before a valid calendar value.
// Persist those private draft fields without silently deleting them; only strict review accepts issuance.
const rawDateText = Schema.NullOr(Schema.String.check(Schema.isMaxLength(10)));
const rawTimeText = Schema.NullOr(Schema.String.check(Schema.isMaxLength(5)));
export const certificatePurposeDraftSchema = Schema.Union([
  certificatePurposeSchema.members[0].mapFields((fields) => ({
    ...fields,
    attendanceDate: rawDateText,
    startTime: rawTimeText,
    endTime: rawTimeText,
  })),
  certificatePurposeSchema.members[1].mapFields((fields) => ({
    ...fields,
    startDate: rawDateText,
  })),
  certificatePurposeSchema.members[2].mapFields((fields) => ({
    ...fields,
    attendanceDate: rawDateText,
  })),
  certificatePurposeSchema.members[3].mapFields((fields) => ({
    ...fields,
    evaluationDate: rawDateText,
  })),
  certificatePurposeSchema.members[4],
]);
export const richDocumentPurposeDraftSchema = Schema.Union([
  richDocumentPurposeSchema.members[0],
  richDocumentPurposeSchema.members[1].mapFields((fields) => ({
    ...fields,
    followUpStart: rawDateText,
  })),
  richDocumentPurposeSchema.members[2].mapFields((fields) => ({
    ...fields,
    followUpStart: rawDateText,
  })),
  richDocumentPurposeSchema.members[3],
  richDocumentPurposeSchema.members[4],
]);
export const documentPurposeSchema = Schema.Union([
  prescriptionPurposeSchema,
  examRequestPurposeSchema,
  certificatePurposeSchema,
  richDocumentPurposeSchema,
]);
export type CertificatePurpose = typeof certificatePurposeSchema.Type;
export type ExamRequestPurpose = typeof examRequestPurposeSchema.Type;
export type RichDocumentPurpose = typeof richDocumentPurposeSchema.Type;
export type DocumentPurpose = typeof documentPurposeSchema.Type;
export type TypedRichDocumentPurpose = Exclude<RichDocumentPurpose, { kind: "internal_record" }>;
export const typedPurposeTemplateKindSchema = Schema.Literals([
  "attendance",
  "medical_leave",
  "accompaniment",
  "health_statement",
  "exam_request",
  "referral",
  "circumstantial_report",
  "specialized_report",
  "guidance",
]);
export const purposeTemplateMetadataSchema = Schema.Struct({
  kind: typedPurposeTemplateKindSchema,
  version: Schema.Literal(1),
});
export type PurposeTemplateKind = typeof typedPurposeTemplateKindSchema.Type;
export type PurposeTemplateMetadata = typeof purposeTemplateMetadataSchema.Type;

function unreachable(_value: never): never {
  throw new Error("Finalidade de documento desconhecida.");
}

export function emptyCertificatePurpose(
  kind: Exclude<CertificatePurpose["kind"], "internal_legacy">,
): CertificatePurpose {
  switch (kind) {
    case "attendance":
      return { kind, attendanceDate: null, startTime: null, endTime: null };
    case "medical_leave":
      return {
        kind,
        startDate: null,
        durationDays: null,
        diagnosisDisclosure: absentDiagnosisDisclosure,
      };
    case "accompaniment":
      return { kind, attendanceDate: null, durationDays: null };
    case "health_statement":
      return {
        kind,
        evaluationDate: null,
        finality: "",
        assessment: "",
        ordinaryHealthStatementConfirmed: false,
        diagnosisDisclosure: absentDiagnosisDisclosure,
        minimumNecessaryConfirmed: false,
      };
  }
  return unreachable(kind);
}
export const emptyExamRequestPurpose: ExamRequestPurpose = {
  kind: "exam_request",
  diagnosisDisclosure: absentDiagnosisDisclosure,
  minimumNecessaryConfirmed: false,
};
export function emptyRichDocumentPurpose(
  kind: TypedRichDocumentPurpose["kind"],
): TypedRichDocumentPurpose {
  switch (kind) {
    case "referral":
      return {
        kind,
        destination: "",
        reason: "",
        summary: "",
        priority: "not_specified",
        diagnosisDisclosure: absentDiagnosisDisclosure,
        minimumNecessaryConfirmed: false,
      };
    case "circumstantial_report":
      return {
        kind,
        addressee: "",
        finality: "",
        followUpStart: null,
        course: "",
        therapy: "",
        prognosis: "",
        notExpertAssessmentConfirmed: false,
        diagnosisDisclosure: absentDiagnosisDisclosure,
        minimumNecessaryConfirmed: false,
      };
    case "specialized_report":
      return {
        kind,
        addressee: "",
        finality: "",
        followUpStart: null,
        course: "",
        therapy: "",
        prognosis: "",
        results: "",
        discussion: "",
        references: "",
        legalBasis: "",
        conclusion: "",
        notExpertAssessmentConfirmed: false,
        diagnosisDisclosure: absentDiagnosisDisclosure,
        minimumNecessaryConfirmed: false,
      };
    case "guidance":
      return { kind, instructions: "", returnAdvice: "", minimumNecessaryConfirmed: false };
  }
  return unreachable(kind);
}

/** Authorization belongs to this exact disclosure, not a copied document or changed diagnosis. */
export function renewDiagnosisDisclosure(disclosure: DiagnosisDisclosure): DiagnosisDisclosure {
  if (disclosure.kind === "absent") return disclosure;
  if (disclosure.kind === "requested") return { ...disclosure, writtenConsentRecorded: false };
  return { ...disclosure, basis: "" };
}
export function renewCertificatePurpose(purpose: CertificatePurpose): CertificatePurpose {
  if (purpose.kind === "medical_leave")
    return {
      ...purpose,
      diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
    };
  if (purpose.kind === "health_statement")
    return {
      ...purpose,
      diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
      ordinaryHealthStatementConfirmed: false,
      minimumNecessaryConfirmed: false,
    };
  return purpose;
}
export function renewRichDocumentPurpose(purpose: RichDocumentPurpose): RichDocumentPurpose {
  if (purpose.kind === "internal_record") return purpose;
  if (purpose.kind === "guidance") return { ...purpose, minimumNecessaryConfirmed: false };
  if (purpose.kind === "referral")
    return {
      ...purpose,
      diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
      minimumNecessaryConfirmed: false,
    };
  return {
    ...purpose,
    diagnosisDisclosure: renewDiagnosisDisclosure(purpose.diagnosisDisclosure),
    minimumNecessaryConfirmed: false,
    notExpertAssessmentConfirmed: false,
  };
}

// Client affordance only; the server independently validates the canonical review.
const isCalendarDate = Schema.is(calendarDateSchema);
export function certificatePurposeIncomplete(purpose: CertificatePurpose): boolean {
  switch (purpose.kind) {
    case "attendance":
      return !purpose.attendanceDate || !isCalendarDate(purpose.attendanceDate);
    case "medical_leave":
      return !purpose.startDate || !isCalendarDate(purpose.startDate) || !purpose.durationDays;
    case "accompaniment":
      return (
        !purpose.attendanceDate || !isCalendarDate(purpose.attendanceDate) || !purpose.durationDays
      );
    case "health_statement":
      return (
        !purpose.evaluationDate ||
        !isCalendarDate(purpose.evaluationDate) ||
        !purpose.finality.trim() ||
        !purpose.assessment.trim()
      );
    case "internal_legacy":
      return false;
  }
  return unreachable(purpose);
}
