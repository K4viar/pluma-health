import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Schema } from "effect";
import {
  assistantSnapshotSchema,
  assistantThreadSchema,
  assistantTurnReceiptSchema,
} from "@pluma/contracts/ai/assistant";
import { createNativeHttpFixture } from "./native-http-helpers";

test("turn receipts require an exact revision; stale and legacy senders reconcile without repeating a generation", async () => {
  let calls = 0;
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };
  const finishReason = { unified: "stop", raw: "stop" } as const;
  const model = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text: "Resposta " + ++calls }],
      usage,
      finishReason,
      warnings: [],
    }),
    doStream: async () => {
      const text = "Ação 🫀 " + ++calls;
      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: "stream-start", warnings: [] });
            c.enqueue({ type: "text-start", id: "a" });
            c.enqueue({ type: "text-delta", id: "a", delta: text });
            c.enqueue({ type: "text-end", id: "a" });
            c.enqueue({ type: "finish", finishReason, usage });
            c.close();
          },
        }),
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe: model } } });
  const snapshot = Schema.decodeUnknownSync(assistantSnapshotSchema, { onExcessProperty: "error" });
  const receipt = Schema.decodeUnknownSync(assistantTurnReceiptSchema, {
    onExcessProperty: "error",
  });
  try {
    const created = snapshot(
      await (
        await api.send("/api/assistant/threads?revision=1", "POST", { title: "Teste sintético" })
      ).json(),
    );
    expect(created.revision).toBeTruthy();
    const path = "/api/assistant/threads/" + created.id;
    expect(snapshot(await (await api.send(path + "?revision=1")).json()).revision).toBe(
      created.revision,
    );
    const content = "ANEXO-SINTÉTICO-ANTERIOR:".padEnd(40000, "x");
    const first = await api.send(
      path + "/messages?result=turn-v1&baseRevision=" + created.revision,
      "POST",
      {
        content: "Primeira pergunta",
        attachments: [
          {
            id: crypto.randomUUID(),
            name: "fixture.txt",
            mimeType: "text/plain",
            excerpt: content,
          },
        ],
      },
    );
    expect(first.status).toBe(201);
    const turn = receipt(await first.json());
    expect(turn.messages).toHaveLength(2);
    expect(turn.baseRevision).toBe(created.revision!);
    const base = snapshot(await (await api.send(path + "?revision=1")).json());
    expect(base.revision).toBe(turn.thread.revision);
    const stream = await fetch(
      api.origin + path + "/messages?result=turn-v1&baseRevision=" + base.revision,
      {
        method: "POST",
        headers: {
          Cookie: api.cookie,
          Origin: api.origin,
          Accept: "text/event-stream",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: "Segunda pergunta" }),
      },
    );
    expect(stream.status).toBe(200);
    expect(stream.headers.get("cache-control")).toBe("no-store");
    const raw = await stream.text();
    expect(raw).not.toContain(content);
    expect(raw.length).toBeLessThan(2000);
    expect(raw).toContain("Ação 🫀 2");
    const done = /event: done\r?\ndata: ([^\r\n]+)/u.exec(raw);
    const compact = receipt(JSON.parse(done![1]!));
    expect(compact.baseRevision).toBe(base.revision!);
    const merged = { ...compact.thread, messages: [...base.messages, ...compact.messages] };
    expect(merged.messages).toHaveLength(4);
    expect(snapshot(await (await api.send(path + "?revision=1")).json())).toEqual(merged);
    // A second device supplied an obsolete base: respond once with a Full result, never another POST.
    const stale = await api.send(
      path + "/messages?result=turn-v1&baseRevision=" + base.revision,
      "POST",
      { content: "Terceira pergunta" },
    );
    expect(stale.status).toBe(201);
    const full = snapshot(await stale.json());
    expect(full.messages).toHaveLength(6);
    expect(full.messages.slice(0, 4)).toEqual(merged.messages);
    expect(full.revision).toBeTruthy();
    const legacy = await api.send(path + "/messages", "POST", { content: "Quarta pergunta" });
    expect(
      Schema.decodeUnknownSync(assistantThreadSchema, { onExcessProperty: "error" })(
        await legacy.json(),
      ).messages,
    ).toHaveLength(8);
    expect(calls).toBe(4);
    expect(
      (
        await api.send(
          path + "/messages?result=turn-v1&baseRevision=" + full.revision,
          "POST",
          { content: "Sem acesso" },
          "",
        )
      ).ok,
    ).toBe(false);
    expect(calls).toBe(4);
  } finally {
    await api.close();
  }
}, 30000);
