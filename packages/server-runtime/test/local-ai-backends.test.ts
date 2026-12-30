import { expect, test } from "bun:test";
import { Effect } from "effect";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeGpuScheduler } from "../src/services/gpu-scheduler";
import { makeD1DecisionBackend, probeTorchVram } from "../src/services/local-ai-backends";

const fakeLlamaServer = `
import { appendFileSync } from "node:fs";
const port = Number(process.argv[process.argv.indexOf("--port") + 1]);
appendFileSync("spawns.log", "spawn\\n");
let concurrent = 0;
let maxConcurrent = 0;
Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/health") return new Response("ok");
    if (path === "/tokenize") return Response.json({ tokens: [1, 2, 3] });
    if (path === "/v1/systemone") {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      appendFileSync("spawns.log", "max:" + maxConcurrent + "\\n");
      await Bun.sleep(40);
      concurrent -= 1;
      const body = await request.json();
      const answers = Object.fromEntries(
        Object.keys(body.questions).map((key) => [key, { type: "noul", noul: 0.9 }]),
      );
      return Response.json({ answers });
    }
    return new Response(null, { status: 404 });
  },
});
`;

test.skipIf(process.platform === "win32")(
  "managed d1 backend stays resident, serializes five clinicians and unloads on idle",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-d1-resident-"));
    const log = join(directory, "spawns.log");
    const serverScript = join(directory, "fake-llama.ts");
    const binary = join(directory, "llama-server");
    writeFileSync(serverScript, fakeLlamaServer);
    writeFileSync(binary, `#!/bin/sh\nexec "${process.execPath}" "${serverScript}" "$@"\n`);
    chmodSync(binary, 0o755);
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const scheduler = yield* makeGpuScheduler({
              readVram: () => Effect.succeed(null),
            });
            const backend = yield* makeD1DecisionBackend(
              {
                idleUnloadMs: 60,
                resolveDecisionInstallation: () => ({
                  binary,
                  model: join(directory, "d1-2B-Q8_0.gguf"),
                  cwd: directory,
                }),
              },
              scheduler,
            );
            expect(backend).toBeDefined();
            const decide = () =>
              backend!.decide("Paciente sintético com dispneia.", {
                protocol: { type: "noul", instructions: "O protocolo se aplica?" },
              });
            const results = yield* Effect.all(
              Array.from({ length: 5 }, () => decide()),
              { concurrency: "unbounded" },
            );
            expect(results.every((answers) => answers.protocol?.type === "noul")).toBe(true);
            const afterBurst = readFileSync(log, "utf8");
            expect(afterBurst.match(/^spawn$/gmu)).toHaveLength(1);
            expect(afterBurst).not.toMatch(/max:[2-9]/u);
            // Idle unload after 60 ms: the next decide pays one new spawn.
            yield* Effect.sleep("250 millis");
            yield* decide();
            expect(readFileSync(log, "utf8").match(/^spawn$/gmu)).toHaveLength(2);
          }),
        ),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "torch VRAM probe is cached per interpreter instead of spawning per acquire",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-torch-probe-"));
    const log = join(directory, "probes.log");
    const python = join(directory, "python");
    writeFileSync(python, `#!/bin/sh\necho probe >> "${log}"\necho 1\n`);
    chmodSync(python, 0o755);
    try {
      const first = await Effect.runPromise(probeTorchVram(python, 3500, true));
      const second = await Effect.runPromise(probeTorchVram(python, 3500, true));
      expect(first).toBe(3500);
      expect(second).toBe(3500);
      expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
