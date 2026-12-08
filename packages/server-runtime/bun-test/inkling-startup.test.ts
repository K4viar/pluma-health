import { expect, test } from "bun:test";
import { inklingProfile } from "../src/services/local-resources/inkling-profile";
import { SharedStartup } from "../src/services/local-resources/shared-startup";

test("portable profiles retain safe defaults and enforce a bounded KV allocation", () => {
  expect(inklingProfile({})).toEqual({
    parallel: 1,
    maxContext: 4096,
    maxQueue: 16,
    queueTimeout: 90,
  });
  expect(
    inklingProfile({ PEP_LOCAL_INKLING_PARALLEL: "3", PEP_LOCAL_INKLING_CONTEXT: "16384" })
      .parallel,
  ).toBe(3);
  expect(() =>
    inklingProfile({ PEP_LOCAL_INKLING_PARALLEL: "2", PEP_LOCAL_INKLING_CONTEXT: "73728" }),
  ).toThrow("KV budget");
  expect(() => inklingProfile({ PEP_LOCAL_INKLING_PARALLEL: "0" })).toThrow("Invalid");
  expect(() => inklingProfile({ PEP_LOCAL_INKLING_CONTEXT: "NaN" })).toThrow("Invalid");
});

test("cancelled caller cannot kill a shared startup still needed by another caller", async () => {
  const started = Promise.withResolvers<string>();
  const a = new AbortController(),
    b = new AbortController();
  let launches = 0;
  const startup = new SharedStartup(async () => {
    launches++;
    return started.promise;
  });
  const first = startup.wait(a.signal);
  const second = startup.wait(b.signal);
  a.abort(new Error("cancelled"));
  await expect(first).rejects.toThrow("cancelled");
  expect(startup.controller.signal.aborted).toBe(false);
  started.resolve("worker");
  expect(await second).toBe("worker");
  expect(launches).toBe(1);
});

test("last cancelled waiter aborts startup and waits for cleanup", async () => {
  const cleanup = Promise.withResolvers<void>();
  let disposed = false;
  const caller = new AbortController();
  const startup = new SharedStartup(async (signal) => {
    await new Promise<void>((resolve) => {
      if (signal.aborted) resolve();
      else signal.addEventListener("abort", () => resolve(), { once: true });
    });
    await cleanup.promise;
    disposed = true;
    throw new Error("stopped");
  });
  const pending = startup.wait(caller.signal);
  const checked = pending.then(
    () => {
      throw new Error("unexpected resolution");
    },
    (error: unknown) => error,
  );
  caller.abort(new Error("cancelled"));
  await Bun.sleep(0);
  expect(startup.controller.signal.aborted).toBe(true);
  expect(disposed).toBe(false);
  cleanup.resolve();
  expect(await checked).toEqual(new Error("cancelled"));
  expect(disposed).toBe(true);
});
