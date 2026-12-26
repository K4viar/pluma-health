import { expect, spyOn, test } from "bun:test";
import { Effect, Schema } from "effect";
import { generateText } from "ai";
import { makeModelRegistry } from "@pluma/ai-pipeline";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import type { CloudZdrProvider } from "@pluma/contracts/ai/provider-config";
import { createNativeHttpFixture } from "./native-http-helpers";

const marker = "Nome Fictício de Bancada";
const model = "somente-teste";
const reportLine = "Rodapé deliberadamente sintético.";
const labValue = "937,147";
const labUpload = Buffer.from("%PDF-SYNTHETIC-MEDIA-ONLY").toString("base64");
const cloud: CloudZdrProvider = {
  kind: "cloud_zdr",
  providerId: "fixture",
  baseUrl: "https://receiver.invalid/v1",
  model,
  zdrAllowlistId: "fixture",
  apiKeyRef: "FIXTURE",
  requireDeidentification: true,
};
const allowlist = [
  {
    id: "fixture",
    providerId: "fixture",
    baseUrl: cloud.baseUrl,
    models: [model],
    directTextCredentialRef: "FIXTURE",
  },
];
const decodeVisit = Schema.decodeUnknownSync(consultationOutputSchema);
const decodeThread = Schema.decodeUnknownSync(assistantThreadSchema);
const gate = () => ({
  entered: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
});

test("authenticated request: the SDK delivers only to the selected receiver with a live grant", async () => {
  let hold: ReturnType<typeof gate> | undefined;
  let delayedStream: ReturnType<typeof gate> | undefined;
  let localUnavailable = false;
  let detectorUnavailable = false;
  let detectorCalls = 0;
  let credential: string | undefined = "only-a-test";
  const api = await createNativeHttpFixture({
    models: {
      allowlist,
      resolveApiKey: () => credential,
      openMedPiiDetector: async (texts) => {
        detectorCalls++;
        if (detectorUnavailable) throw new Error("Synthetic detector unavailable");
        if (hold) {
          hold.entered.resolve();
          await hold.release.promise;
        }
        return texts.some((text) => text.includes(marker))
          ? [{ text: marker, category: "name" }]
          : [];
      },
    },
  });
  const seen: {
    receiver: "local" | "remote";
    containsMarker: boolean;
    pseudonym: boolean;
    stream: boolean;
  }[] = [];
  let unexpected = 0;
  const served = (body: string, receiver: "local" | "remote") => {
    const wire = Schema.decodeUnknownSync(
      Schema.Struct({
        model: Schema.String,
        messages: Schema.Array(Schema.Unknown),
        stream: Schema.optional(Schema.Boolean),
      }),
    )(JSON.parse(body));
    expect(wire.model).toBe(model);
    const messages = JSON.stringify(wire.messages);
    seen.push({
      receiver,
      containsMarker: messages.includes(marker),
      pseudonym: messages.includes("[PII_NAME_"),
      stream: wire.stream === true,
    });
    // Neither text policy is permission to send the entire lab report or its media.
    expect(body.includes(labUpload) || body.includes(reportLine) || body.includes(labValue)).toBe(
      false,
    );
    const content = messages.includes("Classifique rótulos laboratoriais")
      ? JSON.stringify({ choices: [{ index: 0, analyte: "creatinine" }] })
      : "Resposta fictícia.";
    if (wire.stream) {
      const chunk = (delta: { content?: string }, finish_reason: string | null) =>
        "data: " +
        JSON.stringify({
          id: "sim",
          model,
          created: 1,
          object: "chat.completion.chunk",
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        "\n\n";
      if (delayedStream) {
        const stage = delayedStream;
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream<Uint8Array>({
            async start(controller) {
              stage.entered.resolve();
              await stage.release.promise;
              controller.enqueue(
                encoder.encode(
                  chunk({ content: "RESPOSTA_TARDIA_DE_TESTE" }, null) +
                    chunk({}, "stop") +
                    "data: [DONE]\n\n",
                ),
              );
              controller.close();
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      return new Response(chunk({ content }, null) + chunk({}, "stop") + "data: [DONE]\n\n", {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    return Response.json({
      id: "sim",
      created: 1,
      model,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    });
  };
  // Only the fixture API and this exact ephemeral loopback socket may use real transport.
  const local = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const reply = served(await request.text(), "local");
      return localUnavailable ? new Response(null, { status: 503 }) : reply;
    },
  });
  const original = globalThis.fetch;
  using transport = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.origin === api.origin || url.href === local.url.origin + "/v1/chat/completions")
          return original(input, init);
        if (
          url.href === cloud.baseUrl + "/chat/completions" &&
          init?.method === "POST" &&
          init?.redirect === "error" &&
          typeof init.body === "string"
        )
          return served(init.body, "remote");
        unexpected++;
        throw new Error("Unexpected network destination");
      },
      { preconnect() {} },
    ),
  );
  try {
    // A configured cloud Scribe is not consent to send score-extraction prompts.
    const directRoute = { ...cloud, requireDeidentification: false };
    const sendScore = async (explicit: boolean) => {
      const registry = makeModelRegistry(
        { scribe: directRoute, ...(explicit && { score_extractor: directRoute }) },
        { allowlist, resolveApiKey: () => "only-a-test" },
      );
      const score = await Effect.runPromise(registry.get("score_extractor"));
      await generateText({ model: score, prompt: marker, maxRetries: 0 });
    };
    expect(
      await sendScore(false).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(seen).toHaveLength(0);
    await sendScore(true);
    expect(seen).toEqual([
      { receiver: "remote", containsMarker: true, pseudonym: false, stream: false },
    ]);
    seen.length = 0;

    const patient = await api.patient();
    const settings = (scribe: object) =>
      api.send("/api/settings/ai", "PUT", { scribe, deidentifier: { kind: "openmed_pii" } });
    const pseudo = () => settings(cloud);
    const direct = () => settings({ ...cloud, requireDeidentification: false });
    const localRoute = { kind: "local", model, baseUrl: local.url.origin + "/v1" };
    const text = "Coleta: 15/02/2024\nEstudo " + marker + ": " + labValue + " mg/dL\n" + reportLine;
    const refine = (refineLabels: boolean) =>
      api.send(`/api/patients/${patient.id}/labs/extract-from-file`, "POST", {
        mediaType: "application/pdf",
        contentBase64: labUpload,
        refineLabels,
        deviceOcrReport: { pages: [{ page: 1, text, blocks: text.split("\n") }] },
      });
    expect((await direct()).ok).toBe(true);
    expect((await refine(true)).ok).toBe(false);
    expect(seen).toHaveLength(0);
    expect((await settings(localRoute)).ok).toBe(true);
    await refine(false);
    expect(seen).toHaveLength(0);
    expect((await refine(true)).ok).toBe(true);
    expect((await pseudo()).ok).toBe(true);
    expect((await refine(true)).ok).toBe(true);
    expect(seen).toEqual([
      { receiver: "local", containsMarker: true, pseudonym: false, stream: false },
      { receiver: "remote", containsMarker: false, pseudonym: true, stream: false },
    ]);
    seen.length = 0;
    const detBeforeVisit = detectorCalls;
    let visit = decodeVisit(
      await (await api.send("/api/consultations/start", "POST", { patientId: patient.id })).json(),
    ).consultation;
    const update = async (change: object) => {
      const r = await api.send("/api/consultations/" + visit.id, "PATCH", {
        ...change,
        expectedUpdatedAt: visit.updatedAt,
      });
      expect(r.ok).toBe(true);
      visit = decodeVisit(await r.json()).consultation;
    };
    const thread = decodeThread(
      await (
        await api.send("/api/assistant/threads", "POST", {
          title: "Teste de destino",
          consultationId: visit.id,
        })
      ).json(),
    );
    const patientThread = decodeThread(
      await (
        await api.send("/api/assistant/threads", "POST", {
          title: "Conversa no prontuário",
          patientId: patient.id,
        })
      ).json(),
    );
    const sendPatient = () =>
      api.send("/api/assistant/threads/" + patientThread.id + "/messages", "POST", {
        content: marker,
      });
    const path = "/api/assistant/threads/" + thread.id;
    const send = () => api.send(path + "/messages", "POST", { content: marker });
    const stream = () =>
      fetch(api.origin + path + "/messages", {
        method: "POST",
        headers: {
          Origin: api.origin,
          Cookie: api.cookie,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: marker }),
      });
    expect((await pseudo()).ok).toBe(true);
    expect((await send()).status).toBe(409);
    await update({ aiPreference: "declined", assessment: "Evolução inteiramente manual." });
    expect(visit.assessment).toBe("Evolução inteiramente manual.");
    expect((await send()).status).toBe(409);
    expect((await sendPatient()).status).toBe(409);
    expect(detectorCalls).toBe(detBeforeVisit);
    expect(seen).toHaveLength(0);

    await update({ aiPreference: "informed" });
    expect((await send()).ok).toBe(true);
    expect(await (await stream()).text()).toContain("Resposta fictícia.");
    expect(seen).toEqual([
      { receiver: "remote", containsMarker: false, pseudonym: true, stream: false },
      { receiver: "remote", containsMarker: false, pseudonym: true, stream: true },
    ]);

    detectorUnavailable = true;
    expect((await send()).ok).toBe(false);
    expect(seen).toHaveLength(2);
    const calls = detectorCalls;
    expect((await settings(localRoute)).ok).toBe(true);
    expect((await send()).ok).toBe(true);
    expect(seen.at(-1)).toEqual({
      receiver: "local",
      containsMarker: true,
      pseudonym: false,
      stream: false,
    });
    localUnavailable = true;
    expect((await send()).ok).toBe(false);
    expect(seen.slice(3)).toEqual([
      { receiver: "local", containsMarker: true, pseudonym: false, stream: false },
    ]);
    localUnavailable = false;
    expect((await direct()).ok).toBe(true);
    expect((await send()).ok).toBe(true);
    expect(seen.at(-1)).toEqual({
      receiver: "remote",
      containsMarker: true,
      pseudonym: false,
      stream: false,
    });
    expect(detectorCalls).toBe(calls);
    expect(
      (await settings({ ...cloud, apiKeyRef: "NOT_APPROVED", requireDeidentification: false })).ok,
    ).toBe(false);
    expect(seen).toHaveLength(5);
    let authorizedSends = seen.length;
    const stored = async () => decodeThread(await (await api.send(path)).json()).messages.length;
    const initial = await stored();
    detectorUnavailable = false;
    // Stop between local pseudonymization and the actual cloud send. Never assert
    // only the error code: a rejected late commit can still hide a prior disclosure.
    const whilePending = async (revoke: () => Promise<void>, requestFrom = send) => {
      expect((await pseudo()).ok).toBe(true);
      const stage = gate();
      hold = stage;
      const request = requestFrom();
      await stage.entered.promise;
      try {
        await revoke();
      } finally {
        stage.release.resolve();
        hold = undefined;
      }
      expect((await request).ok).toBe(false);
      expect(seen).toHaveLength(authorizedSends);
    };
    await whilePending(async () => {
      await update({ aiPreference: "declined" });
      await update({ aiPreference: "informed" });
    });
    await whilePending(async () => {
      await update({ aiPreference: "declined" });
      await update({ aiPreference: "informed" });
    }, sendPatient);
    await whilePending(async () => {
      expect((await direct()).ok).toBe(true);
    });
    await whilePending(async () => {
      expect((await direct()).ok).toBe(true);
      expect((await pseudo()).ok).toBe(true);
    });
    await whilePending(async () => {
      credential = undefined;
    });
    credential = "only-a-test";
    expect(await stored()).toBe(initial);
    // Bytes already accepted by an authorized receiver cannot be recalled. The
    // resulting late SSE frame must not be published or stored after a route change.
    expect((await pseudo()).ok).toBe(true);
    const stage = gate();
    delayedStream = stage;
    const pendingStream = stream();
    await stage.entered.promise;
    try {
      expect((await direct()).ok).toBe(true);
    } finally {
      stage.release.resolve();
      delayedStream = undefined;
    }
    const frames = await (await pendingStream).text();
    expect(frames).toContain("event: error");
    expect(frames).not.toContain("RESPOSTA_TARDIA_DE_TESTE");
    expect(await stored()).toBe(initial);
    expect(seen).toHaveLength(authorizedSends + 1);
    authorizedSends = seen.length;
    await whilePending(async () => {
      expect((await api.send("/api/auth/sign-out", "POST", {})).ok).toBe(true);
    });
    expect(unexpected).toBe(0);
  } finally {
    hold?.release.resolve();
    delayedStream?.release.resolve();
    await api.close();
    await local.stop(true);
    transport.mockRestore();
  }
}, 30000);
