import { readJson, runHttpRequest } from "@pluma/client-runtime/rpc";
import { assistantMessagesPath, readAssistantMessageStream } from "@pluma/client-runtime/assistant";
import {
  assistantDocumentAssistInputSchema,
  assistantDocumentAssistOutputSchema,
  assistantThreadSchema,
  assistantSnapshotSchema,
  type AssistantSnapshot,
  patientOverviewResponseSchema,
  patientOverviewVersionSchema,
  type PatientOverviewSummary,
  createAssistantThreadInputSchema,
  sendAssistantMessageInputSchema,
} from "@pluma/contracts/ai/assistant";
import { savedPromptSchema } from "@pluma/contracts/clinical/library";
import { TransportError } from "@pluma/contracts/errors";
import { Schema } from "effect";
import { clientRuntime } from "../../connection/runtime";
import { getActiveApiBaseUrl } from "./client";

const threads = "/api/assistant/threads";
const threadPath = (id: string) => threads + "/" + encodeURIComponent(id);
const threadList = Schema.Array(assistantThreadSchema);
const promptList = Schema.Union([
  Schema.Array(savedPromptSchema),
  Schema.Struct({ prompts: Schema.Array(savedPromptSchema) }),
]);
type Query = { search?: string; patientId?: string; consultationId?: string; trashed?: boolean };

function invalidResponse() {
  return new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

function decode<A>(schema: Schema.Decoder<A>, value: unknown): A {
  const result = Schema.decodeUnknownResult(schema)(value);
  if (result._tag === "Success") return result.success;
  throw invalidResponse();
}

function request<A>(
  path: string,
  read: (response: Response, assertCurrent: () => void) => Promise<A>,
  init: RequestInit = {},
) {
  const base = getActiveApiBaseUrl();
  const { accessEpoch, fetch, run } = clientRuntime.http;
  const epoch = accessEpoch();
  const assertCurrent = () => {
    if (epoch === null || accessEpoch() !== epoch || getActiveApiBaseUrl() !== base)
      throw new TransportError({
        status: 409,
        message: "O contexto de acesso mudou. Tente novamente.",
      });
  };
  return runHttpRequest(
    async (signal) => {
      assertCurrent();
      const response = await fetch(new URL(path, base), {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        ...init,
        signal,
      });
      assertCurrent();
      const result = await read(response, assertCurrent);
      assertCurrent();
      return result;
    },
    { signal: init.signal ?? undefined },
    run,
  );
}

function json<A>(
  path: string,
  schema: Schema.Decoder<A>,
  method = "GET",
  payload?: unknown,
  signal?: AbortSignal,
) {
  return request(path, async (response) => decode(schema, await readJson(response)), {
    method,
    ...(signal && { signal }),
    ...(payload !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
  });
}

export function listAssistantThreads(query: Query = {}) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value) params.set(name, String(value));
  return json(threads + "?" + params, threadList);
}

export const getAssistantThread = (id: string, signal?: AbortSignal) =>
  json(threadPath(id) + "?revision=1", assistantSnapshotSchema, "GET", undefined, signal);
export const createAssistantThread = (
  input: typeof createAssistantThreadInputSchema.Encoded = {},
) => json(threads + "?revision=1", assistantSnapshotSchema, "POST", input);
export const renameAssistantThread = (id: string, title: string) =>
  json(threadPath(id), assistantThreadSchema, "PATCH", { title });
export const deleteAssistantThread = (id: string) =>
  json(threadPath(id), Schema.Struct({ trashed: Schema.Boolean }), "DELETE");
export const restoreAssistantThread = (id: string) =>
  json(threadPath(id) + "/restore", assistantThreadSchema, "POST");
export const cancelAssistantGeneration = (id: string) =>
  json(threadPath(id) + "/cancel", Schema.Struct({ cancelled: Schema.Boolean }), "POST");
export const improveDocumentWithAssistant = (
  input: typeof assistantDocumentAssistInputSchema.Encoded,
) => json("/api/assistant/improve-document", assistantDocumentAssistOutputSchema, "POST", input);

export async function listAssistantPrompts() {
  const value = await json("/api/library/prompts", promptList);
  return "prompts" in value ? value.prompts : value;
}

export function sendAssistantMessageStream(
  id: string,
  input: typeof sendAssistantMessageInputSchema.Encoded,
  options: {
    onDelta: (delta: string) => void;
    signal: AbortSignal;
    baseThread?: AssistantSnapshot | undefined;
  },
) {
  return request(
    assistantMessagesPath(id, options.baseThread),
    (response, assertCurrent) =>
      readAssistantMessageStream(response, { ...options, threadId: id, assertCurrent }),
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify(input),
      signal: options.signal,
    },
  );
}

export function patientOverviewVersion(patientId: string, signal: AbortSignal) {
  return request(
    "/api/assistant/patients/" + encodeURIComponent(patientId) + "/overview-version",
    async (response) => decode(patientOverviewVersionSchema, await readJson(response)),
    { signal },
  );
}

export function generatePatientOverviewSummary(
  patientId: string,
  signal: AbortSignal,
  previous?: PatientOverviewSummary,
) {
  return request(
    "/api/assistant/patients/" + encodeURIComponent(patientId) + "/overview-summary",
    async (response) => {
      const result = decode(patientOverviewResponseSchema, await readJson(response));
      if ("unchanged" in result) {
        if (!previous || previous.snapshot !== result.snapshot) throw invalidResponse();
        return previous;
      }
      return result;
    },
    {
      method: "POST",
      signal,
      ...(previous && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ knownSnapshot: previous.snapshot }),
      }),
    },
  );
}
