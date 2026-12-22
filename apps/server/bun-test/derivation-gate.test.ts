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
});
