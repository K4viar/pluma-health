import { ProposalId } from "../primitives/ids";
import { Schema } from "effect";
import { idSchema, isoDateTimeSchema, calendarDateSchema } from "../shared";
import {
  documentHeadSchema,
  documentIdentityStateSchema,
  documentLayoutSnapshotSchema,
  identityCheckInputSchema,
} from "./document-identity";
import { documentContentSchema } from "./document-purpose";
import { documentPurposeSchema } from "./document-purpose-fields";
import { prescriptionSafetyAssessmentSchema } from "../rx/prescription-safety";
import { regimeAssessmentSchema } from "../rx/regime";
import { prescriptionSchema, prescriptionWarningOverrideSchema } from "./prescription";
import { examRequestSchema } from "./exam-request";
import { medicalCertificateSchema } from "./certificate";
import { encounterDocumentSchema } from "./encounter-documents";
import {
  documentKindSchema,
  documentModeSchema,
  documentOperationSchema,
  documentIssueDetailSchema,
  documentRenderModelSchema,
  documentReviewProvenanceSchema,
  documentReuseSourceSchema,
} from "./document-issue";
export * from "./document-issue";
export * from "./document-identity";

export const editorScopeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("outside"),
    patientId: idSchema,
    consultationId: Schema.Null,
  }),
  Schema.Struct({
    kind: Schema.Literal("active"),
    patientId: idSchema,
    consultationId: idSchema,
    expectedEncounterUpdatedAt: isoDateTimeSchema,
    expectedDraftRevision: Schema.NullOr(idSchema),
  }),
]);
export const documentTargetSchema = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("create") }),
  Schema.Struct({
    operation: Schema.Literals(["amend", "certify"]),
    id: idSchema,
    expectedUpdatedAt: isoDateTimeSchema,
    expectedSourceHead: documentHeadSchema,
  }),
]);
export const prepareDocumentReviewSchema = Schema.Struct({
  target: documentTargetSchema,
  editorScope: editorScopeSchema,
  mode: documentModeSchema,
  content: documentContentSchema,
  reuseSource: Schema.optionalKey(documentReuseSourceSchema),
  identityCheck: Schema.optionalKey(identityCheckInputSchema),
  letterheadId: Schema.optionalKey(idSchema),
  expectedLetterheadSourceHead: Schema.optionalKey(documentHeadSchema),
}).check(
  Schema.makeFilter(({ target, content }) =>
    content.kind === "encounterDocument"
      ? target.operation !== "create"
      : target.operation !== "certify",
  ),
  Schema.makeFilter(
    ({ reuseSource, content, target }) =>
      !reuseSource || (target.operation === "create" && reuseSource.kind === content.kind),
    { message: "Reutilize somente uma versão do mesmo tipo para criar novo documento." },
  ),
  Schema.makeFilter(
    ({ letterheadId, expectedLetterheadSourceHead, mode }) =>
      !!letterheadId === !!expectedLetterheadSourceHead &&
      (mode !== "clinical_record" || !letterheadId),
    { message: "Confira a revisão exata do timbrado decorativo." },
  ),
);
export const preparedDocumentSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  kind: documentKindSchema,
  operation: documentOperationSchema,
  editorScope: editorScopeSchema,
  target: documentTargetSchema,
  mode: documentModeSchema,
  identity: documentIdentityStateSchema,
  content: documentContentSchema,
  reuseSource: Schema.optionalKey(documentReuseSourceSchema),
  preparedAt: isoDateTimeSchema,
  documentDate: calendarDateSchema,
  purpose: documentPurposeSchema,
  provenance: documentReviewProvenanceSchema,
  protocolContextRevision: Schema.optionalKey(documentHeadSchema),
  regimeAssessment: Schema.optionalKey(regimeAssessmentSchema),
  prescriptionSafety: Schema.optionalKey(prescriptionSafetyAssessmentSchema),
  layout: Schema.optionalKey(documentLayoutSnapshotSchema),
  model: documentRenderModelSchema,
}).check(
  Schema.makeFilter(
    (snapshot) =>
      !snapshot.reuseSource ||
      (snapshot.operation === "create" &&
        snapshot.kind === snapshot.reuseSource.kind &&
        snapshot.provenance.kind === "manual"),
  ),
  Schema.makeFilter((snapshot) =>
    snapshot.provenance.kind === "manual"
      ? !snapshot.protocolContextRevision
      : !!snapshot.protocolContextRevision,
  ),
);
const reviewFields = {
  snapshot: preparedDocumentSnapshotSchema,
  issues: Schema.Array(documentIssueDetailSchema),
};
export const documentReviewResultSchema = Schema.Union([
  Schema.Struct({
    ...reviewFields,
    status: Schema.Literal("blocked"),
    reviewId: Schema.Null,
    expiresAt: Schema.Null,
  }),
  Schema.Struct({
    ...reviewFields,
    status: Schema.Literal("reviewable"),
    reviewId: idSchema,
    expiresAt: isoDateTimeSchema,
  }),
]);
export const confirmDocumentReviewSchema = Schema.Struct({
  kind: documentKindSchema,
  reviewId: idSchema,
  requestId: idSchema,
  approved: Schema.Literal(true),
  warningOverride: Schema.optionalKey(Schema.NullOr(prescriptionWarningOverrideSchema)),
  amendmentReason: Schema.optionalKey(
    Schema.Trim.check(Schema.isMinLength(5), Schema.isMaxLength(1000)),
  ),
});
export const confirmDocumentReviewResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("prescription"),
    entity: prescriptionSchema,
    sourceHead: documentHeadSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("examRequest"),
    entity: examRequestSchema,
    sourceHead: documentHeadSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("medicalCertificate"),
    entity: medicalCertificateSchema,
    sourceHead: documentHeadSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("encounterDocument"),
    entity: encounterDocumentSchema,
    sourceHead: documentHeadSchema,
  }),
]);

export type EditorScope = Schema.Schema.Type<typeof editorScopeSchema>;
export type DocumentTarget = Schema.Schema.Type<typeof documentTargetSchema>;
export type PrepareDocumentReview = Schema.Schema.Type<typeof prepareDocumentReviewSchema>;
export type PreparedDocumentSnapshot = Schema.Schema.Type<typeof preparedDocumentSnapshotSchema>;
export type DocumentReviewResult = Schema.Schema.Type<typeof documentReviewResultSchema>;
export type ConfirmDocumentReview = Schema.Schema.Type<typeof confirmDocumentReviewSchema>;
export type ConfirmDocumentReviewResult = Schema.Schema.Type<
  typeof confirmDocumentReviewResultSchema
>;

export const prepareAiPrescriptionReviewSchema = Schema.Struct({
  proposalId: ProposalId,
  selectedMedications: Schema.optionalKey(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
  ),
  quantities: Schema.Array(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120))).check(
    Schema.isMinLength(1),
  ),
  editorScope: editorScopeSchema,
  mode: documentModeSchema,
  identityCheck: Schema.optionalKey(identityCheckInputSchema),
  letterheadId: Schema.optionalKey(idSchema),
  expectedLetterheadSourceHead: Schema.optionalKey(documentHeadSchema),
}).check(
  Schema.makeFilter(
    ({ letterheadId, expectedLetterheadSourceHead, mode }) =>
      !!letterheadId === !!expectedLetterheadSourceHead &&
      (mode !== "clinical_record" || !letterheadId),
    { message: "Confira a revisão exata do timbrado decorativo." },
  ),
);
export type PrepareAiPrescriptionReview = Schema.Schema.Type<
  typeof prepareAiPrescriptionReviewSchema
>;

export const documentOutputInputSchema = Schema.Struct({
  kind: documentKindSchema,
  sourceId: idSchema,
  patientId: idSchema,
  expectedSourceHead: documentHeadSchema,
});
const outputSourceFields = {
  kind: documentKindSchema,
  sourceId: idSchema,
  patientId: idSchema,
  sourceHead: documentHeadSchema,
};
export const documentOutputSchema = Schema.Union([
  Schema.Struct({
    ...outputSourceFields,
    status: Schema.Literal("blocked"),
    reason: Schema.NonEmptyString,
  }),
  Schema.Struct({
    ...outputSourceFields,
    status: Schema.Literals(["paper", "electronic_candidate"]),
    sourceUpdatedAt: isoDateTimeSchema,
    issueReviewDigest: documentHeadSchema,
    signingEligible: Schema.Boolean,
    title: Schema.NonEmptyString,
    text: Schema.NonEmptyString,
    logoDataUrl: Schema.optionalKey(Schema.String),
    marginMm: Schema.optionalKey(Schema.Int),
  }),
]);
export type DocumentOutputInput = typeof documentOutputInputSchema.Type;
export type DocumentOutput = typeof documentOutputSchema.Type;
