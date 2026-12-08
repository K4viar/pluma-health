import { expect, test } from "bun:test";
import type { CloudZdrProvider, LocalProvider } from "@medsuite/contracts/ai/provider-config";
import type { ZdrAllowlistEntry } from "../src/deidentification";
import { openRouterZdrTransform } from "../src/cache-routing";
import {
  createLocalPrefixFetch,
  assistantPrefixHint,
  documentPrefixHint,
  incrementalEvidencePrefixHint,
  makeAdaptiveEvidencePolicy,
  scorePrefixHint,
} from "../src/local-prefix-cache";

const provider: CloudZdrProvider = {
  kind: "cloud_zdr",
  providerId: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  model: "model/example",
  apiKeyRef: "TEST",
  requireDeidentification: true,
  zdrAllowlistId: "approved",
};
const approved: ZdrAllowlistEntry = {
  id: "approved",
  providerId: provider.providerId,
  baseUrl: provider.baseUrl,
  models: [provider.model],
  openRouter: { strictZdrVerified: true, providers: ["approved-endpoint"] },
};
const local: LocalProvider = {
  kind: "local",
  baseUrl: "http://127.0.0.1:11234/v1",
  model: "inkling",
};
const originalPrompt = "  Médica: preserve exatamente este texto.\n\n🤍  ";
const body = {
  messages: [
    { role: "system", content: "Clinical policy unchanged" },
    {
      role: "user",
      content: JSON.stringify({
        textos: { T1: 'Laudo médico 🩺 ,"contextoLocal": literal. '.repeat(250) },
        contextoLocal: { fontes: [] },
        historico: [],
        anexos: [{ nome: "laudo", texto: "T1" }],
        solicitacao: originalPrompt,
        etapa: "rascunho",
      }),
    },
  ],
  model: "inkling",
  max_tokens: 3200,
};

test("OpenRouter affinity is metadata only and strict routing is mandatory", () => {
  const id = "a".repeat(64);
  const transform = openRouterZdrTransform(provider, [approved], id)!;
  const result = transform(body);
  expect(result).toEqual({
    ...body,
    session_id: id,
    provider: {
      only: ["approved-endpoint"],
      allow_fallbacks: false,
      zdr: true,
      data_collection: "deny",
    },
  });
  const { openRouter: _approval, ...unapproved } = approved;
  expect(() => openRouterZdrTransform(provider, [unapproved], id)).toThrow("ZDR estrito");
  expect(() => openRouterZdrTransform(provider, [approved], "patient-id")).toThrow("ZDR estrito");
  expect(
    openRouterZdrTransform({ ...provider, baseUrl: "https://other.test/v1" }, [approved], id),
  ).toBeUndefined();
  expect(() =>
    openRouterZdrTransform({ ...provider, baseUrl: "https://openrouter.ai/other" }, [approved], id),
  ).toThrow("ZDR estrito");
});

test("Strata prefix boundary counts Unicode code points and ignores delimiters inside evidence", () => {
  const hint = documentPrefixHint(body)!;
  const text = body.messages[1]!.content;
  const prefix = Array.from(text).slice(0, hint.chars).join("");
  expect(text.slice(prefix.length).startsWith(',"contextoLocal":')).toBe(true);
  expect(hint.message).toBe(1);
  expect(
    documentPrefixHint({
      ...body,
      messages: [body.messages[0]!, { role: "user", content: originalPrompt }],
    }),
  ).toBeUndefined();
});

test("local transport pins exact supported request only, without changing prompt or sampling", async () => {
  const calls: { url: string; body: unknown }[] = [];
  const transport = createLocalPrefixFetch(local, 10_000, async (input, init) => {
    calls.push({
      url: input instanceof Request ? input.url : String(input),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    return Response.json(
      (input instanceof Request ? input.url : String(input)).endsWith("/health")
        ? { service: "strata", family: "inkling2", model: "inkling" }
        : { ok: true },
    );
  });
  const url = local.baseUrl + "/chat/completions";
  await transport(url, { method: "POST", body: JSON.stringify(body) });
  await transport(url, { method: "POST", body: JSON.stringify(body) });
  expect(calls).toHaveLength(3);
  expect(calls[0]?.url).toBe("http://127.0.0.1:11234/health");
  for (const call of calls.slice(1))
    expect(call.body).toEqual({ ...body, strata_prefix: documentPrefixHint(body) });
});

test("unsupported or non-loopback endpoint receives no cache metadata", async () => {
  for (const config of [local, { ...local, baseUrl: "https://external.test/v1" }]) {
    const calls: { url: string; body: unknown }[] = [];
    const transport = createLocalPrefixFetch(config, 10_000, async (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : String(input),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({ service: "other" });
    });
    // eslint-disable-next-line no-await-in-loop -- Independent fake endpoints exercise capability isolation.
    await transport(config.baseUrl + "/chat/completions", {
      method: "POST",
      body: JSON.stringify(body),
    });
    expect(calls.at(-1)?.body).toEqual(body);
    expect(calls).toHaveLength(config === local ? 2 : 1);
  }
});

test("continuation pins the exact same evidence boundary as its original draft", () => {
  const continuation = {
    ...body,
    messages: [
      ...body.messages,
      { role: "assistant", content: '{"text":"Rascunho","sourceNumbers":[1]}' },
      { role: "user", content: '{"etapa":"revisao"}' },
    ],
  };
  expect(documentPrefixHint(continuation)).toEqual(documentPrefixHint(body));
  expect(
    documentPrefixHint({
      ...continuation,
      messages: [
        ...continuation.messages.slice(0, -1),
        { role: "user", content: "different request" },
      ],
    }),
  ).toBeUndefined();
});

test("calculator cache hint covers only the original evidence snapshot", () => {
  const notes = "Fonte 1: FR 22, paciente sem febre. 🩺\n".repeat(250);
  const request = {
    messages: [
      { role: "system", content: "Extraia dados explícitos do paciente: índice da fonte." },
      {
        role: "user",
        content:
          notes + '\ncalculatorId: "curb-65"\nCalculadora: CURB-65\nEsquema: {"type":"object"}',
      },
    ],
  };
  const hint = scorePrefixHint(request);
  expect(hint).toEqual({ message: 1, chars: Array.from(notes).length });
  expect(scorePrefixHint({ ...request, tools: [{}] })).toBeUndefined();
  expect(
    scorePrefixHint({
      ...request,
      messages: [request.messages[0]!, { role: "user", content: notes }],
    }),
  ).toBeUndefined();
});

test("parallel local capability probes coalesce and one cancelled caller does not cancel another", async () => {
  const health = Promise.withResolvers<Response>();
  let checks = 0,
    requests = 0;
  const transport = createLocalPrefixFetch(local, 10_000, async (input) => {
    if ((input instanceof Request ? input.url : String(input)).endsWith("/health")) {
      checks++;
      return health.promise;
    }
    requests++;
    return Response.json({ ok: true });
  });
  const abort = new AbortController();
  const url = local.baseUrl + "/chat/completions";
  const first = transport(url, {
    method: "POST",
    body: JSON.stringify(body),
    signal: abort.signal,
  });
  const checked = first.catch((error) => error);
  const second = transport(url, { method: "POST", body: JSON.stringify(body) });
  abort.abort(new Error("cancelled"));
  expect(await checked).toEqual(new Error("cancelled"));
  expect(checks).toBe(1);
  health.resolve(Response.json({ service: "strata", family: "inkling2", model: "inkling" }));
  expect((await second).ok).toBe(true);
  expect(requests).toBe(1);
});

test("incremental attachment pin stops before the mutable dictionary tail", () => {
  const first = 'Laudo 🩺 " literal. '.repeat(300);
  // eslint-disable-next-line unicorn/consistent-function-scoping -- Local fixture builder for this test.
  const make = (texts: Record<string, string>) => ({
    ...body,
    messages: [
      body.messages[0]!,
      {
        role: "user",
        content: JSON.stringify({
          textos: texts,
          contextoLocal: { fontes: [] },
          historico: [],
          anexos: [],
          solicitacao: originalPrompt,
          etapa: "rascunho",
        }),
      },
    ],
  });
  const initial = make({ T1: first });
  const appended = make({ T1: first, T2: "Novo laudo." });
  const corrected = make({ T1: first, T2: "Laudo corrigido." });
  const hint = incrementalEvidencePrefixHint(initial);
  expect(hint).toBeDefined();
  expect(incrementalEvidencePrefixHint(appended)).toEqual(hint);
  expect(incrementalEvidencePrefixHint(corrected)).toEqual(hint);
  const extract = (r: typeof initial) =>
    Array.from(r.messages[1]!.content).slice(0, hint!.chars).join("");
  expect(extract(initial)).toBe(extract(appended));
  expect(extract(corrected)).toBe(extract(appended));
  expect(extract(make({ T1: first.replace("Laudo", "Corrigido") }))).not.toBe(extract(initial));
});

test("incremental assistant checkpoint excludes edited attachments but never rewrites any request bytes", async () => {
  const system = {
    role: "system",
    content: "A primeira mensagem contém apenas o contexto clínico e os anexos atuais;",
  };
  const context = { fontes: [{ numero: 1, trecho: "Registro 🩺 ".repeat(500) }], preferencias: [] };
  const request = (excerpt: string) => ({
    model: "inkling",
    messages: [
      system,
      {
        role: "user",
        content: JSON.stringify({
          contextoLocal: context,
          anexos: [{ nome: "laudo", trecho: excerpt }],
        }),
      },
      { role: "user", content: originalPrompt },
    ],
  });
  const previous = request("Hb 12,3"),
    current = request("Hb 13,4");
  expect(incrementalEvidencePrefixHint(previous)).toEqual(incrementalEvidencePrefixHint(current));
  let transmitted: unknown;
  const transport = createLocalPrefixFetch(
    local,
    10_000,
    async (input, init) => {
      if ((input instanceof Request ? input.url : String(input)).endsWith("/health"))
        return Response.json({ service: "strata", family: "inkling2", model: "inkling" });
      transmitted = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
      return Response.json({ ok: true });
    },
    undefined,
    true,
  );
  await transport(local.baseUrl + "/chat/completions", {
    method: "POST",
    body: JSON.stringify(current),
  });
  expect(transmitted).toEqual({
    ...current,
    strata_prefix: incrementalEvidencePrefixHint(current),
  });
});

test("adaptive evidence policy keeps the full stable snapshot, then uses the unchanged leading block after a correction", () => {
  const policy = makeAdaptiveEvidencePolicy();
  const system = {
    role: "system",
    content: "A primeira mensagem contém apenas o contexto clínico e os anexos atuais;",
  };
  const context = { fontes: [{ numero: 1, trecho: "Registro 🩺 ".repeat(500) }], preferencias: [] };
  const build = (value: string) => ({
    model: "inkling",
    messages: [
      system,
      {
        role: "user",
        content: JSON.stringify({
          contextoLocal: context,
          anexos: [{ nome: "exame", trecho: value.repeat(1000) }],
        }),
      },
      { role: "user", content: originalPrompt },
    ],
  });
  const previous = build("12,3 "),
    corrected = build("13,4 ");
  expect(policy(previous, 1)).toEqual(assistantPrefixHint(previous));
  expect(policy(previous, 2)).toEqual(assistantPrefixHint(previous));
  expect(policy(corrected, 3)).toEqual(incrementalEvidencePrefixHint(corrected));
  expect(policy(corrected, 4)).toEqual(incrementalEvidencePrefixHint(corrected));
  expect(policy(corrected, 5)).toEqual(incrementalEvidencePrefixHint(corrected));
  expect(policy(corrected, 6)).toEqual(assistantPrefixHint(corrected));
  // An expired observation is not evidence of a previously retained prefix.
  expect(policy(previous, 600007)).toEqual(assistantPrefixHint(previous));
  const other = {
    ...corrected,
    messages: [
      { ...system, content: system.content + " Outra política." },
      ...corrected.messages.slice(1),
    ],
  };
  expect(policy(other, 600008)).toEqual(assistantPrefixHint(other));
});
