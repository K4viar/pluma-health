import { expect, test } from "bun:test";
import {
  FixtureBindConflict,
  nativeStartupError,
  retryFixtureBind,
  runCommand,
} from "../e2e/local-process";

test("native fixture retries only a startup collision and uses a fresh attempt", async () => {
  const occupied = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("held") });
  let attempts = 0;
  try {
    const occupiedPort = occupied.port;
    if (!occupiedPort) throw new Error("Fixture did not bind a port");
    const result = await retryFixtureBind(async () => {
      attempts++;
      const port = attempts === 1 ? occupiedPort : 0;
      const child = await runCommand("bun", [
        "-e",
        `const s=Bun.serve({hostname:"127.0.0.1",port:${port},fetch:()=>new Response("fixture")}); console.log(s.port); await s.stop(true);`,
      ]);
      if (child.code !== 0) throw nativeStartupError(child.output, port);
      return Number(child.output.trim());
    });
    expect(attempts).toBe(2);
    expect(result).toBeGreaterThan(0);
    expect(result).not.toBe(occupiedPort);
    expect(await (await fetch(occupied.url)).text()).toBe("held");
  } finally {
    await occupied.stop(true);
  }
});

test("native fixture does not retry unrelated startup errors or retry indefinitely", async () => {
  let attempts = 0;
  await expect(
    retryFixtureBind(async () => {
      attempts++;
      throw nativeStartupError("database open failed", 1234);
    }),
  ).rejects.toThrow("database open failed");
  expect(attempts).toBe(1);

  attempts = 0;
  await expect(
    retryFixtureBind(async () => {
      attempts++;
      throw new FixtureBindConflict("occupied");
    }),
  ).rejects.toThrow("occupied");
  expect(attempts).toBe(3);
});
