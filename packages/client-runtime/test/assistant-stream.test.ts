import { expect, test } from "bun:test";
import type { AssistantThread } from "@pluma/contracts/ai/assistant";
import {
  createAssistantStreamDecoder,
  mayApplyAssistantSnapshot,
  assistantMessagesPath,
  readAssistantMessageStream,
  sendAssistantMessageWithXhr,
  type AssistantXmlHttpRequest,
} from "../src/assistant";

const thread: AssistantThread = {
  id: "12fa08c2-955f-42ab-b698-94cb8cf501ef",
  title: "Conversa sintética",
  patientId: null,
  consultationId: null,
  ownerUserId: "synthetic-user",
  messages: [],
  createdAt: "2026-01-01T12:00:00.000Z",
  updatedAt: "2026-01-01T12:00:00.000Z",
};
const input = {
  content: "Pergunta sintética",
  effort: "low",
  quickAction: "general",
  promptId: null,
  attachments: [],
} as const;
const endpoint = "https://synthetic.example.test/api/assistant/threads/" + thread.id + "/messages";
const frame = (event: string, data: unknown) =>
  `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const current = () => undefined;

test("fetch publishes UTF-8 deltas before done across byte and SSE line boundaries", async () => {
  const first = Promise.withResolvers<void>();
  const deltas: string[] = [];
  let ended = false;
  let cancelled = false;
  let source: ReadableStreamDefaultController<Uint8Array> | undefined;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        source = controller;
      },
      cancel() {
        cancelled = true;
      },
    }),
    { headers: { "Content-Type": "text/event-stream; charset=utf-8" } },
  );
  const result = readAssistantMessageStream(response, {
    threadId: thread.id,
    assertCurrent: current,
    onDelta(delta) {
      deltas.push(delta);
      first.resolve();
    },
  }).then((value) => {
    ended = true;
    return value;
  });
  const encoder = new TextEncoder();
  const text =
    '\uFEFF: keepalive\r\nevent: delta\r\ndata: {\r\ndata: "delta": "ação 🫀"\r\ndata: }\r\n\r\n';
  for (const byte of encoder.encode(text)) source?.enqueue(Uint8Array.of(byte));
  await first.promise;
  expect(deltas).toEqual(["ação 🫀"]);
  expect(ended).toBe(false);
  source?.enqueue(encoder.encode(frame("done", thread)));
  expect(await result).toEqual(thread);
  expect(cancelled).toBe(true);
});

test("fetch cancellation releases a response that has delivered headers but no done event", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const response = new Response(
    new ReadableStream<Uint8Array>({
      cancel: () => {
        cancelled = true;
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const result = readAssistantMessageStream(response, {
    threadId: thread.id,
    assertCurrent: current,
    signal: controller.signal,
    onDelta: () => {
      throw new Error("No delta expected");
    },
  });
  controller.abort();
  await expect(result).rejects.toThrow("Geração interrompida");
  expect(cancelled).toBe(true);
});

test("assistant frames require a valid final thread and preserve ordered CR, LF and CRLF events", () => {
  const deltas: string[] = [];
  const decoder = createAssistantStreamDecoder({
    threadId: thread.id,
    assertCurrent: current,
    onDelta: (delta) => deltas.push(delta),
  });
  decoder.push('event: delta\rdata: {"delta":"primeiro"}\r');
  decoder.push('\revent: delta\ndata: {"delta":" segundo"}\n\n');
  decoder.push(": heartbeat\r\n\r\nevent: ignored\ndata: {}\n\n");
  expect(deltas).toEqual(["primeiro", " segundo"]);
  expect(() => decoder.finish()).toThrow("A resposta foi interrompida");
  expect(decoder.push(frame("done", thread))).toEqual(thread);
  expect(decoder.finish()).toEqual(thread);
});

test.each([
  ["event: delta\ndata: not-json\n\n", "Resposta inválida"],
  [frame("delta", { delta: 42 }), "Resposta inválida"],
  [frame("done", {}), "Resposta inválida"],
  [frame("done", { ...thread, id: "7cd12ea6-5df3-4694-af1b-14591e52f06f" }), "Resposta inválida"],
  [frame("error", { error: "Rota indisponível." }), "Rota indisponível"],
])("assistant rejects invalid or failed stream %s", (event, message) => {
  const decoder = createAssistantStreamDecoder({
    threadId: thread.id,
    assertCurrent: current,
    onDelta: current,
  });
  expect(() => decoder.push(event)).toThrow(message);
});

class XmlHttpStream implements AssistantXmlHttpRequest {
  status = 0;
  readyState = 0;
  responseText = "";
  responseType = "";
  withCredentials = false;
  aborted = false;
  sent: string | undefined;
  method = "";
  url = "";
  contentType = "text/event-stream";
  headers = new Map<string, string>();
  listeners = new Map<string, Set<() => void>>();

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
    this.readyState = 1;
  }
  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }
  getResponseHeader() {
    return this.contentType;
  }
  send(body: string) {
    this.sent = body;
  }
  abort() {
    this.aborted = true;
    this.responseText = "";
    this.emit("abort");
  }
  addEventListener(event: string, listener: () => void) {
    const listeners = this.listeners.get(event) ?? new Set<() => void>();
    listeners.add(listener);
    this.listeners.set(event, listeners);
  }
  removeEventListener(event: string, listener: () => void) {
    this.listeners.get(event)?.delete(listener);
  }
  emit(event: string) {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }
  receiveHeaders(status = 200) {
    this.status = status;
    this.readyState = 2;
    this.emit("readystatechange");
  }
  receive(text: string) {
    this.responseText += text;
    this.readyState = 3;
    this.emit("readystatechange");
    this.emit("progress");
  }
  end() {
    this.readyState = 4;
    this.emit("readystatechange");
    this.emit("load");
  }
  get listenerCount() {
    return [...this.listeners.values()].reduce((total, entries) => total + entries.size, 0);
  }
}

function nativeStream(
  request: XmlHttpStream,
  options: {
    onDelta?: (delta: string) => void;
    assertCurrent?: () => void;
    onStatus?: (status: number) => void;
    signal?: AbortSignal;
  } = {},
) {
  return sendAssistantMessageWithXhr(
    endpoint,
    { ...input, attachments: [] },
    {
      threadId: thread.id,
      headers: { Origin: "https://synthetic.example.test", "X-Pluma-Android-Cookie-Epoch": "7" },
      onDelta: options.onDelta ?? current,
      assertCurrent: options.assertCurrent ?? current,
      onStatus: options.onStatus ?? current,
      signal: options.signal,
    },
    () => request,
  );
}

test("native progress emits once per delta before completion and releases its listeners", async () => {
  const request = new XmlHttpStream();
  const deltas: string[] = [];
  let ended = false;
  const result = nativeStream(request, { onDelta: (delta) => deltas.push(delta) }).then((value) => {
    ended = true;
    return value;
  });
  expect(request.method).toBe("POST");
  expect(request.url).toBe(endpoint);
  expect(request.responseType).toBe("text");
  expect(request.withCredentials).toBe(true);
  expect(request.headers.get("Accept")).toBe("text/event-stream");
  expect(request.headers.get("X-Pluma-Android-Cookie-Epoch")).toBe("7");
  expect(JSON.parse(request.sent ?? "null")).toEqual(input);
  request.receiveHeaders();
  request.receive('event: delta\r\ndata: {"delta":"revis');
  expect(deltas).toEqual([]);
  request.receive('ão 🫀"}\r\n\r\n');
  request.receive(frame("delta", { delta: " concluída" }));
  expect(deltas).toEqual(["revisão 🫀", " concluída"]);
  expect(ended).toBe(false);
  request.receive(frame("done", thread));
  expect(await result).toEqual(thread);
  expect(request.aborted).toBe(true);
  expect(request.listenerCount).toBe(0);
});

test.each([401, 423, 302])(
  "native HTTP status %s refuses streamed content before any delta",
  async (status) => {
    const request = new XmlHttpStream();
    const deltas: string[] = [];
    const statuses: number[] = [];
    const result = nativeStream(request, {
      onDelta: (delta) => deltas.push(delta),
      onStatus: (value) => statuses.push(value),
    });
    request.receiveHeaders(status);
    request.receive(frame("delta", { delta: "Must not be displayed" }));
    await expect(result).rejects.toMatchObject({ status });
    expect(statuses).toEqual([status]);
    expect(deltas).toEqual([]);
    expect(request.listenerCount).toBe(0);
  },
);

test("native abort after headers and access epoch loss stop all later deltas", async () => {
  const first = new XmlHttpStream();
  const controller = new AbortController();
  const deltas: string[] = [];
  const cancelled = nativeStream(first, {
    signal: controller.signal,
    onDelta: (delta) => deltas.push(delta),
  });
  first.receiveHeaders();
  controller.abort();
  first.receive(frame("delta", { delta: "late" }));
  await expect(cancelled).rejects.toThrow("Geração interrompida");
  expect(first.aborted).toBe(true);
  expect(first.listenerCount).toBe(0);

  const second = new XmlHttpStream();
  let epoch = 1;
  const invalidated = nativeStream(second, {
    onDelta: (delta) => deltas.push(delta),
    assertCurrent: () => {
      if (epoch !== 1) throw new Error("Access changed");
    },
  });
  second.receiveHeaders();
  second.receive(frame("delta", { delta: "authorized" }));
  epoch++;
  second.receive(frame("delta", { delta: "stale" }));
  await expect(invalidated).rejects.toThrow("Access changed");
  expect(deltas).toEqual(["authorized"]);
  expect(second.aborted).toBe(true);
  expect(second.listenerCount).toBe(0);
});

test.each(["eof", "error", "timeout"])(
  "native %s without done refuses to report a partial answer as complete",
  async (failure) => {
    const request = new XmlHttpStream();
    const result = nativeStream(request);
    request.receiveHeaders();
    request.receive(frame("delta", { delta: "incomplete" }));
    if (failure === "eof") request.end();
    else request.emit(failure);
    await expect(result).rejects.toThrow("A resposta foi interrompida");
    expect(request.aborted).toBe(true);
    expect(request.listenerCount).toBe(0);
  },
);

test("a pinned compact receipt preserves the prefix; stale/foreign/incomplete receipts fail closed and full fallbacks still work", async () => {
  const message = (role: "user" | "assistant", content: string) => ({
    id: crypto.randomUUID(),
    role,
    content,
    effort: "low" as const,
    quickAction: "general" as const,
    citations: [],
    attachments: [],
    createdAt: thread.createdAt,
  });
  const base = {
    ...thread,
    revision: crypto.randomUUID(),
    messages: [message("user", "legado"), message("assistant", "anterior")],
  };
  const [user, assistant] = [message("user", "agora"), message("assistant", "ação 🫀")];
  const { messages: _prior, ...metadata } = thread;
  const receipt = {
    kind: "assistant.turn.v1",
    baseRevision: base.revision,
    messageCount: 4,
    thread: { ...metadata, revision: crypto.randomUUID() },
    messages: [user, assistant],
  };
  const expected = { ...receipt.thread, messages: [...base.messages, ...receipt.messages] };
  const decoder = () =>
    createAssistantStreamDecoder({
      threadId: thread.id,
      baseThread: base,
      onDelta: current,
      assertCurrent: current,
    });
  const frameText = frame("done", receipt).replaceAll("\n", "\r\n");
  const result = decoder();
  for (let i = 0; i < frameText.length; i += 7) result.push(frameText.slice(i, i + 7));
  expect(result.finish()).toEqual(expected);
  expect(result.finish().messages[0]).toBe(base.messages[0]);
  for (const invalid of [
    { ...receipt, baseRevision: crypto.randomUUID() },
    { ...receipt, messageCount: 5 },
    { ...receipt, thread: { ...receipt.thread, ownerUserId: "outro" } },
    { ...receipt, thread: { ...receipt.thread, patientId: crypto.randomUUID() } },
    { ...receipt, thread: { ...receipt.thread, consultationId: crypto.randomUUID() } },
    { ...receipt, thread: { ...receipt.thread, revision: base.revision } },
    { ...receipt, messages: [assistant, user] },
    { ...receipt, messages: [base.messages[0], assistant] },
  ])
    expect(() => decoder().push(frame("done", invalid))).toThrow("Resposta inválida");
  expect(decoder().push(frame("done", expected))).toEqual(expected);
  expect(decoder().push(frame("done", thread))).toEqual(thread);
  const xhr = new XmlHttpStream();
  const done = sendAssistantMessageWithXhr(
    endpoint,
    { ...input, attachments: [] },
    {
      threadId: thread.id,
      baseThread: base,
      onDelta: current,
      assertCurrent: current,
      onStatus: current,
      headers: {},
    },
    () => xhr,
  );
  xhr.receiveHeaders();
  xhr.receive(frameText);
  expect(await done).toEqual(expected);
});

test("SSE bounds unterminated delta lines without rescanning prior fragments", () => {
  const decoder = createAssistantStreamDecoder({
    threadId: thread.id,
    onDelta: current,
    assertCurrent: current,
  });
  decoder.push("event: delta\r\ndata: ");
  const chunk = "x".repeat(1024 * 1024);
  for (let i = 0; i < 7; i++) decoder.push(chunk);
  expect(() => decoder.push(chunk)).toThrow("Resposta inválida");
});

test("receipt cache writes do not replace a newer cache revision and legacy transports need no revision", () => {
  const base = { ...thread, revision: crypto.randomUUID() };
  const saved = { ...base, revision: crypto.randomUUID() };
  expect(mayApplyAssistantSnapshot(base, base, saved)).toBe(true);
  expect(mayApplyAssistantSnapshot({ ...base }, base, saved)).toBe(true);
  expect(mayApplyAssistantSnapshot({ ...saved }, base, saved)).toBe(true);
  expect(mayApplyAssistantSnapshot({ ...base, revision: crypto.randomUUID() }, base, saved)).toBe(
    false,
  );
  expect(assistantMessagesPath(thread.id, base)).toContain("baseRevision=" + base.revision);
  expect(assistantMessagesPath(thread.id, thread)).not.toContain("baseRevision");
});
