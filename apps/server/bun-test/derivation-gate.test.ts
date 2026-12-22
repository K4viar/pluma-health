import { describe, expect, test } from "bun:test";
import { DerivationGate } from "../src/native-auth-routes";

describe("DerivationGate", () => {
  test("never exceeds the concurrency cap and refuses beyond the queue", async () => {
    const gate = new DerivationGate(2, 2);
    let active = 0;
    let peak = 0;
    const derive = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return true;
    };
    const results = await Promise.all(Array.from({ length: 8 }, () => gate.run(derive)));
    expect(peak).toBeLessThanOrEqual(2);
    expect(results.filter((result) => result === true)).toHaveLength(4);
    expect(results.filter((result) => result === null)).toHaveLength(4);
  });

  test("preserves the concurrency cap when a new arrival races a woken waiter", async () => {
    const gate = new DerivationGate(1, 2);
    let active = 0;
    let peak = 0;
    const releaseFirst = Promise.withResolvers<void>();
    const releaseSecond = Promise.withResolvers<void>();
    const runWith = (blocker: Promise<void>) =>
      gate.run(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await blocker;
        active -= 1;
        return true;
      });
    const first = runWith(releaseFirst.promise);
    const queued = runWith(releaseSecond.promise);
    // Resolve first, then immediately launch a third call in the same tick
    // before `queued` resumes on the microtask queue.
    releaseFirst.resolve();
    const racer = gate.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      return true;
    });
    releaseSecond.resolve();
    const results = await Promise.all([first, queued, racer]);
    expect(results).toEqual([true, true, true]);
    expect(peak).toBe(1);
  });
});
