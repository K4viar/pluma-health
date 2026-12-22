import { TransportError } from "@pluma/contracts/errors";
import type { SendAssistantMessageInput, AssistantSnapshot } from "@pluma/contracts/ai/assistant";
import {
  assertAssistantAccess,
  createAssistantStreamDecoder,
  invalidAssistantResponse,
  type AssistantStreamOptions,
} from "./protocol";

type StreamEvent = "readystatechange" | "progress" | "load" | "error" | "abort" | "timeout";

export interface AssistantXmlHttpRequest {
  readonly status: number;
  readonly readyState: number;
  readonly responseText: string;
  responseType: string;
  withCredentials: boolean;
  open(method: string, url: string, asynchronous: boolean): void;
  setRequestHeader(name: string, value: string): void;
  getResponseHeader(name: string): string | null;
  send(body: string): void;
  abort(): void;
  addEventListener(event: StreamEvent, listener: () => void): void;
  removeEventListener(event: StreamEvent, listener: () => void): void;
}

export function sendAssistantMessageWithXhr(
  url: string,
  input: SendAssistantMessageInput,
  options: AssistantStreamOptions & {
    readonly headers: Readonly<Record<string, string>>;
    readonly onStatus: (status: number) => void;
  },
  createRequest: () => AssistantXmlHttpRequest = () => new XMLHttpRequest(),
): Promise<AssistantSnapshot> {
  return new Promise((resolve, reject) => {
    const request = createRequest();
    const decoder = createAssistantStreamDecoder(options);
    let consumed = 0;
    let headersChecked = false;
    let settled = false;

    const cleanup = () => {
      for (const [event, listener] of listeners) request.removeEventListener(event, listener);
      options.signal?.removeEventListener("abort", aborted);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      request.abort();
      reject(error);
    };
    const complete = (thread: AssistantSnapshot) => {
      if (settled) return;
      settled = true;
      cleanup();
      request.abort();
      resolve(thread);
    };
    const receive = () => {
      if (settled) return;
      try {
        assertAssistantAccess(options);
        if (request.readyState < 2) return;
        if (!headersChecked) {
          headersChecked = true;
          options.onStatus(request.status);
          assertAssistantAccess(options);
          if (request.status < 200 || request.status >= 300)
            throw new TransportError({
              status: request.status,
              message: "O hub não pôde iniciar a resposta do assistente.",
            });
          if (
            request.getResponseHeader("content-type")?.split(";")[0]?.trim().toLowerCase() !==
            "text/event-stream"
          )
            throw invalidAssistantResponse();
        }
        if (request.readyState < 3) return;
        const text = request.responseText;
        if (text.length < consumed) throw invalidAssistantResponse();
        const result = decoder.push(text.slice(consumed));
        consumed = text.length;
        if (result) complete(result);
      } catch (error) {
        fail(error);
      }
    };
    const loaded = () => {
      receive();
      if (settled) return;
      try {
        complete(decoder.finish());
      } catch (error) {
        fail(error);
      }
    };
    const failed = () =>
      fail(new TransportError({ status: 0, message: "A resposta foi interrompida." }));
    const aborted = () => fail(new TransportError({ status: 0, message: "Geração interrompida." }));
    const listeners: ReadonlyArray<readonly [StreamEvent, () => void]> = [
      ["readystatechange", receive],
      ["progress", receive],
      ["load", loaded],
      ["error", failed],
      ["timeout", failed],
      ["abort", aborted],
    ];
    try {
      assertAssistantAccess(options);
      for (const [event, listener] of listeners) request.addEventListener(event, listener);
      options.signal?.addEventListener("abort", aborted);
      request.open("POST", url, true);
      request.responseType = "text";
      request.withCredentials = true;
      request.setRequestHeader("Content-Type", "application/json");
      request.setRequestHeader("Accept", "text/event-stream");
      for (const [name, value] of Object.entries(options.headers))
        request.setRequestHeader(name, value);
      request.send(JSON.stringify(input));
    } catch (error) {
      fail(error);
    }
  });
}
