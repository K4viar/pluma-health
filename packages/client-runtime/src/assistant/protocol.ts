import { Schema } from "effect";
import { assistantThreadSchema, type AssistantThread } from "@pluma/contracts/ai/assistant";
import { TransportError } from "@pluma/contracts/errors";

const deltaEvent = Schema.Struct({ delta: Schema.String });
const errorEvent = Schema.Struct({ error: Schema.String });

export interface AssistantStreamOptions {
  readonly threadId: string;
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

function decode<A>(schema: Schema.Decoder<A>, json: string): A {
  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(schema))(json);
  } catch {
    throw invalidAssistantResponse();
  }
}

export function createAssistantStreamDecoder(options: AssistantStreamOptions) {
  let line = "";
  let event = "";
  let data: string[] = [];
  let skipLineFeed = false;
  let firstCharacter = true;
  let completed: AssistantThread | undefined;

  function acceptLine(value: string) {
    if (value !== "") {
      const separator = value.indexOf(":");
      const field = separator === -1 ? value : value.slice(0, separator);
      const content = separator === -1 ? "" : value.slice(separator + 1).replace(/^ /u, "");
      if (field === "event") event = content;
      if (field === "data") data.push(content);
      return;
    }
    const kind = event;
    const payload = data.join("\n");
    event = "";
    data = [];
    assertAssistantAccess(options);
    if (kind === "delta") options.onDelta(decode(deltaEvent, payload).delta);
    else if (kind === "done") {
      const thread = decode(assistantThreadSchema, payload);
      if (thread.id !== options.threadId) throw invalidAssistantResponse();
      completed = thread;
    } else if (kind === "error")
      throw new TransportError({ status: 502, message: decode(errorEvent, payload).error });
    assertAssistantAccess(options);
  }

  return {
    push(chunk: string): AssistantThread | undefined {
      assertAssistantAccess(options);
      if (completed) return completed;
      for (const character of chunk) {
        if (firstCharacter) {
          firstCharacter = false;
          if (character === "\uFEFF") continue;
        }
        if (skipLineFeed) {
          skipLineFeed = false;
          if (character === "\n") continue;
        }
        if (character === "\r" || character === "\n") {
          acceptLine(line);
          line = "";
          skipLineFeed = character === "\r";
          if (completed) return completed;
        } else line += character;
      }
      return undefined;
    },
    finish(): AssistantThread {
      assertAssistantAccess(options);
      if (!completed) throw interruptedAssistantResponse();
      return completed;
    },
  };
}
