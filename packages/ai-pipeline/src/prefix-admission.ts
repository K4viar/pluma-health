import { createHmac, randomBytes } from "node:crypto";

type Release = () => void;
type Waiter = {
  readonly group: string;
  readonly signal?: AbortSignal;
  readonly resolve: (release: Release) => void;
  readonly reject: (error: unknown) => void;
  skipped: number;
  cleanup: () => void;
};

export interface PrefixAdmission {
  readonly key: (scope: string, prefix: string) => string;
  readonly acquire: (group: string, signal?: AbortSignal) => Promise<Release>;
  readonly close: () => void;
}

/**
 * An opt-in admission queue, not a response cache. It never sees clinical text
 * except transiently during HMAC computation. Prioritize a pending matching
 * prefix only when capacity is already occupied; bound overtaking to prevent
 * starvation. Distinct authorized scopes cannot share affinity.
 */
export function makePrefixAdmission(options: {
  readonly concurrency: number;
  readonly maxPending: number;
  readonly maxWaitMs: number;
  readonly maxOvertakes?: number;
}): PrefixAdmission {
  const { concurrency, maxPending, maxWaitMs, maxOvertakes = 2 } = options;
  if (
    ![concurrency, maxPending, maxWaitMs, maxOvertakes].every(Number.isSafeInteger) ||
    concurrency < 1 ||
    maxPending < 1 ||
    maxWaitMs < 1 ||
    maxOvertakes < 0
  )
    throw new Error("Invalid prefix admission limits.");
  const secret = randomBytes(32);
  const queue: Waiter[] = [];
  let active = 0;
  let lastGroup: string | undefined;
  let closed = false;

  function dispatch() {
    if (closed) return;
    while (active < concurrency && queue.length) {
      const match = lastGroup === undefined ? -1 : queue.findIndex((w) => w.group === lastGroup);
      // Never overtake any waiter that has already reached its fairness bound.
      const index =
        match > 0 && queue.slice(0, match).every((w) => w.skipped < maxOvertakes) ? match : 0;
      for (const waiter of queue.slice(0, index)) waiter.skipped++;
      const [next] = queue.splice(index, 1);
      if (!next) break;
      next.cleanup();
      if (next.signal?.aborted) {
        next.reject(next.signal.reason);
        continue;
      }
      active++;
      let released = false;
      next.resolve(() => {
        if (released) return;
        released = true;
        active--;
        if (!closed) lastGroup = next.group;
        dispatch();
      });
    }
  }

  return {
    key: (scope, prefix) =>
      createHmac("sha256", secret)
        .update(JSON.stringify([scope, prefix]))
        .digest("hex"),
    acquire(group, signal) {
      if (closed) return Promise.reject(new Error("Local inference queue closed."));
      if (signal?.aborted) return Promise.reject(signal.reason);
      if (queue.length >= maxPending)
        return Promise.reject(new Error("Local inference queue is full."));
      return new Promise<Release>((resolve, reject) => {
        const remove = (error: unknown) => {
          const index = queue.indexOf(waiter);
          if (index < 0) return;
          queue.splice(index, 1);
          waiter.cleanup();
          reject(error);
          dispatch();
        };
        const onAbort = () => remove(signal?.reason);
        const timer = setTimeout(
          () => remove(new Error("Local inference queue wait expired.")),
          maxWaitMs,
        );
        const waiter: Waiter = {
          group,
          ...(signal && { signal }),
          resolve,
          reject,
          skipped: 0,
          cleanup: () => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
          },
        };
        queue.push(waiter);
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) onAbort();
        dispatch();
      });
    },
    close() {
      closed = true;
      lastGroup = undefined;
      for (const waiter of queue.splice(0)) {
        waiter.cleanup();
        waiter.reject(new Error("Local inference queue closed."));
      }
    },
  };
}

/** Forward an upstream stream without buffering and invoke `onFinish` once on close, error, cancel, or abort. */
export function leaseStream<T>(
  source: ReadableStream<T>,
  signal: AbortSignal | undefined,
  onFinish: () => void,
): ReadableStream<T> {
  const reader = source.getReader();
  let ended = false;
  let aborting = false;
  let output: ReadableStreamDefaultController<T> | undefined;
  const finish = () => {
    if (ended) return;
    ended = true;
    signal?.removeEventListener("abort", onAbort);
    onFinish();
  };
  const onAbort = () => {
    if (ended || aborting) return;
    aborting = true;
    output?.error(signal?.reason);
    // Cancel the upstream reader even if the downstream consumer has not read its first chunk.
    void reader
      .cancel(signal?.reason)
      .catch(() => {})
      .finally(finish);
  };
  const stream = new ReadableStream<T>({
    start(controller) {
      output = controller;
    },
    async pull(controller) {
      try {
        const part = await reader.read();
        if (aborting) return;
        if (part.done) {
          finish();
          controller.close();
        } else controller.enqueue(part.value);
      } catch (error) {
        if (aborting) return;
        finish();
        controller.error(error);
      }
    },
    async cancel(reason) {
      try {
        await reader.cancel(reason);
      } finally {
        finish();
      }
    },
  });
  signal?.addEventListener("abort", onAbort, { once: true });
  if (signal?.aborted) onAbort();
  return stream;
}

/** Keep admission until the response has been consumed/cancelled, not just headers.
 * No tee, buffering, replay, or modification of response bytes. */
export async function admittedResponse(
  admission: PrefixAdmission,
  group: string,
  signal: AbortSignal | undefined,
  send: () => Promise<Response>,
): Promise<Response> {
  const release = await admission.acquire(group, signal);
  try {
    signal?.throwIfAborted();
    const response = await send();
    if (!response.body) {
      release();
      return response;
    }
    const body = leaseStream(response.body, signal, release);
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    release();
    throw error;
  }
}
