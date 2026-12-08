import { createHmac, randomBytes } from "node:crypto";
import { admittedResponse, type PrefixAdmission } from "./prefix-admission";
import type { LocalProvider } from "@medsuite/contracts/ai/provider-config";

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
    !object(context.textos) ||
    !object(context.contextoLocal) ||
    !Array.isArray(context.historico) ||
    !Array.isArray(context.anexos) ||
    typeof context.solicitacao !== "string" ||
    (context.etapa !== "rascunho" && context.etapa !== "revisao") ||
    !Object.values(context.textos).every((text) => typeof text === "string")
  )
    return undefined;
  // Verify the exact bytes of the leading JSON member instead of looking for a
  // delimiter that could itself occur inside an attachment or physician prompt.
  const prefix = JSON.stringify({ textos: context.textos }).slice(0, -1);
  if (prefix.length < 4096 || !user.content.startsWith(prefix + ',"contextoLocal":'))
    return undefined;
  // The Strata API uses Unicode code points (Python str), not UTF-16 code units.
  return { message: 1, chars: Array.from(prefix).length };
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
  if (start < 4096) return undefined;
  const suffix = text.slice(start);
  const match = /^\ncalculatorId: ("[^"\n]+")\nCalculadora: [^\n]+\nEsquema: ([\s\S]+)$/u.exec(
    suffix,
  );
  if (!match?.[2] || !parsedObject(match[2])) return undefined;
  return { message: 1, chars: Array.from(text.slice(0, start)).length };
}

/** The opt-in assistant layout places an exact evidence snapshot first. */
export function assistantPrefixHint(body: JsonObject): StrataPrefix | undefined {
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

export type EvidencePrefixPolicy = boolean | "adaptive";

/** A request-local policy tracker, not a KV cache. Only opaque keyed digests,
 * bounded counters and timestamps survive between calls in this transport.
 * A changed tail favors the shorter boundary; do not churn pin lengths after
 * every observation. A matching digest is not a confirmed backend cache hit. */
export function makeAdaptiveEvidencePolicy() {
  const secret = randomBytes(32);
  const entries = new Map<
    string,
    { full: string; stable: number; incremental: boolean; seen: number }
  >();
  const hash = (value: unknown) =>
    createHmac("sha256", secret).update(JSON.stringify(value)).digest("hex");
  return (body: JsonObject, now = Date.now()): StrataPrefix | undefined => {
    const full = documentPrefixHint(body) ?? assistantPrefixHint(body);
    const short = incrementalEvidencePrefixHint(body);
    if (!full || !short || !Array.isArray(body.messages)) return full;
    if (short.chars >= full.chars) return full;
    const message = body.messages[full.message];
    if (!object(message) || typeof message.content !== "string") return full;
    const chars = Array.from(message.content);
    const metadata = Object.fromEntries(
      Object.entries(body).filter(
        ([key]) =>
          !["messages", "max_tokens", "max_completion_tokens", "stream", "stream_options"].includes(
            key,
          ),
      ),
    );
    const lane = hash([
      metadata,
      body.messages.slice(0, full.message),
      chars.slice(0, short.chars).join(""),
    ]);
    const snapshot = hash(chars.slice(0, full.chars).join(""));
    const previous = entries.get(lane);
    const live = previous && now - previous.seen <= 600_000 ? previous : undefined;
    const stable = live?.full === snapshot ? live.stable + 1 : 1;
    // The first observation is not evidence of a stable snapshot. If the
    // shorter pin loses little, prefer it even when the record stays static.
    const smallTail = short.chars >= full.chars * 0.95;
    const incremental =
      smallTail || (live ? live.full !== snapshot || (live.incremental && stable < 4) : false);
    entries.delete(lane);
    entries.set(lane, { full: snapshot, stable: Math.min(stable, 4), incremental, seen: now });
    while (entries.size > 32) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
    return incremental ? short : full;
  };
}

/** Add backend-specific, in-memory KV checkpoint metadata to supported loopback
 * Strata requests. Never send the hint to arbitrary remote or local providers. */
export function createLocalPrefixFetch(
  config: LocalProvider,
  timeoutMs: number,
  fetcher: LocalFetch = fetch,
  affinity?: { readonly admission: PrefixAdmission; readonly scope: string },
  incrementalEvidence: EvidencePrefixPolicy = false,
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
  const adaptive = incrementalEvidence === "adaptive" ? makeAdaptiveEvidencePolicy() : undefined;
  let supported: boolean | undefined;
  let probeExpires = 0;
  let pendingProbe: Promise<boolean> | undefined;
  const check = async () => {
    try {
      const response = await fetcher(new URL("/health", base!), {
        ...(config.apiKey && { headers: { Authorization: "Bearer " + config.apiKey } }),
        signal: AbortSignal.timeout(1500),
        proxy: false,
        redirect: "error",
      });
      if (!response.ok) {
        await response.body?.cancel();
        return false;
      }
      const health: unknown = await response.json();
      supported =
        object(health) &&
        health.service === "strata" &&
        health.family === "inkling2" &&
        health.model === config.model;
      probeExpires = Date.now() + (supported ? 30_000 : 5_000);
      return supported;
    } catch {
      // Capability probes are opportunistic: inference still works without a pin.
      return false;
    }
  };
  const probe = async (signal?: AbortSignal | null) => {
    signal?.throwIfAborted();
    if (!eligible) return false;
    if (supported !== undefined && Date.now() < probeExpires) return supported;
    // Share only the non-clinical capability check within this transport.
    // Cancellation of one caller must not cancel another's capability probe.
    pendingProbe ??= check().finally(() => {
      pendingProbe = undefined;
    });
    if (!signal) return pendingProbe;
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (signal.aborted) onAbort();
      return await Promise.race([pendingProbe, aborted.promise]);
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
          body &&
          ((adaptive
            ? adaptive(body)
            : incrementalEvidence === true
              ? incrementalEvidencePrefixHint(body)
              : undefined) ??
            documentPrefixHint(body) ??
            scorePrefixHint(body) ??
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
