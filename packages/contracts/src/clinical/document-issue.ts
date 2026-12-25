import { Schema } from "effect";
import { idSchema, isoDateTimeSchema, calendarDateSchema } from "../shared";
import {
  documentHeadSchema,
  documentIdentityStateSchema,
  documentLayoutSnapshotSchema,
} from "./document-identity";
import { documentPurposeSchema } from "./document-purpose-fields";
import { prescriptionSafetyAssessmentSchema } from "../rx/prescription-safety";
import { regimeAssessmentSchema } from "../rx/regime";

export const documentKindSchema = Schema.Literals([
  "prescription",
  "examRequest",
  "medicalCertificate",
  "encounterDocument",
]);
export const documentModeSchema = Schema.Literals([
  "clinical_record",
  "paper",
  "electronic_candidate",
]);
export const documentOperationSchema = Schema.Literals(["create", "amend", "certify"]);
export const documentReviewProvenanceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("manual") }),
  Schema.Struct({ kind: Schema.Literal("protocol_amendment"), protocolId: Schema.NonEmptyString }),
  Schema.Struct({
    kind: Schema.Literal("ai_proposal"),
    protocolId: Schema.NonEmptyString,
    proposalId: Schema.NonEmptyString,
  }),
]);
export const documentReuseSourceSchema = Schema.Struct({
  kind: Schema.Literals(["prescription", "examRequest"]),
  sourceId: idSchema,
  sourceHead: documentHeadSchema,
});
export type DocumentReuseSource = typeof documentReuseSourceSchema.Type;
export type DocumentReviewProvenance = Schema.Schema.Type<typeof documentReviewProvenanceSchema>;
export const documentIssueDetailSchema = Schema.Struct({
  code: Schema.NonEmptyString,
  severity: Schema.Literals(["blocking", "warning", "info"]),
  path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Int]))),
  message: Schema.NonEmptyString,
  reference: Schema.optionalKey(Schema.String),
});
export const documentIssueSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: documentKindSchema,
  operation: documentOperationSchema,
  mode: documentModeSchema,
  identity: documentIdentityStateSchema,
  purpose: documentPurposeSchema,
  provenance: documentReviewProvenanceSchema,
  reuseSource: Schema.optionalKey(documentReuseSourceSchema),
  protocolContextRevision: Schema.optionalKey(documentHeadSchema),
  regimeAssessment: Schema.optionalKey(regimeAssessmentSchema),
  prescriptionSafety: Schema.optionalKey(prescriptionSafetyAssessmentSchema),
  preparedAt: isoDateTimeSchema,
  documentDate: calendarDateSchema,
  issuedAt: isoDateTimeSchema,
  reviewId: idSchema,
  reviewDigest: documentHeadSchema,
  contentDigest: documentHeadSchema,
  reviewedByUserId: Schema.NonEmptyString,
  previousSourceHead: Schema.optionalKey(documentHeadSchema),
  amendmentReason: Schema.optionalKey(Schema.NonEmptyString),
  layout: Schema.optionalKey(documentLayoutSnapshotSchema),
  issues: Schema.Array(documentIssueDetailSchema),
  renderModelVersion: Schema.Literal(1),
}).check(
  Schema.makeFilter(
    (issue) =>
      issue.identity.issuer.userId === issue.reviewedByUserId &&
      (issue.mode === "clinical_record" || issue.identity.kind === "complete") &&
      !issue.issues.some((i) => i.severity === "blocking") &&
      Date.parse(issue.issuedAt) >= Date.parse(issue.preparedAt) &&
      (issue.provenance.kind === "manual"
        ? !issue.protocolContextRevision
        : !!issue.protocolContextRevision) &&
      (issue.provenance.kind === "manual" ||
        (issue.kind === "prescription" &&
          (issue.provenance.kind === "ai_proposal"
            ? issue.operation === "create"
            : issue.operation === "amend"))) &&
      (!issue.reuseSource ||
        (issue.operation === "create" &&
          issue.reuseSource.kind === issue.kind &&
          issue.provenance.kind === "manual")) &&
      (issue.kind === "prescription"
        ? !!issue.prescriptionSafety && !!issue.regimeAssessment
        : !issue.prescriptionSafety && !issue.regimeAssessment) &&
      (issue.operation === "create"
        ? !issue.previousSourceHead
        : !!issue.previousSourceHead && !!issue.amendmentReason),
  ),
);

export const documentRenderModelSchema = Schema.Struct({
  title: Schema.NonEmptyString,
  documentDate: calendarDateSchema,
  identity: documentIdentityStateSchema,
  sections: Schema.Array(
    Schema.Struct({ title: Schema.String, lines: Schema.Array(Schema.String) }),
  ),
  mode: documentModeSchema,
});
export type DocumentKind = Schema.Schema.Type<typeof documentKindSchema>;
export type DocumentMode = Schema.Schema.Type<typeof documentModeSchema>;
export type DocumentOperation = Schema.Schema.Type<typeof documentOperationSchema>;
export type DocumentIssue = Schema.Schema.Type<typeof documentIssueDetailSchema>;
export type DocumentIssueSnapshot = Schema.Schema.Type<typeof documentIssueSnapshotSchema>;
export type DocumentRenderModel = Schema.Schema.Type<typeof documentRenderModelSchema>;
