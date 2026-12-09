import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";
import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import type { ZdrAllowlistEntry } from "./deidentification";

const openRouterOrigins = new Set([
  "https://openrouter.ai",
  "https://us.openrouter.ai",
  "https://eu.openrouter.ai",
]);

// Accept only the ordinary text chat request contract produced by our SDK.
const requestFields = new Set([
  "model",
  "messages",
  "max_tokens",
  "max_completion_tokens",
  "temperature",
  "top_p",
  "frequency_penalty",
  "presence_penalty",
  "stop",
  "seed",
  "stream",
  "stream_options",
  "response_format",
  "n",
]);
const messageFields = new Set(["role", "content"]);
const textFields = new Set(["type", "text"]);
const roles = new Set(["system", "developer", "user", "assistant"]);
const schemaFields = new Set(["name", "description", "strict", "schema"]);
const slug = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/u;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function onlyFields(value: Record<string, unknown>, fields: ReadonlySet<string>) {
  return Object.keys(value).every((key) => fields.has(key));
}
function validMessage(value: unknown) {
  if (
    !record(value) ||
    !onlyFields(value, messageFields) ||
    typeof value.role !== "string" ||
    !roles.has(value.role)
  )
    return false;
  return (
    typeof value.content === "string" ||
    (Array.isArray(value.content) &&
      value.content.length > 0 &&
      value.content.every(
        (part) =>
          record(part) &&
          onlyFields(part, textFields) &&
          part.type === "text" &&
          typeof part.text === "string",
      ))
  );
}
function validResponseFormat(value: unknown) {
  if (value === undefined) return true;
  if (!record(value)) return false;
  if (value.type === "text" || value.type === "json_object") return Object.keys(value).length === 1;
  if (value.type !== "json_schema" || Object.keys(value).length !== 2 || !record(value.json_schema))
    return false;
  const spec = value.json_schema;
  return (
    onlyFields(spec, schemaFields) &&
    typeof spec.name === "string" &&
    (spec.description === undefined || typeof spec.description === "string") &&
    (spec.strict === undefined || typeof spec.strict === "boolean") &&
    record(spec.schema)
  );
}
function validStreamOptions(value: unknown) {
  return (
    value === undefined ||
    (record(value) && Object.keys(value).length === 1 && typeof value.include_usage === "boolean")
  );
}
function rejectRequest(): never {
  throw new ZdrPolicyViolationError({
    message: "Solicitação OpenRouter fora do contrato ZDR textual autorizado.",
  });
}

/** Transport-only metadata, applied after the authorized textual privacy policy.
 * Never expose a patient, encounter, clinician or vault ID to a routing service. */
export function openRouterZdrTransform(
  provider: CloudZdrProvider,
  allowlist: readonly ZdrAllowlistEntry[],
  sessionId?: string,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  const url = new URL(provider.baseUrl);
  if (!openRouterOrigins.has(url.origin)) return undefined;
  const matches = allowlist.filter(
    (entry) =>
      entry.id === provider.zdrAllowlistId &&
      entry.providerId === provider.providerId &&
      entry.baseUrl === provider.baseUrl &&
      entry.models.includes(provider.model),
  );
  const entry = matches[0];
  const approval = entry?.openRouter;
  if (
    url.pathname.replace(/\/$/u, "") !== "/api/v1" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !slug.test(provider.model) ||
    provider.model.startsWith("openrouter/") ||
    matches.length !== 1 ||
    entry?.models.length !== 1 ||
    approval?.strictZdrVerified !== true ||
    approval.approvedCredentialRef !== provider.apiKeyRef ||
    !approval.providers.length ||
    // A bare provider slug is a wildcard across endpoint variants.
    approval.providers.some((name) => !slug.test(name)) ||
    (sessionId !== undefined && !/^[a-f0-9]{64}$/u.test(sessionId))
  ) {
    throw new ZdrPolicyViolationError({
      message:
        "OpenRouter exige guardrail ZDR estrito verificado, credencial, modelo e endpoints específicos aprovados.",
    });
  }
  const model = provider.model;
  const only = [...new Set(approval.providers)];
  return (body) => {
    // Unknown fields fail closed, including features added by the gateway later.
    // Only the trusted route may introduce routing or affinity metadata.
    if (
      !record(body) ||
      !onlyFields(body, requestFields) ||
      body.model !== model ||
      !Array.isArray(body.messages) ||
      !body.messages.length ||
      !body.messages.every(validMessage) ||
      !validResponseFormat(body.response_format) ||
      !validStreamOptions(body.stream_options) ||
      (body.n !== undefined && body.n !== 1) ||
      (body.max_tokens !== undefined && body.max_completion_tokens !== undefined)
    )
      rejectRequest();
    return {
      ...body,
      provider: {
        only,
        allow_fallbacks: false,
        zdr: true,
        data_collection: "deny",
        require_parameters: true,
      },
      ...(sessionId && { session_id: sessionId }),
    };
  };
}
