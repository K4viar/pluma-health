import { Schema } from "effect";
import {
  DeviceDelegatedRequest,
  DeviceDelegatedOutput,
} from "@medsuite/contracts/ai/device-execution";
import { executeNative, getNativeExecution } from "./native-execution";

const taskSchema = Schema.NullOr(
  Schema.Struct({ id: Schema.String.check(Schema.isUUID()), request: DeviceDelegatedRequest }),
);
const decodeTask = Schema.decodeUnknownSync(taskSchema, { onExcessProperty: "error" });
let deviceDecisions = true;
export function setDeviceRoutingPolicy(decision: boolean) {
  deviceDecisions = decision;
}
export function deviceRoutingPolicy() {
  return deviceDecisions;
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 750);
    signal.addEventListener("abort", abort, { once: true });
  });
}

// Only a foreground clinical request made by this same HTTPS renderer may
// delegate a job to its native bridge. No background polling or device discovery.
export async function fetchWithNativeDelegation(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(input instanceof Request ? input.url : input, window.location.origin);
  const proposalPath = /^\/api\/encounters\/[0-9a-f-]{36}\/(?:scores|rx)\/propose$/iu;
  if (
    url.origin !== window.location.origin ||
    url.protocol !== "https:" ||
    init?.method !== "POST" ||
    !proposalPath.test(url.pathname)
  )
    return fetch(input, init);
  const bridge = getNativeExecution();
  if (!bridge) return fetch(input, init);
  const status = await bridge.status();
  if (!status.enabled || !status.capabilities.decision || !deviceDecisions) {
    return fetch(input, init);
  }
  return runNativeDelegation(url, init);
}

export async function runNativeDelegation(
  url: URL,
  init: RequestInit,
  execute: typeof executeNative = executeNative,
  send: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  const taskUrl = new URL(url.origin);
  taskUrl.pathname = url.pathname.replace(/\/(?:scores|rx)\/propose$/u, "/device-delegation/");
  const controller = new AbortController();
  const polling = new AbortController();
  const requestSignal = AbortSignal.any([controller.signal, ...(init.signal ? [init.signal] : [])]);
  const signal = AbortSignal.any([requestSignal, polling.signal]);
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  taskUrl.pathname += id;
  url.searchParams.set("deviceRequest", id);
  const poll = async () => {
    while (!signal.aborted) {
      // eslint-disable-next-line no-await-in-loop -- Poll one foreground task and complete it before requesting the next.
      const response = await send(taskUrl, {
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (!response.ok) throw new Error("Delegação de IA indisponível.");
      // eslint-disable-next-line no-await-in-loop -- A task must be validated before invoking the native process.
      const task = decodeTask(await response.json());
      if (task) {
        let result: null | typeof DeviceDelegatedOutput.Type = null;
        try {
          // eslint-disable-next-line no-await-in-loop -- Only one native inference can be active.
          const native = await execute(task.request, signal);
          result = Schema.decodeUnknownSync(DeviceDelegatedOutput, { onExcessProperty: "error" })(
            native,
          );
        } catch {
          signal.throwIfAborted();
        }
        // eslint-disable-next-line no-await-in-loop -- The server consumes the single-use task before another is requested.
        const reply = await send(taskUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          cache: "no-store",
          redirect: "error",
          signal,
          body: JSON.stringify({ taskId: task.id, result }),
        });
        if (!reply.ok) throw new Error("Resposta de IA local recusada.");
      } else {
        // eslint-disable-next-line no-await-in-loop -- Allow the proposal to register before retrying an empty response.
        await delay(signal);
      }
    }
  };
  const pump = poll().catch((error) => {
    if (!signal.aborted) controller.abort(error);
  });
  try {
    const response = await send(url, { ...init, signal: requestSignal });
    if (response.ok && response.headers.get("X-Pluma-Device-Delegation") !== "attached") {
      await response.body?.cancel();
      throw new Error("O servidor não aceita delegação de IA deste dispositivo.");
    }
    return response;
  } finally {
    polling.abort();
    await pump;
  }
}
