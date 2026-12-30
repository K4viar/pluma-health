import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_VERSION, createMedCalcRoutes } from "../../../apps/server/src/medcalc/app";
import {
  LeanNativeQueueFullError,
  PersistentLeanNativePool,
  PersistentLeanNativeWorker,
} from "../src/lean/nativeEngine.bun";
import type { NativeClinicalEngineAdapter } from "../src/lean/types";

let fixtureDir = "";
let binaryPath = "";
let releasePath = "";

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), "medcalc-queue-"));
  const sourcePath = join(fixtureDir, "worker.ts");
  binaryPath = join(fixtureDir, process.platform === "win32" ? "worker.exe" : "worker");
  releasePath = join(fixtureDir, "release");
  await writeFile(
    sourcePath,
    `import { createInterface } from "node:readline";
import { existsSync } from "node:fs";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, calculatorId } = JSON.parse(line);
  if (calculatorId === "hold") {
    while (!existsSync(${JSON.stringify(releasePath)})) await Bun.sleep(5);
  }
  process.stdout.write(JSON.stringify({ id, result: calculatorId }) + "\\n");
}
`,
  );
  const build = Bun.spawnSync([
    process.execPath,
    "build",
    "--compile",
    sourcePath,
    "--outfile",
    binaryPath,
  ]);
  if (build.exitCode !== 0) {
    throw new Error(build.stderr.toString());
  }
}, 20_000);

afterAll(async () => {
  if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true });
});

describe("MedCalc native engine bounded queue", () => {
  it("enforces maxPendingRequests, rejects overflow with ENGINE_OVERLOADED, and recovers after drain", async () => {
    await rm(releasePath, { force: true });
    const worker = new PersistentLeanNativeWorker(binaryPath, { maxPendingRequests: 2 });
    try {
      const first = worker.request({ op: "spec", calculatorId: "hold" });
      const second = worker.request({ op: "spec", calculatorId: "second" });
      expect(worker.load).toBe(2);
      expect(worker.maxQueueDepth).toBe(2);
      await expect(worker.request({ op: "spec", calculatorId: "overflow" })).rejects.toMatchObject({
        name: "LeanNativeQueueFullError",
        code: "ENGINE_OVERLOADED",
      });
      await writeFile(releasePath, "");
      await expect(first).resolves.toBe("hold");
      await expect(second).resolves.toBe("second");
      expect(worker.load).toBe(0);
      await expect(worker.request({ op: "spec", calculatorId: "recovered" })).resolves.toBe(
        "recovered",
      );
    } finally {
      await worker.dispose();
    }
  }, 20_000);

  it("releases queued slots immediately when an AbortSignal cancels a waiting request", async () => {
    await rm(releasePath, { force: true });
    const pool = new PersistentLeanNativePool({ size: 1, binaryPath, maxPendingPerWorker: 2 });
    try {
      expect(pool.maxQueueDepth).toBe(2);
      const held = pool.request({ op: "spec", calculatorId: "hold" });
      const controller = new AbortController();
      const cancelled = pool.request(
        { op: "spec", calculatorId: "cancelled" },
        { signal: controller.signal },
      );
      expect(pool.pendingCount).toBe(2);
      controller.abort();
      await expect(cancelled).rejects.toThrow();
      expect(pool.pendingCount).toBe(1);
      const replacement = pool.request({ op: "spec", calculatorId: "replacement" });
      expect(pool.pendingCount).toBe(2);
      await writeFile(releasePath, "");
      await expect(held).resolves.toBe("hold");
      await expect(replacement).resolves.toBe("replacement");
      expect(pool.pendingCount).toBe(0);
    } finally {
      await pool.dispose();
    }
  }, 20_000);

  it("maps LeanNativeQueueFullError to HTTP 503 with Retry-After on single and batch evaluate", async () => {
    const queueFull = new LeanNativeQueueFullError();
    const overloadedAdapter: NativeClinicalEngineAdapter = {
      runtime: "lean-native",
      preload: async () => {},
      evaluate: async () => {
        throw queueFull;
      },
      evaluateJson: async () => {
        throw queueFull;
      },
      getCatalog: async () => ({ engineVersion: "1.0.0", count: 0, calculators: [] }),
      getCalculatorSpec: async () => ({
        ok: false,
        code: "UNKNOWN_CALCULATOR",
        reason: "unknown",
      }),
      getEngineInfo: async () => ({
        engineVersion: "1.0.0",
        engineRuntime: "lean-native",
        calculatorsCount: 0,
      }),
    };
    const app = createMedCalcRoutes(async () => overloadedAdapter);
    const single = await app.request(
      "http://localhost/api/medcalc/calculators/pressao-arterial-media-pam/evaluate",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ systolicBpMmHg: 120, diastolicBpMmHg: 80 }),
      },
    );
    expect(single.status).toBe(503);
    expect(single.headers.get("retry-after")).toBe("1");
    expect(await single.json()).toEqual({
      ok: false,
      apiVersion: API_VERSION,
      code: "ENGINE_OVERLOADED",
      reason: queueFull.reason,
    });

    const batch = await app.request("http://localhost/api/medcalc/evaluate/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        items: [
          {
            calculatorId: "pressao-arterial-media-pam",
            input: { systolicBpMmHg: 120, diastolicBpMmHg: 80 },
          },
        ],
      }),
    });
    expect(batch.status).toBe(503);
    expect(batch.headers.get("retry-after")).toBe("1");
    expect(await batch.json()).toEqual({
      ok: false,
      apiVersion: API_VERSION,
      code: "ENGINE_OVERLOADED",
      reason: queueFull.reason,
    });
  });
});
