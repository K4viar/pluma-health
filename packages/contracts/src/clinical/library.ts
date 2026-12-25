import { Schema, Struct } from "effect";
import { withFieldDefault } from "../schema";
import { idSchema, isoDateTimeSchema, jsonValueSchema } from "../shared";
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
