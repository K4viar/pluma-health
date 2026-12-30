import { admittedResponse, type PrefixAdmission } from "./prefix-admission";
import type { LocalProvider } from "@pluma/contracts/ai/provider-config";

type JsonObject = Record<string, unknown>;
type LocalRequestInit = RequestInit & { proxy?: false; timeout?: number };
type LocalFetch = (
  input: Parameters<typeof fetch>[0],
  init?: LocalRequestInit,
) => Promise<Response>;
const object = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function parsedObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return object(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export interface StrataPrefix {
  readonly message: number;
  readonly chars: number;
}

/** Only recognize our document envelope and its already serialized evidence dictionary.
 * The hint is a character boundary, not a new prompt, summary, or cached answer. */
export function documentPrefixHint(body: JsonObject): StrataPrefix | undefined {
  const messages = body.messages;
  if (!Array.isArray(messages) || ![2, 4].includes(messages.length) || body.tools !== undefined)
    return undefined;
  const [system, user] = messages;
  if (
    !object(system) ||
    system.role !== "system" ||
    !object(user) ||
    user.role !== "user" ||
    typeof user.content !== "string"
  )
    return undefined;
  if (messages.length === 4) {
    const [, , assistant, review] = messages;
    if (
      !object(assistant) ||
      assistant.role !== "assistant" ||
      typeof assistant.content !== "string" ||
      !object(review) ||
      review.role !== "user" ||
      review.content !== '{"etapa":"revisao"}'
    )
      return undefined;
  }
  const context = parsedObject(user.content);
  if (
    !context ||
    !object(context.contextoLocal) ||
    !Array.isArray(context.historico) ||
    !Array.isArray(context.anexos) ||
    typeof context.solicitacao !== "string" ||
    (context.etapa !== "rascunho" && context.etapa !== "revisao")
  )
    return undefined;
  // Verify the exact bytes of the leading JSON member(s) instead of looking for a
  // delimiter that could itself occur inside an attachment or physician prompt.
  if (
    object(context.textos) &&
    Object.values(context.textos).every((text) => typeof text === "string")
  ) {
    const textsPrefix = JSON.stringify({ textos: context.textos }).slice(0, -1);
    if (textsPrefix.length >= 4096 && user.content.startsWith(textsPrefix + ',"contextoLocal":')) {
      // The Strata API uses Unicode code points (Python str), not UTF-16 code units.
      return { message: 1, chars: Array.from(textsPrefix).length };
    }
  }
  const localEnvelope =
    object(context.textos) &&
    Object.values(context.textos).every((text) => typeof text === "string")
      ? { textos: context.textos, contextoLocal: context.contextoLocal }
      : { contextoLocal: context.contextoLocal };
  const localPrefix = JSON.stringify(localEnvelope).slice(0, -1);
  if (localPrefix.length < 2048 || !user.content.startsWith(localPrefix + ',"historico":'))
    return undefined;
  return { message: 1, chars: Array.from(localPrefix).length };
}

/** Pin the shared semantic-field envelope ({estilo, documento, campos, fontes})
 * across draft and verification passes without altering any prompt bytes. */
export function semanticPrefixHint(body: JsonObject): StrataPrefix | undefined {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 2 || body.tools !== undefined)
    return undefined;
  const [system, user] = messages;
  if (
    !object(system) ||
    system.role !== "system" ||
    !object(user) ||
    user.role !== "user" ||
    typeof user.content !== "string"
  )
    return undefined;
  const parsed = parsedObject(user.content);
  if (
    !parsed ||
    typeof parsed.estilo !== "string" ||
    typeof parsed.documento !== "string" ||
    !Array.isArray(parsed.campos) ||
    !Array.isArray(parsed.fontes) ||
    (parsed.etapa !== "rascunho" && parsed.etapa !== "verificacao")
  )
    return undefined;
  const prefix = JSON.stringify({
    estilo: parsed.estilo,
    documento: parsed.documento,
    campos: parsed.campos,
    fontes: parsed.fontes,
  }).slice(0, -1);
  if (prefix.length < 2048 || !user.content.startsWith(prefix + ',"etapa":')) return undefined;
  return { message: 1, chars: Array.from(prefix).length };
}

/** Pin the shared clinical context across Stage 1 (groups) and Stage 2 (protocols)
 * of prescription routing without altering any prompt bytes. */
export function rxPrefixHint(body: JsonObject): StrataPrefix | undefined {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 2 || body.tools !== undefined)
    return undefined;
  const [system, user] = messages;
  if (
    !object(system) ||
    system.role !== "system" ||
    typeof system.content !== "string" ||
    !system.content.startsWith("Roteador de protocolos de prescrição clínica.") ||
    !object(user) ||
    user.role !== "user" ||
    typeof user.content !== "string"
  )
    return undefined;
  const text = user.content;
  const start = text.lastIndexOf("\nTarefa: ");
  if (start < 512 || text.indexOf("\nCatálogo: ", start) < 0) return undefined;
  return { message: 1, chars: Array.from(text.slice(0, start)).length };
}

/** Pin the source snapshot before the individual calculator descriptor.
 * The full calculator spec and schema remain in the request. */
export function scorePrefixHint(body: JsonObject): StrataPrefix | undefined {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length !== 2 || body.tools !== undefined)
    return undefined;
  const [system, user] = messages;
  if (
    !object(system) ||
    system.role !== "system" ||
    typeof system.content !== "string" ||
    !system.content.startsWith("Extraia dados explícitos do paciente:") ||
    !object(user) ||
    user.role !== "user" ||
    typeof user.content !== "string"
  )
    return undefined;
  const text = user.content;
  const start = text.lastIndexOf("\ncalculatorId: ");
  if (start < 2048) return undefined;
  const suffix = text.slice(start);
  const match = /^\ncalculatorId: ("[^"\n]+")\nCalculadora: [^\n]+\nEsquema: ([\s\S]+)$/u.exec(
    suffix,
  );
  if (!match?.[2] || !parsedObject(match[2])) return undefined;
  return { message: 1, chars: Array.from(text.slice(0, start)).length };
}

/** The opt-in assistant layout places an exact evidence snapshot first. */
function assistantPrefixHint(body: JsonObject): StrataPrefix | undefined {
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length < 3 || body.tools !== undefined) return undefined;
  const [system, evidence] = messages;
  if (
    !object(system) ||
    system.role !== "system" ||
    typeof system.content !== "string" ||
    !system.content.includes(
      "A primeira mensagem contém apenas o contexto clínico e os anexos atuais;",
    ) ||
    !object(evidence) ||
    evidence.role !== "user" ||
    typeof evidence.content !== "string" ||
    evidence.content.length < 4096
  )
    return undefined;
  const parsed = parsedObject(evidence.content);
  if (
    !parsed ||
    !object(parsed.contextoLocal) ||
    !Array.isArray(parsed.contextoLocal.fontes) ||
    !Array.isArray(parsed.contextoLocal.preferencias) ||
    !Array.isArray(parsed.anexos) ||
    Object.keys(parsed).length !== 2
  )
    return undefined;
  return { message: 1, chars: Array.from(evidence.content).length };
}

/** Use a complete leading evidence block rather than a whole mutable dictionary.
 * This is an experimental metadata-only strategy: the entire current request is
 * still transmitted. Nothing from a previous clinical snapshot is injected. */
export function incrementalEvidencePrefixHint(body: JsonObject): StrataPrefix | undefined {
  const ordinary = documentPrefixHint(body) ?? assistantPrefixHint(body);
  if (!ordinary || !Array.isArray(body.messages)) return undefined;
  const text: unknown = body.messages[ordinary.message]?.content;
  if (typeof text !== "string") return undefined;
  const envelope = parsedObject(text);
  if (!envelope) return undefined;
  if (object(envelope.textos)) {
    // Choose the smallest complete leading block worth pinning. Omitting the
    // closing dictionary delimiter allows an appended attachment to share it.
    const leading: Record<string, unknown> = {};
    for (const [id, value] of Object.entries(envelope.textos)) {
      leading[id] = value;
      const prefix = JSON.stringify({ textos: leading }).slice(0, -2);
      if (
        prefix.length >= 4096 &&
        text.startsWith(prefix) &&
        [",", "}"].includes(text.charAt(prefix.length))
      )
        return { message: ordinary.message, chars: Array.from(prefix).length };
    }
  } else if (object(envelope.contextoLocal)) {
    // Preserve chart context across attachment corrections without changing
    // the ordering, roles, or content of the original conversation.
    const prefix = JSON.stringify({ contextoLocal: envelope.contextoLocal }).slice(0, -1);
    if (prefix.length >= 4096 && text.startsWith(prefix + ',"anexos":'))
      return { message: ordinary.message, chars: Array.from(prefix).length };
  }
  return ordinary;
}

export interface LocalPrefixCapabilityEntry {
  supported?: boolean | undefined;
  expiresAt: number;
  pending?: Promise<boolean> | undefined;
}

export type LocalPrefixCapabilityCache = Map<string, LocalPrefixCapabilityEntry>;

export function makeLocalPrefixCapabilityCache(): LocalPrefixCapabilityCache {
  return new Map();
}

/** Add backend-specific, in-memory KV checkpoint metadata to supported loopback
 * Strata requests. Never send the hint to arbitrary remote or local providers. */
export function createLocalPrefixFetch(
  config: LocalProvider,
  timeoutMs: number,
  fetcher: LocalFetch = fetch,
  affinity?: { readonly admission: PrefixAdmission; readonly scope: string },
  incrementalEvidence = false,
  pinEnabled = true,
  capabilityCache?: LocalPrefixCapabilityCache,
) {
  const base = URL.parse(config.baseUrl);
  const eligible =
    base &&
    ["http:", "https:"].includes(base.protocol) &&
    ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) &&
    /^\/v1\/?$/u.test(base.pathname) &&
    !base.username &&
    !base.password &&
    !base.search &&
    !base.hash;
  const cacheKey = eligible ? `${base.origin}\0${config.model}` : "";
  const localEntry: LocalPrefixCapabilityEntry = { expiresAt: 0 };
  const entry = (): LocalPrefixCapabilityEntry => {
    if (!capabilityCache || !cacheKey) return localEntry;
    let found = capabilityCache.get(cacheKey);
    if (!found) {
      found = { expiresAt: 0 };
      capabilityCache.set(cacheKey, found);
    }
    return found;
  };
  const check = async (state: LocalPrefixCapabilityEntry) => {
    try {
      const response = await fetcher(new URL("/health", base!), {
        ...(config.apiKey && { headers: { Authorization: "Bearer " + config.apiKey } }),
        signal: AbortSignal.timeout(1500),
        proxy: false,
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        state.supported = false;
        state.expiresAt = Date.now() + 5_000;
        return false;
      }
      const health: unknown = await response.json();
      state.supported =
        object(health) &&
        health.service === "strata" &&
        (health.family === "inkling2" || health.family === "qwen4") &&
        health.model === config.model;
      state.expiresAt = Date.now() + (state.supported ? 30_000 : 5_000);
      return state.supported;
    } catch {
      // Capability probes are opportunistic: inference still works without a pin.
      state.supported = false;
      state.expiresAt = Date.now() + 5_000;
      return false;
    }
  };
  const probe = async (signal?: AbortSignal | null) => {
    signal?.throwIfAborted();
    if (!eligible) return false;
    const state = entry();
    if (state.supported !== undefined && Date.now() < state.expiresAt) return state.supported;
    // Share only the non-clinical capability check within this transport or shared cache.
    // Cancellation of one caller must not cancel another's capability probe.
    state.pending ??= check(state).finally(() => {
      state.pending = undefined;
    });
    if (!signal) return state.pending;
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (signal.aborted) onAbort();
      return await Promise.race([state.pending, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  };
  return Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const dest = URL.parse(input instanceof Request ? input.url : String(input));
      const request = {
        ...init,
        proxy: false as const,
        redirect: "error" as const,
        timeout: timeoutMs,
      };
      if (
        eligible &&
        dest?.origin === base.origin &&
        dest.pathname === "/v1/chat/completions" &&
        typeof init?.body === "string"
      ) {
        const body = parsedObject(init.body);
        // A cancelled request must not update checkpoint-selection history.
        init.signal?.throwIfAborted();
        const hint =
          pinEnabled &&
          body &&
          ((incrementalEvidence ? incrementalEvidencePrefixHint(body) : undefined) ??
            documentPrefixHint(body) ??
            semanticPrefixHint(body) ??
            scorePrefixHint(body) ??
            rxPrefixHint(body) ??
            assistantPrefixHint(body));
        if (body && (hint || affinity) && (await probe(init.signal))) {
          const forwarded = hint
            ? { ...request, body: JSON.stringify({ ...body, strata_prefix: hint }) }
            : request;
          if (affinity) {
            // Group only exact render-relevant prefixes. Unknown request shapes
            // use their own scope's neutral queue lane; never reuse a response.
            const messages = body.messages;
            const prefix =
              hint && Array.isArray(messages)
                ? JSON.stringify({
                    // Treat all render-affecting metadata conservatively.
                    // Output/stream settings do not change the exact prefix.
                    metadata: Object.fromEntries(
                      Object.entries(body).filter(
                        ([key]) =>
                          ![
                            "messages",
                            "max_tokens",
                            "max_completion_tokens",
                            "stream",
                            "stream_options",
                          ].includes(key),
                      ),
                    ),
                    messages: [
                      ...messages.slice(0, hint.message),
                      {
                        role: "user",
                        content: Array.from(String(messages[hint.message]?.content))
                          .slice(0, hint.chars)
                          .join(""),
                      },
                    ],
                  })
                : crypto.randomUUID();
            const group = affinity.admission.key(affinity.scope, prefix);
            return admittedResponse(affinity.admission, group, init.signal ?? undefined, () =>
              fetcher(input, forwarded),
            );
          }
          return fetcher(input, forwarded);
        }
      }
      return fetcher(input, request);
    },
    { preconnect() {} },
  );
}
