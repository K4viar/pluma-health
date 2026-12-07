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
let supplementalPii = false;

export function setDeviceRoutingPolicy(policy: { decision: boolean; pii: boolean }) {
  deviceDecisions = policy.decision;
  supplementalPii = policy.pii;
}
export function deviceRoutingPolicy() {
  return { decision: deviceDecisions, pii: supplementalPii };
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
  const match = /^\/api\/encounters\/([0-9a-f-]{36})\/(scribe|scores|rx)\/propose$/iu.exec(
    url.pathname,
  );
  if (
    url.origin !== window.location.origin ||
    url.protocol !== "https:" ||
    init?.method !== "POST" ||
    !match
  )
    return fetch(input, init);
  const bridge = getNativeExecution();
  if (!bridge) return fetch(input, init);
  const status = await bridge.status();
  const decision =
    status.enabled && status.capabilities.decision && deviceDecisions && match[2] !== "scribe";
  const pii = status.enabled && status.capabilities.deidentification && supplementalPii;
  if (!decision && !pii) return fetch(input, init);
  const controller = new AbortController();
  const polling = new AbortController();
  const requestSignal = AbortSignal.any([controller.signal, ...(init.signal ? [init.signal] : [])]);
  const signal = AbortSignal.any([requestSignal, polling.signal]);
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const taskUrl = new URL("/api/encounters/" + match[1] + "/device-delegation/" + id, url.origin);
  url.searchParams.set("deviceRequest", id);
  if (decision) url.searchParams.set("deviceDecision", "1");
  if (pii) url.searchParams.set("devicePii", "1");
  const poll = async () => {
    while (!signal.aborted) {
      // eslint-disable-next-line no-await-in-loop -- Poll one foreground task and complete it before requesting the next.
      const response = await fetch(taskUrl, {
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
          const native = await executeNative(task.request, signal);
          result = Schema.decodeUnknownSync(DeviceDelegatedOutput, { onExcessProperty: "error" })(
            native,
          );
        } catch {
          signal.throwIfAborted();
        }
        // eslint-disable-next-line no-await-in-loop -- The server consumes the single-use task before another is requested.
        const reply = await fetch(taskUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          cache: "no-store",
          redirect: "error",
          signal,
          body: JSON.stringify({ taskId: task.id, result }),
        });
        if (!reply.ok) throw new Error("Resposta de IA local recusada.");
      }
      // eslint-disable-next-line no-await-in-loop -- Avoid aggressive polling while a server-side model runs.
      await delay(signal);
    }
  };
  const pump = poll().catch((error) => {
    if (!signal.aborted) controller.abort(error);
  });
  try {
    const response = await fetch(url, { ...init, signal: requestSignal });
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
