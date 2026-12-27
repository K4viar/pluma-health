import { Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import {
  type ClinicalLibraryItemKind,
  type CreateAssistantMemoryInput,
  type CreateDocumentTemplateInput,
  type CreateKnowledgeDocumentInput,
  type CreateSavedPromptInput,
  type LibraryScope,
  type RecordClinicalLibraryReviewInput,
  type UpdateAssistantMemoryInput,
  type UpdateDocumentTemplateInput,
  type UpdateSavedPromptInput,
  assistantMemorySchema,
  clinicalLibraryReviewSchema,
  documentTemplateSchema,
  knowledgeDocumentSchema,
  knowledgeSearchHitSchema,
  savedPromptSchema,
} from "@pluma/contracts/clinical/library";
import {
  type CreateLetterheadInput,
  type UpdateLetterheadInput,
  letterheadSchema,
} from "@pluma/contracts/clinical/encounter-documents";
import { requestJson, type RpcMethod, type RpcRequestInput } from "@pluma/client-runtime/rpc";
import { clientRuntime } from "../../connection/runtime";
import { getActiveApiBaseUrl } from "./client";

async function apiFetch(path: string, method: RpcMethod = "$get", input?: RpcRequestInput) {
  const base = getActiveApiBaseUrl();
  const { accessEpoch, fetch, run } = clientRuntime.http;
  const epoch = accessEpoch();
  const assertAccess = () => {
    if (epoch === null || epoch !== accessEpoch() || base !== getActiveApiBaseUrl())
      throw new TransportError({
        status: 409,
        message: "O contexto de acesso mudou. Tente novamente.",
      });
  };
  assertAccess();
  const response = await requestJson(
    base,
    path.split("/"),
    method,
    input,
    fetch,
    undefined,
    run,
  ).catch((error: unknown) => {
    assertAccess();
    throw error;
  });
  assertAccess();
  return response;
}
const summarySchema = Schema.Struct({
  templates: Schema.Number,
  defaultTemplate: Schema.NullOr(Schema.String),
  letterheads: Schema.Number,
  defaultLetterhead: Schema.NullOr(Schema.String),
  prompts: Schema.Number,
  knowledge: Schema.Number,
  memories: Schema.Number,
});
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const templates = Schema.Struct({ templates: Schema.Array(documentTemplateSchema) });
const template = Schema.Struct({ template: documentTemplateSchema });
const prompts = Schema.Struct({ prompts: Schema.Array(savedPromptSchema) });
const prompt = Schema.Struct({ prompt: savedPromptSchema });
const memories = Schema.Struct({ memories: Schema.Array(assistantMemorySchema) });
const memory = Schema.Struct({ memory: assistantMemorySchema });
const documents = Schema.Struct({
  documents: Schema.Array(
    knowledgeDocumentSchema.mapFields(({ contentText, ...fields }) => fields),
  ),
});
const document = Schema.Struct({ document: knowledgeDocumentSchema });
const hits = Schema.Struct({ hits: Schema.Array(knowledgeSearchHitSchema) });
const letterheadList = Schema.Struct({ letterheads: Schema.Array(letterheadSchema) });
const letterhead = Schema.Struct({ letterhead: letterheadSchema });
const clinicalReviewList = Schema.Struct({ reviews: Schema.Array(clinicalLibraryReviewSchema) });
const clinicalReview = Schema.Struct({ review: clinicalLibraryReviewSchema });

async function read<A, I>(schema: Schema.Codec<A, I>, request: Promise<unknown>): Promise<A> {
  const value = await request;
  const result = Schema.decodeUnknownResult(schema)(value);
  if (result._tag === "Success") return result.success;
  throw new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

type Filters = { search?: string; sort?: "recent" | "most-used"; trashed?: boolean };

export const listLibrarySummary = () =>
  read(summarySchema, apiFetch("api/library/summary", "$get"));
export const listLibraryTemplates = async (
  query: Filters & { category?: string; specialty?: string; favorites?: boolean } = {},
) => (await read(templates, apiFetch("api/library/templates", "$get", { query }))).templates;
export const getLibraryTemplate = async (id: string) =>
  (await read(template, apiFetch("api/library/templates/:id", "$get", { param: { id } }))).template;
export const createLibraryTemplate = async (json: CreateDocumentTemplateInput) =>
  (await read(template, apiFetch("api/library/templates", "$post", { json }))).template;
export const updateLibraryTemplate = async (id: string, json: UpdateDocumentTemplateInput) =>
  (await read(template, apiFetch("api/library/templates/:id", "$patch", { param: { id }, json })))
    .template;
export const trashLibraryTemplate = (id: string, reason?: string) =>
  read(ok, apiFetch("api/library/templates/:id", "$delete", { param: { id }, json: { reason } }));
export const restoreLibraryTemplate = (id: string) =>
  read(template, apiFetch("api/library/templates/:id/restore", "$post", { param: { id } }));
export const recordLibraryTemplateUse = (id: string) =>
  read(template, apiFetch("api/library/templates/:id/use", "$post", { param: { id } }));

export const listLibraryPrompts = async (query: Filters & { scope?: "all" | LibraryScope } = {}) =>
  (await read(prompts, apiFetch("api/library/prompts", "$get", { query }))).prompts;
export const createLibraryPrompt = async (json: CreateSavedPromptInput) =>
  (await read(prompt, apiFetch("api/library/prompts", "$post", { json }))).prompt;
export const updateLibraryPrompt = async (id: string, json: UpdateSavedPromptInput) =>
  (await read(prompt, apiFetch("api/library/prompts/:id", "$patch", { param: { id }, json })))
    .prompt;
export const trashLibraryPrompt = (id: string, reason?: string) =>
  read(ok, apiFetch("api/library/prompts/:id", "$delete", { param: { id }, json: { reason } }));
export const restoreLibraryPrompt = (id: string) =>
  read(prompt, apiFetch("api/library/prompts/:id/restore", "$post", { param: { id } }));

export const listLibraryMemories = async () =>
  (await read(memories, apiFetch("api/library/memories", "$get"))).memories;
export const createLibraryMemory = (json: CreateAssistantMemoryInput) =>
  read(memory, apiFetch("api/library/memories", "$post", { json }));
export const updateLibraryMemory = (id: string, json: UpdateAssistantMemoryInput) =>
  read(memory, apiFetch("api/library/memories/:id", "$patch", { param: { id }, json }));
export const deleteLibraryMemory = (id: string) =>
  read(ok, apiFetch("api/library/memories/:id", "$delete", { param: { id } }));

export const listLibraryKnowledge = async () =>
  (await read(documents, apiFetch("api/library/knowledge", "$get"))).documents;
export const createLibraryKnowledge = (json: CreateKnowledgeDocumentInput) =>
  read(document, apiFetch("api/library/knowledge", "$post", { json }));
export const deleteLibraryKnowledge = (id: string) =>
  read(ok, apiFetch("api/library/knowledge/:id", "$delete", { param: { id } }));
export const searchLibraryKnowledge = async (query: string, limit?: number) =>
  (await read(hits, apiFetch("api/library/knowledge/search", "$post", { json: { query, limit } })))
    .hits;

export const listLibraryLetterheads = async () =>
  (await read(letterheadList, apiFetch("api/letterheads", "$get"))).letterheads;
export const createLibraryLetterhead = (json: CreateLetterheadInput) =>
  read(letterhead, apiFetch("api/letterheads", "$post", { json }));
export const updateLibraryLetterhead = (id: string, json: UpdateLetterheadInput) =>
  read(letterhead, apiFetch("api/letterheads/:id", "$patch", { param: { id }, json }));
export const deleteLibraryLetterhead = (id: string) =>
  read(ok, apiFetch("api/letterheads/:id", "$delete", { param: { id } }));

export const listClinicalLibraryReviews = async (
  query: { itemKind?: ClinicalLibraryItemKind; itemId?: string; itemVersion?: string } = {},
) =>
  (await read(clinicalReviewList, apiFetch("api/library/clinical-reviews", "$get", { query })))
    .reviews;

export const recordClinicalLibraryReview = async (json: RecordClinicalLibraryReviewInput) =>
  (await read(clinicalReview, apiFetch("api/library/clinical-reviews", "$post", { json }))).review;
