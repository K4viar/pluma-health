import type { CloudZdrProvider } from "@medsuite/contracts/ai/provider-config";
import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import type { ZdrAllowlistEntry } from "./deidentification";

const openRouterOrigins = new Set([
  "https://openrouter.ai",
  "https://us.openrouter.ai",
  "https://eu.openrouter.ai",
]);

/** Transport-only metadata, applied after mandatory local de-identification.
 * Never expose a patient, encounter, clinician or vault ID to a routing service. */
export function openRouterZdrTransform(
  provider: CloudZdrProvider,
  allowlist: readonly ZdrAllowlistEntry[],
  sessionId?: string,
): ((body: Record<string, unknown>) => Record<string, unknown>) | undefined {
  const url = new URL(provider.baseUrl);
  if (!openRouterOrigins.has(url.origin)) return undefined;
  const approval = allowlist.find(
    (entry) =>
      entry.id === provider.zdrAllowlistId &&
      entry.providerId === provider.providerId &&
      entry.baseUrl === provider.baseUrl &&
      entry.models.includes(provider.model),
  )?.openRouter;
  if (
    url.pathname.replace(/\/$/u, "") !== "/api/v1" ||
    approval?.strictZdrVerified !== true ||
    !approval.providers.length ||
    approval.providers.some((name) => !name.trim()) ||
    (sessionId !== undefined && !/^[a-f0-9]{64}$/u.test(sessionId))
  ) {
    throw new ZdrPolicyViolationError({
      message: "OpenRouter exige guardrail ZDR estrito verificado e endpoints aprovados.",
    });
  }
  const only = [...new Set(approval.providers)];
  return (body) => {
    // The strict provider block is the enforcement point for the DPA rule
    // against web search, plugins, tools and fallback routing. Drop any
    // caller-supplied fields that could re-enable them, and never forward a
    // session id that was not validated here.
    const {
      plugins: _plugins,
      models: _models,
      route: _route,
      transforms: _transforms,
      web_search_options: _webSearchOptions,
      session_id: _sessionId,
      ...rest
    } = body;
    return {
      ...rest,
      provider: { only, allow_fallbacks: false, zdr: true, data_collection: "deny" },
      ...(sessionId && { session_id: sessionId }),
    };
  };
}
