import { Schema } from "effect";
import {
  assistantSendResultSchema,
  type AssistantSnapshot,
  type AssistantTurnReceipt,
} from "@pluma/contracts/ai/assistant";
import { TransportError } from "@pluma/contracts/errors";

const deltaEvent = Schema.Struct({ delta: Schema.String });
const errorEvent = Schema.Struct({ error: Schema.String });

export interface AssistantStreamOptions {
  readonly threadId: string;
  readonly baseThread?: AssistantSnapshot | undefined;
  readonly onDelta: (delta: string) => void;
  readonly assertCurrent: () => void;
  readonly signal?: AbortSignal | undefined;
}

export function invalidAssistantResponse() {
  return new TransportError({ status: 502, message: "Resposta inválida do servidor." });
}

function interruptedAssistantResponse() {
  return new TransportError({ status: 502, message: "A resposta foi interrompida." });
}

export function assertAssistantAccess(options: AssistantStreamOptions) {
  options.assertCurrent();
  if (options.signal?.aborted)
    throw new TransportError({ status: 0, message: "Geração interrompida." });
}

function jsonReader<A>(schema: Schema.Decoder<A>) {
  const read = Schema.decodeUnknownSync(Schema.fromJsonString(schema));
  return (json: string) => {
    try {
      return read(json);
    } catch {
      throw invalidAssistantResponse();
    }
  };
}
const readDelta = jsonReader(deltaEvent);
const readError = jsonReader(errorEvent);
const readDone = jsonReader(assistantSendResultSchema);

export function assistantMessagesPath(threadId: string, base?: AssistantSnapshot) {
  const query = new URLSearchParams({ result: "turn-v1" });
  if (base?.id === threadId && base.revision) query.set("baseRevision", base.revision);
  return "/api/assistant/threads/" + encodeURIComponent(threadId) + "/messages?" + query;
}

// An independent query or a second device may have advanced the cache while the response was in flight.
export function mayApplyAssistantSnapshot(
  current: AssistantSnapshot | null | undefined,
  base: AssistantSnapshot | undefined,
  saved: AssistantSnapshot,
) {
  if (!current) return false;
  if (current.id !== saved.id) return false;
  if (current === base) return true;
  if (current.revision)
    return current.revision === saved.revision || current.revision === base?.revision;
  // Unversioned peers must reconcile an independently loaded snapshot, even with equal timestamps.
  return false;
}

function mergeReceipt(
  receipt: AssistantTurnReceipt,
  options: AssistantStreamOptions,
): AssistantSnapshot {
  const base = options.baseThread;
  const { thread, messages, baseRevision, messageCount } = receipt;
  const [user, assistant] = messages;
  if (
    !base ||
    thread.id !== options.threadId ||
    base.id !== thread.id ||
    base.revision !== baseRevision ||
    thread.revision === baseRevision ||
    base.ownerUserId !== thread.ownerUserId ||
    base.patientId !== thread.patientId ||
    base.consultationId !== thread.consultationId ||
    base.createdAt !== thread.createdAt ||
    messageCount !== base.messages.length + 2 ||
    user.role !== "user" ||
    assistant.role !== "assistant" ||
    user.id === assistant.id ||
    base.messages.some((m) => m.id === user.id || m.id === assistant.id)
  )
    throw invalidAssistantResponse();
  return { ...thread, messages: [...base.messages, user, assistant] };
}

export function createAssistantStreamDecoder(options: AssistantStreamOptions) {
  let line = "";
  let event = "";
  let data: string[] = [];
  let skipLineFeed = false;
  let firstCharacter = true;
  let completed: AssistantSnapshot | undefined;
  let dataLength = 0;
  // A generated segment is at most 8 MiB. Legacy/full-reconciliation "done" may contain the entire history.
  const maxNonFinal = 8 * 1024 * 1024;

  function acceptLine(value: string) {
    if (value !== "") {
      const separator = value.indexOf(":");
      const field = separator === -1 ? value : value.slice(0, separator);
      const content = separator === -1 ? "" : value.slice(separator + 1).replace(/^ /u, "");
      if (field === "event") event = content;
      if (field === "data") {
        dataLength += content.length + 1;
        if ((event !== "done" && dataLength > maxNonFinal) || data.length >= 8192)
          throw invalidAssistantResponse();
        data.push(content);
      }
      return;
    }
    const kind = event;
    const payload = data.join("\n");
    event = "";
    data = [];
    dataLength = 0;
    assertAssistantAccess(options);
    if (kind === "delta") options.onDelta(readDelta(payload).delta);
    else if (kind === "done") {
      const result = readDone(payload);
      const thread = "kind" in result ? mergeReceipt(result, options) : result;
      if (thread.id !== options.threadId) throw invalidAssistantResponse();
      completed = thread;
    } else if (kind === "error")
      throw new TransportError({ status: 502, message: readError(payload).error });
    assertAssistantAccess(options);
  }

  return {
    push(chunk: string): AssistantSnapshot | undefined {
      assertAssistantAccess(options);
      if (completed || !chunk) return completed;
      let start = firstCharacter && chunk.charCodeAt(0) === 0xfeff ? 1 : 0;
      firstCharacter = false;
      if (skipLineFeed) {
        skipLineFeed = false;
        if (chunk.charCodeAt(start) === 10) start++;
      }
      // Scan only the incoming chunk. A partial UTF-16 line is joined once per transport chunk,
      // not once per code point, and never rescanned to find a delimiter.
      const endings = /[\r\n]/gu;
      endings.lastIndex = start;
      let end;
      while ((end = endings.exec(chunk))) {
        const value = line + chunk.slice(start, end.index);
        if (event !== "done" && value.length > maxNonFinal) throw invalidAssistantResponse();
        acceptLine(value);
        line = "";
        if (completed) return completed;
        start = endings.lastIndex;
        if (end[0] === "\r") {
          if (start === chunk.length) skipLineFeed = true;
          else if (chunk.charCodeAt(start) === 10) endings.lastIndex = ++start;
        }
      }
      line += chunk.slice(start);
      if (event !== "done" && line.length > maxNonFinal) throw invalidAssistantResponse();
      return undefined;
    },
    finish(): AssistantSnapshot {
      assertAssistantAccess(options);
      if (!completed) throw interruptedAssistantResponse();
      return completed;
    },
  };
}
