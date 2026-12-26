import { Schema, Struct } from "effect";
import { roleSchema } from "../permissions";
import { NonEmptyString, withFieldDefault } from "../schema";
import { calendarDateSchema, idSchema, isoDateTimeSchema, jsonValueSchema } from "../shared";
import { purposeTemplateMetadataSchema } from "./document-purpose-fields";
import { templateWorkflowSchema } from "./template-workflow";
export * from "./template-workflow";

export const libraryScopeSchema = Schema.Literals(["personal", "organization"]);

const richTextSchema = Schema.StructWithRest(
  Schema.Struct({
    type: Schema.String,
    content: Schema.optional(Schema.Array(jsonValueSchema).pipe(Schema.mutable)),
  }).mapFields(Struct.map(Schema.mutableKey)),
  [Schema.Record(Schema.String, Schema.Unknown)],
);

export const documentTemplateSchema = Schema.Struct({
  id: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  category: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  specialty: Schema.String.check(Schema.isMaxLength(120)),
  description: Schema.String.check(Schema.isMaxLength(500)),
  scope: libraryScopeSchema,
  isBuiltin: Schema.Boolean,
  contentRevision: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  ),
  purposeTemplate: Schema.optionalKey(purposeTemplateMetadataSchema),
  workflow: Schema.optionalKey(templateWorkflowSchema),
  isFavorite: Schema.Boolean,
  isDefault: Schema.Boolean,
  usageCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  contentJson: richTextSchema,
  ownerUserId: Schema.NullOr(Schema.String),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createDocumentTemplateInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  category: withFieldDefault(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
    () => "Geral",
  ),
  specialty: withFieldDefault(Schema.String.check(Schema.isMaxLength(120)), () => "Clínica Médica"),
  description: withFieldDefault(Schema.String.check(Schema.isMaxLength(500)), () => ""),
  scope: withFieldDefault(libraryScopeSchema, () => "personal" as const),
  workflow: Schema.optionalKey(templateWorkflowSchema),
  isFavorite: withFieldDefault(Schema.Boolean, () => false),
  isDefault: withFieldDefault(Schema.Boolean, () => false),
  contentJson: richTextSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const updateDocumentTemplateInputSchema = Schema.Struct({
  expectedContentRevision: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  ),
  title: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
  category: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  specialty: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  scope: Schema.optional(libraryScopeSchema),
  workflow: Schema.optionalKey(templateWorkflowSchema),
  isFavorite: Schema.optional(Schema.Boolean),
  isDefault: Schema.optional(Schema.Boolean),
  usageCount: Schema.optional(
    Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  contentJson: Schema.optional(richTextSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const savedPromptSchema = Schema.Struct({
  id: idSchema,
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  description: Schema.String.check(Schema.isMaxLength(500)),
  body: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(12000)),
  scope: libraryScopeSchema,
  ownerUserId: Schema.String,
  usageCount: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createSavedPromptInputSchema = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  description: withFieldDefault(Schema.String.check(Schema.isMaxLength(500)), () => ""),
  body: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(12000)),
  scope: withFieldDefault(libraryScopeSchema, () => "personal" as const),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateSavedPromptInputSchema = Schema.Struct({
  name: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160))),
  description: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  body: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(12000))),
  scope: Schema.optional(libraryScopeSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export const assistantMemorySchema = Schema.Struct({
  id: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  instruction: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  scope: libraryScopeSchema,
  active: Schema.Boolean,
  ownerUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createAssistantMemoryInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  instruction: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  scope: withFieldDefault(libraryScopeSchema, () => "personal" as const),
  active: withFieldDefault(Schema.Boolean, () => true),
}).mapFields(Struct.map(Schema.mutableKey));

export const updateAssistantMemoryInputSchema = Schema.Struct({
  title: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160))),
  instruction: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)),
  ),
  scope: Schema.optional(libraryScopeSchema),
  active: Schema.optional(Schema.Boolean),
}).mapFields(Struct.map(Schema.mutableKey));

export const knowledgeDocumentSchema = Schema.Struct({
  id: idSchema,
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  category: Schema.String.check(Schema.isMaxLength(120)),
  fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  mimeType: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  sizeBytes: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
  contentText: Schema.String.check(Schema.isMaxLength(500_000)),
  sourceReference: Schema.String.check(Schema.isMaxLength(300)),
  scope: libraryScopeSchema,
  ownerUserId: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const createKnowledgeDocumentInputSchema = Schema.Struct({
  title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  category: withFieldDefault(Schema.String.check(Schema.isMaxLength(120)), () => "Protocolo"),
  fileName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(240)),
  mimeType: withFieldDefault(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
    () => "text/plain",
  ),
  contentText: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500_000)),
  sourceReference: withFieldDefault(Schema.String.check(Schema.isMaxLength(300)), () => ""),
  scope: withFieldDefault(libraryScopeSchema, () => "organization" as const),
}).mapFields(Struct.map(Schema.mutableKey));

export const knowledgeSearchHitSchema = Schema.Struct({
  documentId: idSchema,
  title: Schema.String,
  category: Schema.String,
  sourceReference: Schema.String,
  excerpt: Schema.String,
  score: Schema.Finite,
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalLibraryItemKindSchema = Schema.Literals(["medcalc", "rx_protocol"]);
export const clinicalLibraryReviewStatusSchema = Schema.Literals([
  "pending",
  "approved",
  "limited",
]);

export const clinicalLibraryAssociatedCalculationSchema = Schema.Struct({
  calculatorId: NonEmptyString,
  calculatorVersion: NonEmptyString,
  verificationStatus: Schema.optionalKey(
    Schema.Literals(["source-verified", "partially-verified", "compiled-only", "unverified"]),
  ),
}).mapFields(Struct.map(Schema.mutableKey));

export const clinicalLibraryTemporalProvenanceSchema = Schema.Struct({
  reviewedAt: isoDateTimeSchema,
  sourceCheckedAt: Schema.optionalKey(calendarDateSchema),
  sourceReference: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  validUntil: Schema.optionalKey(calendarDateSchema),
}).mapFields(Struct.map(Schema.mutableKey));

const reviewConstraint = (review: {
  readonly status: "pending" | "approved" | "limited";
  readonly humanReviewConfirmed: boolean;
  readonly divergenceReason?: string | undefined;
  readonly sourceCheckedAt?: string | undefined;
  readonly validUntil?: string | undefined;
  readonly temporalProvenance?: {
    readonly sourceCheckedAt?: string | undefined;
    readonly validUntil?: string | undefined;
  };
}) => {
  if (review.status === "approved" && !review.humanReviewConfirmed) {
    return "Aprovação clínica exige confirmação explícita da revisão humana.";
  }
  if (review.status === "pending" && review.humanReviewConfirmed) {
    return "Estado pendente não pode marcar revisão humana como concluída.";
  }
  if (review.status === "limited" && !review.divergenceReason?.trim()) {
    return "Estado limitado exige motivo de divergência ou limitação.";
  }
  const checkedAt = review.temporalProvenance?.sourceCheckedAt ?? review.sourceCheckedAt;
  const until = review.temporalProvenance?.validUntil ?? review.validUntil;
  if (checkedAt && until && until < checkedAt) {
    return "A data de reavaliação deve ser igual ou posterior à conferência da fonte.";
  }
  return undefined;
};

export const clinicalLibraryReviewSchema = Schema.Struct({
  id: idSchema,
  itemKind: clinicalLibraryItemKindSchema,
  itemId: NonEmptyString,
  itemVersion: NonEmptyString,
  variantId: Schema.optionalKey(NonEmptyString),
  status: clinicalLibraryReviewStatusSchema,
  humanReviewConfirmed: Schema.Boolean,
  divergenceReason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  associatedCalculation: Schema.optionalKey(clinicalLibraryAssociatedCalculationSchema),
  temporalProvenance: clinicalLibraryTemporalProvenanceSchema,
  reviewedByUserId: NonEmptyString,
  reviewedByName: NonEmptyString,
  reviewedByRole: roleSchema,
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(Schema.makeFilter(reviewConstraint));

export const recordClinicalLibraryReviewInputSchema = Schema.Struct({
  itemKind: clinicalLibraryItemKindSchema,
  itemId: NonEmptyString,
  itemVersion: NonEmptyString,
  variantId: Schema.optionalKey(NonEmptyString),
  status: clinicalLibraryReviewStatusSchema,
  humanReviewConfirmed: withFieldDefault(Schema.Boolean, () => false),
  divergenceReason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
  associatedCalculation: Schema.optionalKey(clinicalLibraryAssociatedCalculationSchema),
  sourceCheckedAt: Schema.optionalKey(calendarDateSchema),
  sourceReference: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(400))),
  validUntil: Schema.optionalKey(calendarDateSchema),
  notes: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
})
  .mapFields(Struct.map(Schema.mutableKey))
  .check(Schema.makeFilter(reviewConstraint));

export type LibraryScope = Schema.Schema.Type<typeof libraryScopeSchema>;
export type DocumentTemplate = Schema.Schema.Type<typeof documentTemplateSchema>;
export type CreateDocumentTemplateInput = Schema.Schema.Type<
  typeof createDocumentTemplateInputSchema
>;
export type UpdateDocumentTemplateInput = Schema.Schema.Type<
  typeof updateDocumentTemplateInputSchema
>;
export type SavedPrompt = Schema.Schema.Type<typeof savedPromptSchema>;
export type CreateSavedPromptInput = Schema.Schema.Type<typeof createSavedPromptInputSchema>;
export type UpdateSavedPromptInput = Schema.Schema.Type<typeof updateSavedPromptInputSchema>;
export type AssistantMemory = Schema.Schema.Type<typeof assistantMemorySchema>;
export type CreateAssistantMemoryInput = Schema.Schema.Type<
  typeof createAssistantMemoryInputSchema
>;
export type UpdateAssistantMemoryInput = Schema.Schema.Type<
  typeof updateAssistantMemoryInputSchema
>;
export type KnowledgeDocument = Schema.Schema.Type<typeof knowledgeDocumentSchema>;
export type CreateKnowledgeDocumentInput = Schema.Schema.Type<
  typeof createKnowledgeDocumentInputSchema
>;
export type KnowledgeSearchHit = Schema.Schema.Type<typeof knowledgeSearchHitSchema>;
export type ClinicalLibraryItemKind = Schema.Schema.Type<typeof clinicalLibraryItemKindSchema>;
export type ClinicalLibraryReviewStatus = Schema.Schema.Type<
  typeof clinicalLibraryReviewStatusSchema
>;
export type ClinicalLibraryReview = Schema.Schema.Type<typeof clinicalLibraryReviewSchema>;
export type RecordClinicalLibraryReviewInput = Schema.Schema.Type<
  typeof recordClinicalLibraryReviewInputSchema
>;

export function resolveVersionedLibraryReview(
  reviews: readonly ClinicalLibraryReview[],
  target: {
    readonly itemKind: ClinicalLibraryItemKind;
    readonly itemId: string;
    readonly currentVersion: string;
    readonly variantId?: string | undefined;
  },
) {
  const matching = reviews
    .filter(
      (review) =>
        review.itemKind === target.itemKind &&
        review.itemId === target.itemId &&
        (target.variantId === undefined
          ? review.variantId === undefined
          : review.variantId === target.variantId),
    )
    .toSorted(
      (a, b) =>
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.updatedAt.localeCompare(a.updatedAt),
    );
  const currentReview =
    matching.find((review) => review.itemVersion === target.currentVersion) ?? null;
  const priorVersions = matching.filter((review) => review.itemVersion !== target.currentVersion);
  const effectiveStatus: ClinicalLibraryReviewStatus = currentReview?.status ?? "pending";
  return {
    currentReview,
    priorVersions,
    effectiveStatus,
    humanReviewConfirmed: currentReview?.humanReviewConfirmed === true,
  };
}
