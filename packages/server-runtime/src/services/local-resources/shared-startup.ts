// A caller's cancellation must not cancel the worker another caller is awaiting.
// If every caller cancels, abort and await cleanup before releasing their leases.
export class SharedStartup<T> {
  readonly controller = new AbortController();
  readonly result: Promise<T>;
  private waiters = 0;
  private settled = false;

  constructor(start: (signal: AbortSignal) => Promise<T>) {
    this.result = Promise.resolve().then(() => start(this.controller.signal));
    // Observe both paths even when all callers have cancelled.
    void this.result.then(
      () => {
        this.settled = true;
        return undefined;
      },
      () => {
        this.settled = true;
        return undefined;
      },
    );
  }

  async wait(signal: AbortSignal): Promise<T> {
    signal.throwIfAborted();
    this.waiters++;
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => aborted.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      if (signal.aborted) onAbort();
      return await Promise.race([this.result, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
      this.waiters--;
      if (!this.settled && this.waiters === 0) {
        this.controller.abort();
        await this.result.catch(() => undefined);
      }
    }
  }
}
