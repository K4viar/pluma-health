import { expect, test } from "bun:test";
import { Deferred, Effect, Exit, Fiber, ManagedRuntime } from "effect";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  GpuScheduler,
  GpuVramUnavailableError,
  makeGpuScheduler,
  makeGpuSchedulerLayer,
} from "../src/services/gpu-scheduler";
import { localEndpoint } from "../src/services/ai-settings";
import { releaseConfiguredStrata } from "../src/services/strata-gpu-handoff";

test("GPU scheduler coexists lightweight slots, evicts exclusively for heavy LLM, waits for active leases and unloads on idle", async () => {
  const events: string[] = [];
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let freeMib = 11_000;
        const scheduler = yield* makeGpuScheduler({
          safetyMarginMib: 512,
          readVram: () => Effect.succeed({ freeMib, totalMib: 12_000 }),
        });

        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          exclusive: false,
          load: () =>
            Effect.sync(() => {
              events.push("load:nemotron");
              freeMib -= 3500;
            }),
          unload: () =>
            Effect.sync(() => {
              events.push("unload:nemotron");
              freeMib += 3500;
            }),
        });
        yield* scheduler.register({
          id: "d1_2b",
          vramMib: 2400,
          exclusive: false,
          load: () =>
            Effect.sync(() => {
              events.push("load:d1_2b");
              freeMib -= 2400;
            }),
          unload: () =>
            Effect.sync(() => {
              events.push("unload:d1_2b");
              freeMib += 2400;
            }),
        });
        yield* scheduler.register({
          id: "openmed_pii",
          vramMib: 1350,
          exclusive: false,
          idleUnloadMs: 40,
          load: () =>
            Effect.sync(() => {
              events.push("load:openmed_pii");
              freeMib -= 1350;
            }),
          unload: () =>
            Effect.sync(() => {
              events.push("unload:openmed_pii");
              freeMib += 1350;
            }),
        });
        yield* scheduler.register({
          id: "heavy_llm",
          vramMib: 9600,
          exclusive: true,
          load: () =>
            Effect.sync(() => {
              events.push("load:heavy_llm");
              freeMib -= 9600;
            }),
          unload: () =>
            Effect.sync(() => {
              events.push("unload:heavy_llm");
              freeMib += 9600;
            }),
        });
        yield* scheduler.register({
          id: "ocr",
          vramMib: 0,
          load: () => Effect.void,
          unload: () => Effect.void,
        });

        yield* scheduler.withLease(
          "nemotron",
          Effect.sync(() => events.push("use:nemotron")),
        );
        yield* scheduler.withLease(
          "d1_2b",
          Effect.sync(() => events.push("use:d1_2b")),
        );
        const afterLight = yield* scheduler.status();
        expect(afterLight.slots.filter((s) => s.loaded).map((s) => s.id)).toEqual([
          "nemotron",
          "d1_2b",
        ]);
        expect(afterLight.evictions).toBe(0);

        const releaseRecording = yield* Deferred.make<void>();
        const recordingStarted = yield* Deferred.make<void>();
        const releaseOcr = yield* Deferred.make<void>();
        const ocrStarted = yield* Deferred.make<void>();
        const ocrFiber = yield* scheduler
          .withLease(
            "ocr",
            Deferred.succeed(ocrStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseOcr)),
            ),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(ocrStarted);
        const recordingFiber = yield* scheduler
          .withLease(
            "nemotron",
            Deferred.succeed(recordingStarted, undefined).pipe(
              Effect.andThen(Deferred.await(releaseRecording)),
            ),
          )
          .pipe(Effect.forkChild);

        yield* Deferred.await(recordingStarted);
        const canceledHeavy = yield* scheduler
          .withLease(
            "heavy_llm",
            Effect.sync(() => events.push("use:canceled-heavy")),
          )
          .pipe(Effect.forkChild);
        const heavyFiber = yield* scheduler
          .withLease(
            "heavy_llm",
            Effect.sync(() => events.push("use:heavy_llm")),
          )
          .pipe(Effect.forkChild);

        yield* Effect.sleep("40 millis");
        expect(events).not.toContain("unload:nemotron");
        expect(events).not.toContain("load:heavy_llm");
        yield* Fiber.interrupt(canceledHeavy);

        yield* Deferred.succeed(releaseRecording, undefined);
        yield* Fiber.join(recordingFiber);
        yield* Fiber.join(heavyFiber);

        expect(events).toContain("unload:nemotron");
        expect(events).toContain("unload:d1_2b");
        expect(events).toContain("load:heavy_llm");
        expect(events).toContain("use:heavy_llm");
        expect(events).not.toContain("use:canceled-heavy");
        expect((yield* scheduler.status()).slots.find(({ id }) => id === "ocr")).toMatchObject({
          loaded: true,
          activeLeases: 1,
        });
        yield* Deferred.succeed(releaseOcr, undefined);
        yield* Fiber.join(ocrFiber);

        yield* scheduler.withLease(
          "openmed_pii",
          Effect.sync(() => events.push("use:openmed_pii")),
        );
        expect(events).toContain("unload:heavy_llm");
        expect(events).toContain("load:openmed_pii");

        yield* Effect.sleep("100 millis");
        expect(events).toContain("unload:openmed_pii");
      }),
    ),
  );
});

test("the last recording releases its GPU immediately while another recording keeps its lease", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        let unloads = 0;
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          idleUnloadMs: 0,
          load: () => Effect.void,
          unload: () =>
            Effect.sync(() => {
              unloads++;
            }),
        });
        yield* scheduler.withLease(
          "nemotron",
          Effect.gen(function* () {
            yield* scheduler.withLease("nemotron", Effect.void);
            expect(unloads).toBe(0);
          }),
        );
        expect(unloads).toBe(1);
      }),
    ),
  );
});

test("disposing the GPU scheduler reaps a sidecar still loading in an external lease", async () => {
  const runtime = ManagedRuntime.make(makeGpuSchedulerLayer());
  const scheduler = await runtime.runPromise(GpuScheduler);
  const abort = new AbortController();
  const started = Promise.withResolvers<Bun.Subprocess>();
  let child: Bun.Subprocess | undefined;
  await runtime.runPromise(
    scheduler.register({
      id: "ocr",
      vramMib: 0,
      load: () =>
        Effect.sync(() => {
          child = Bun.spawn([process.execPath, "-e", "await Bun.sleep(10000)"], {
            stdout: "ignore",
            stderr: "ignore",
          });
          started.resolve(child);
        }).pipe(Effect.andThen(Effect.never)),
      unload: () =>
        Effect.promise(async () => {
          child?.kill("SIGKILL");
          await child?.exited;
        }),
    }),
  );
  const request = Effect.runPromiseExit(scheduler.withLease("ocr", Effect.void), {
    signal: abort.signal,
  });
  try {
    const sidecar = await Effect.runPromise(
      Effect.tryPromise(() => started.promise).pipe(Effect.timeout("2 seconds")),
    );
    expect(sidecar.exitCode === null && sidecar.signalCode === null).toBe(true);
    await runtime.dispose();
    expect(sidecar.exitCode === null && sidecar.signalCode === null).toBe(false);
    expect(Exit.isFailure(await request)).toBe(true);
  } finally {
    abort.abort();
    await request;
    child?.kill("SIGKILL");
    await child?.exited;
    await runtime.dispose();
  }
});

test("first Nemotron lease unloads a configured, externally resident Strata and polls for freed VRAM", async () => {
  let freeMib = 1334;
  let pendingReapProbes = 0;
  const unloadRequested = Promise.withResolvers<{ wait: number; key: string | null }>();
  const generationFinished = Promise.withResolvers<void>();
  const order: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method === "GET" && url.pathname === "/health")
        return Response.json({ service: "strata", loaded: true });
      if (request.method === "POST" && url.pathname === "/unload") {
        unloadRequested.resolve({
          wait: Number(url.searchParams.get("wait")),
          key: request.headers.get("Authorization"),
        });
        await generationFinished.promise;
        order.push("strata unloaded");
        pendingReapProbes = 2;
        return Response.json({ status: "unloaded" });
      }
      return new Response(null, { status: 404 });
    },
  });
  const testRun = Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({
          handoffTimeoutMs: 30_000,
          readVram: () =>
            Effect.sync(() => {
              if (pendingReapProbes > 0 && --pendingReapProbes === 0) {
                order.push("VRAM released");
                freeMib = 10_342;
              }
              return { freeMib, totalMib: 12_282 };
            }),
        });
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          load: () =>
            Effect.sync(() => {
              order.push("nemotron admitted");
            }),
          unload: () => Effect.void,
        });
        const local = {
          kind: "local",
          baseUrl: `${server.url.origin}/v1`,
          model: "inkling",
          apiKey: "local-test-key",
        } as const;
        yield* scheduler.withLease("nemotron", Effect.void, (ms) =>
          releaseConfiguredStrata(
            { scribe: local, score_extractor: local },
            localEndpoint,
            3500,
            ms,
          ),
        );
      }),
    ),
  );
  try {
    const request = await Effect.runPromise(
      Effect.promise(() => unloadRequested.promise).pipe(Effect.timeout("2 seconds")),
    );
    expect(request).toEqual({ wait: 27.5, key: "Bearer local-test-key" });
    expect(order).toEqual([]);
    generationFinished.resolve();
    await testRun;
    expect(order).toEqual(["strata unloaded", "VRAM released", "nemotron admitted"]);
  } finally {
    generationFinished.resolve();
    await server.stop(true);
    await Promise.allSettled([testRun]);
  }
});

test("capture waits for live LLM leases, and LLM waits for capture and B1 drain", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let resident: "nemotron" | "heavy_llm" | undefined;
        const order: string[] = [];
        const scheduler = yield* makeGpuScheduler({
          readVram: () =>
            Effect.sync(() => ({
              freeMib: resident === "heavy_llm" ? 1334 : resident === "nemotron" ? 7000 : 10342,
              totalMib: 12282,
            })),
        });
        for (const id of ["nemotron", "heavy_llm"] as const) {
          yield* scheduler.register({
            id,
            vramMib: id === "nemotron" ? 3500 : 9600,
            exclusive: id === "heavy_llm",
            load: () =>
              Effect.sync(() => {
                expect(resident).toBeUndefined();
                resident = id;
                order.push(`load:${id}`);
              }),
            unload: () =>
              Effect.sync(() => {
                resident = undefined;
                order.push(`unload:${id}`);
              }),
          });
        }
        const llmStarted = yield* Deferred.make<void>();
        const llmDone = yield* Deferred.make<void>();
        const captureStarted = yield* Deferred.make<void>();
        const drained = yield* Deferred.make<void>();
        const firstLlm = yield* scheduler
          .withLease(
            "heavy_llm",
            Deferred.succeed(llmStarted, undefined).pipe(Effect.andThen(Deferred.await(llmDone))),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(llmStarted);
        const recording = yield* scheduler
          .withLease(
            "nemotron",
            Deferred.succeed(captureStarted, undefined).pipe(
              Effect.andThen(Deferred.await(drained)),
            ),
          )
          .pipe(Effect.forkChild);
        yield* Effect.sleep("25 millis");
        expect(order).toEqual(["load:heavy_llm"]);
        yield* Deferred.succeed(llmDone, undefined);
        yield* Fiber.join(firstLlm);
        yield* Deferred.await(captureStarted);
        const secondLlm = yield* scheduler
          .withLease("heavy_llm", Effect.void)
          .pipe(Effect.forkChild);
        yield* Effect.sleep("25 millis");
        expect(order).toEqual(["load:heavy_llm", "unload:heavy_llm", "load:nemotron"]);
        yield* Deferred.succeed(drained, undefined);
        yield* Fiber.join(recording);
        yield* Fiber.join(secondLlm);
        expect(order).toEqual([
          "load:heavy_llm",
          "unload:heavy_llm",
          "load:nemotron",
          "unload:nemotron",
          "load:heavy_llm",
        ]);
      }),
    ),
  );
});

test("a new runtime can use an already resident local LLM", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({
          handoffTimeoutMs: 35,
          readVram: () => Effect.succeed({ freeMib: 1334, totalMib: 12282 }),
        });
        yield* scheduler.register({
          id: "heavy_llm",
          vramMib: 9600,
          exclusive: true,
          load: () => Effect.void,
          unload: () => Effect.void,
        });
        expect(yield* scheduler.withLease("heavy_llm", Effect.succeed("resposta"))).toBe(
          "resposta",
        );
      }),
    ),
  );
});

test("external GPU pressure blocks Nemotron after its previous process has exited", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        let freeMib = 10_342;
        let resident = false;
        let launches = 0;
        const scheduler = yield* makeGpuScheduler({
          handoffTimeoutMs: 35,
          readVram: () => Effect.succeed({ freeMib, totalMib: 12282 }),
        });
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          isResident: () => resident,
          load: () =>
            Effect.sync(() => {
              launches++;
              resident = true;
            }),
          unload: () => Effect.void,
        });
        yield* scheduler.withLease("nemotron", Effect.void);
        resident = false;
        freeMib = 1334;
        const result = yield* Effect.result(scheduler.withLease("nemotron", Effect.void));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toBeInstanceOf(GpuVramUnavailableError);
          expect(result.failure).toMatchObject({
            status: 503,
            message: expect.stringContaining("3500 MiB"),
          });
        }
        expect(launches).toBe(1);
        expect((yield* scheduler.status()).slots[0]).toMatchObject({
          loaded: false,
          activeLeases: 0,
        });
      }),
    ),
  );
});

test.skipIf(process.platform === "win32")(
  "a stalled nvidia-smi process is reaped after cancellation and the probe deadline",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-gpu-probe-"));
    const marker = join(directory, "pid");
    try {
      writeFileSync(
        join(directory, "nvidia-smi"),
        '#!/bin/sh\nprintf "%s" "$$" > "$PLUMA_GPU_TEST_PID"\nexec sleep 4\n',
        { mode: 0o700 },
      );
      const runner = Bun.spawn(
        [
          process.execPath,
          "-e",
          `
          import assert from "node:assert/strict";
          import { rmSync } from "node:fs";
          import { Effect, Exit } from "effect";
          import { makeGpuScheduler } from "./packages/server-runtime/src/services/gpu-scheduler";

          const marker = process.env.PLUMA_GPU_TEST_PID;
          const readPid = async () => {
            while (true) {
              try {
                const pid = Number(await Bun.file(marker).text());
                if (pid > 0) return pid;
              } catch {}
              await Bun.sleep(10);
            }
          };
          const assertExited = (pid) => {
            try {
              assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
            } finally {
              try { process.kill(pid, "SIGKILL"); } catch {}
            }
          };
          await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
            const scheduler = yield* makeGpuScheduler();
            const cancel = new AbortController();
            const interrupted = Effect.runPromiseExit(scheduler.status(), { signal: cancel.signal });
            const first = yield* Effect.promise(readPid);
            cancel.abort();
            assert(Exit.isFailure(yield* Effect.promise(() => interrupted)));
            assertExited(first);
            rmSync(marker);

            const bounded = Effect.runPromise(scheduler.status().pipe(Effect.timeout("3 seconds")));
            const second = yield* Effect.promise(readPid);
            assert.equal((yield* Effect.promise(() => bounded)).vram, null);
            assertExited(second);
          })));
        `,
        ],
        {
          cwd: fileURLToPath(new URL("../../../", import.meta.url)),
          env: {
            ...process.env,
            PATH: [directory, process.env.PATH].join(delimiter),
            PLUMA_GPU_TEST_PID: marker,
          },
          stdout: "ignore",
          stderr: "pipe",
          timeout: 6_000,
          killSignal: "SIGKILL",
        },
      );
      const [stderr, exit] = await Promise.all([new Response(runner.stderr).text(), runner.exited]);
      expect({ stderr, exit }).toEqual({ stderr: "", exit: 0 });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  7_000,
);

test("evicts an idle model while a smaller active model stays leased", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({
          fallbackTotalVramMib: 8000,
          safetyMarginMib: 0,
          readVram: () => Effect.succeed(null),
        });
        for (const [id, vramMib] of [
          ["nemotron", 2000],
          ["d1_2b", 3000],
          ["openmed_pii", 4000],
        ] as const)
          yield* scheduler.register({
            id,
            vramMib,
            load: () => Effect.void,
            unload: () => Effect.void,
          });
        yield* scheduler.withLease(
          "nemotron",
          Effect.gen(function* () {
            yield* scheduler.withLease("d1_2b", Effect.void);
            yield* scheduler
              .withLease("openmed_pii", Effect.void)
              .pipe(Effect.timeout("2 seconds"));
            expect(
              (yield* scheduler.status()).slots.map(({ id, loaded, activeLeases }) => [
                id,
                loaded,
                activeLeases,
              ]),
            ).toEqual([
              ["nemotron", true, 1],
              ["d1_2b", false, 0],
              ["openmed_pii", true, 0],
            ]);
          }),
        );
      }),
    ),
  );
});

test("CPU fallback does not reserve VRAM or unload an active GPU model", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({
          readVram: () => Effect.succeed({ freeMib: 100, totalMib: 12_000 }),
        });
        let handoffs = 0;
        let unloaded = 0;
        yield* scheduler.register({
          id: "heavy_llm",
          vramMib: 9600,
          exclusive: true,
          load: () => Effect.void,
          unload: () =>
            Effect.sync(() => {
              unloaded++;
            }),
        });
        for (const id of ["nemotron", "openmed_pii"] as const) {
          yield* scheduler.register({
            id,
            vramMib: 3500,
            resolveVramMib: () => Effect.succeed(0),
            load: () => Effect.void,
            unload: () => Effect.void,
          });
        }
        yield* scheduler.withLease(
          "heavy_llm",
          Effect.gen(function* () {
            for (const id of ["nemotron", "openmed_pii"] as const) {
              yield* scheduler.withLease(
                id,
                Effect.gen(function* () {
                  const status = yield* scheduler.status();
                  expect(status.slots.find((slot) => slot.id === id)?.vramMib).toBe(0);
                  expect(status.slots.find((slot) => slot.id === "heavy_llm")?.activeLeases).toBe(
                    1,
                  );
                }),
                () =>
                  Effect.sync(() => {
                    handoffs++;
                  }),
              );
            }
            expect(handoffs).toBe(0);
            expect(unloaded).toBe(0);
          }),
        );
      }),
    ),
  );
});

test("CPU-only cold start does not block unrelated slots and single-flights same-slot callers", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({
          readVram: () => Effect.succeed({ freeMib: 8_000, totalMib: 12_000 }),
        });
        const d1LoadStarted = yield* Deferred.make<void>();
        const releaseD1Load = yield* Deferred.make<void>();
        let d1Loads = 0;
        let ocrRuns = 0;
        let openmedLoads = 0;

        yield* scheduler.register({
          id: "ocr",
          vramMib: 0,
          load: () => Effect.void,
          unload: () => Effect.void,
        });
        yield* scheduler.register({
          id: "openmed_pii",
          vramMib: 0,
          load: () =>
            Effect.sync(() => {
              openmedLoads++;
            }),
          unload: () => Effect.void,
        });
        yield* scheduler.register({
          id: "d1_2b",
          vramMib: 0,
          load: () =>
            Effect.gen(function* () {
              d1Loads++;
              yield* Deferred.succeed(d1LoadStarted, undefined);
              yield* Deferred.await(releaseD1Load);
            }),
          unload: () => Effect.void,
        });

        // Warm OCR first so we reproduce the exact hot-OCR + cold-d1 scenario.
        yield* scheduler.withLease("ocr", Effect.void);

        const d1First = yield* Effect.forkChild(
          scheduler.withLease("d1_2b", Effect.succeed("first")),
        );
        yield* Deferred.await(d1LoadStarted);
        const d1Second = yield* Effect.forkChild(
          scheduler.withLease("d1_2b", Effect.succeed("second")),
        );

        // Unrelated warm (ocr) and cold (openmed_pii) CPU slots must acquire and release immediately.
        yield* scheduler
          .withLease(
            "ocr",
            Effect.sync(() => {
              ocrRuns++;
            }),
          )
          .pipe(Effect.timeout("200 millis"));
        yield* scheduler.withLease("openmed_pii", Effect.void).pipe(Effect.timeout("200 millis"));
        expect(ocrRuns).toBe(1);
        expect(openmedLoads).toBe(1);

        yield* Deferred.succeed(releaseD1Load, undefined);
        expect(yield* Fiber.join(d1First)).toBe("first");
        expect(yield* Fiber.join(d1Second)).toBe("second");
        expect(d1Loads).toBe(1);
      }),
    ),
  );
});

test("cancelling a CPU-only cold start cleans up and lets waiting callers or shutdown finish cleanly", async () => {
  const firstStarted = await Effect.runPromise(Deferred.make<void>());
  const secondStarted = await Effect.runPromise(Deferred.make<void>());
  const releaseSecond = await Effect.runPromise(Deferred.make<void>());
  let loads = 0;
  let unloads = 0;

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        yield* scheduler.register({
          id: "d1_2b",
          vramMib: 0,
          load: () =>
            Effect.gen(function* () {
              const attempt = ++loads;
              if (attempt === 1) {
                yield* Deferred.succeed(firstStarted, undefined);
                yield* Effect.never;
              }
              yield* Deferred.succeed(secondStarted, undefined);
              yield* Deferred.await(releaseSecond);
            }),
          unload: () =>
            Effect.sync(() => {
              unloads++;
            }),
        });

        const first = yield* Effect.forkChild(
          scheduler.withLease("d1_2b", Effect.succeed("first")),
        );
        yield* Deferred.await(firstStarted);
        const second = yield* Effect.forkChild(
          scheduler.withLease("d1_2b", Effect.succeed("second")),
        );
        // Yield so second enters the single-flight wait on first's Deferred.
        yield* Effect.sleep("20 millis");
        yield* Fiber.interrupt(first);
        yield* Deferred.await(secondStarted).pipe(Effect.timeout("500 millis"));
        expect(unloads).toBe(1);
        yield* Deferred.succeed(releaseSecond, undefined);
        expect(yield* Fiber.join(second)).toBe("second");
        expect(loads).toBe(2);
      }),
    ),
  );
  // Scope close unloads the loaded slot once more.
  expect(unloads).toBe(2);

  // Also verify scheduler shutdown while a CPU-only load is blocked does not deadlock and unloads.
  let shutdownUnloads = 0;
  const runtime = ManagedRuntime.make(
    makeGpuSchedulerLayer({ readVram: () => Effect.succeed(null) }),
  );
  const blockedStarted = await runtime.runPromise(Deferred.make<void>());
  await runtime.runPromise(
    Effect.flatMap(GpuScheduler, (scheduler) =>
      scheduler.register({
        id: "d1_2b",
        vramMib: 0,
        load: () => Deferred.succeed(blockedStarted, undefined).pipe(Effect.andThen(Effect.never)),
        unload: () =>
          Effect.sync(() => {
            shutdownUnloads++;
          }),
      }),
    ),
  );
  const inflight = runtime.runPromiseExit(
    Effect.flatMap(GpuScheduler, (scheduler) => scheduler.withLease("d1_2b", Effect.void)),
  );
  await runtime.runPromise(Deferred.await(blockedStarted));
  await runtime.dispose();
  expect(Exit.isFailure(await inflight)).toBe(true);
  expect(shutdownUnloads).toBe(1);
});

test("a pending device probe single-flights Nemotron without stalling warm OCR or OpenMed", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        for (const id of ["ocr", "openmed_pii"] as const) {
          yield* scheduler.register({
            id,
            vramMib: 0,
            load: () => Effect.void,
            unload: () => Effect.void,
          });
          yield* scheduler.withLease(id, Effect.void);
        }
        const started = yield* Deferred.make<void>();
        const finish = yield* Deferred.make<number>();
        let probes = 0;
        let loads = 0;
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          resolveVramMib: () =>
            Effect.gen(function* () {
              probes++;
              yield* Deferred.succeed(started, undefined);
              return yield* Deferred.await(finish);
            }),
          load: () =>
            Effect.sync(() => {
              loads++;
            }),
          unload: () => Effect.void,
        });
        const first = yield* Effect.forkChild(
          scheduler.withLease("nemotron", Effect.succeed("first")),
        );
        yield* Deferred.await(started);
        const second = yield* Effect.forkChild(
          scheduler.withLease("nemotron", Effect.succeed("second")),
        );
        for (const id of ["ocr", "openmed_pii"] as const)
          expect(
            yield* scheduler.withLease(id, Effect.succeed(id)).pipe(Effect.timeout("1 second")),
          ).toBe(id);
        expect(yield* scheduler.evict("nemotron")).toBe(false);
        expect(loads).toBe(0);
        yield* Deferred.succeed(finish, 0);
        expect(yield* Fiber.join(first)).toBe("first");
        expect(yield* Fiber.join(second)).toBe("second");
        expect([probes, loads]).toEqual([1, 1]);
      }),
    ),
  );
});

for (const change of ["registration", "configuration"] as const) {
  test(`a ${change} change invalidates an in-flight zero reservation before GPU admission`, async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
          let device = "cpu";
          const firstProbe = yield* Deferred.make<void>();
          const gpuProbe = yield* Deferred.make<void>();
          const resume = yield* Deferred.make<void>();
          let loads = 0;
          let handoffs = 0;
          const registration = {
            id: "nemotron",
            vramMib: 3500,
            ...(change === "configuration" ? { vramConfigKey: () => device } : {}),
            resolveVramMib: () =>
              device === "cpu"
                ? Deferred.succeed(firstProbe, undefined).pipe(
                    Effect.andThen(Deferred.await(resume)),
                    Effect.as(0),
                  )
                : Deferred.succeed(gpuProbe, undefined).pipe(Effect.as(3500)),
            load: () =>
              Effect.sync(() => {
                loads++;
              }),
            unload: () => Effect.void,
          } as const;
          yield* scheduler.register(registration);
          yield* scheduler.register({
            id: "heavy_llm",
            vramMib: 6000,
            exclusive: true,
            load: () => Effect.void,
            unload: () => Effect.void,
          });
          const pending = yield* Effect.forkChild(
            scheduler.withLease("nemotron", Effect.void, () =>
              Effect.sync(() => {
                handoffs++;
              }),
            ),
          );
          yield* Deferred.await(firstProbe);
          // Occupy the GPU while the old CPU probe is stalled; admission must see this new lease.
          yield* scheduler
            .withLease(
              "heavy_llm",
              Effect.gen(function* () {
                device = "gpu";
                if (change === "registration") yield* scheduler.register(registration);
                yield* Deferred.succeed(resume, undefined);
                yield* Deferred.await(gpuProbe).pipe(Effect.timeout("1 second"));
                expect(loads).toBe(0);
                expect(handoffs).toBe(0);
              }),
            )
            .pipe(Effect.timeout("2 seconds"));
          yield* Fiber.join(pending);
          expect([loads, handoffs]).toEqual([1, 1]);
          expect(
            (yield* scheduler.status()).slots.find((slot) => slot.id === "nemotron")?.vramMib,
          ).toBe(3500);
        }),
      ),
    );
  });
}

test("probe interruption retries a waiting lease; runtime close cancels the replacement and wakes unregister", async () => {
  const runtime = ManagedRuntime.make(
    makeGpuSchedulerLayer({ readVram: () => Effect.succeed(null) }),
  );
  const scheduler = await runtime.runPromise(GpuScheduler);
  const stages = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
  let probes = 0;
  let loads = 0;
  let reaped = 0;
  await runtime.runPromise(
    scheduler.register({
      id: "nemotron",
      vramMib: 3500,
      resolveVramMib: () =>
        Effect.gen(function* () {
          stages[probes++]?.resolve();
          return yield* Effect.never;
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              reaped++;
            }),
          ),
        ),
      load: () =>
        Effect.sync(() => {
          loads++;
        }),
      unload: () => Effect.void,
    }),
  );
  const ownerAbort = new AbortController();
  const first = Effect.runPromiseExit(scheduler.withLease("nemotron", Effect.void), {
    signal: ownerAbort.signal,
  });
  try {
    await stages[0].promise;
    // Exercise raw, caller-scoped acquire as well as withLease: scheduler shutdown must wake both.
    const waiter = Effect.runPromiseExit(Effect.scoped(scheduler.acquire("nemotron")));
    ownerAbort.abort();
    expect(Exit.isFailure(await first)).toBe(true);
    await stages[1].promise;
    const unregistered = Effect.runPromise(scheduler.unregister("nemotron"));
    await runtime.dispose();
    expect(Exit.isFailure(await waiter)).toBe(true);
    await unregistered;
    expect([probes, reaped, loads]).toEqual([2, 2, 0]);
  } finally {
    ownerAbort.abort();
    await runtime.dispose();
  }
});

test("a failed device probe does not admit a lease; the next request retries", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        let probes = 0;
        let loads = 0;
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          resolveVramMib: () => (++probes === 1 ? Effect.fail("probe failed") : Effect.succeed(0)),
          load: () =>
            Effect.sync(() => {
              loads++;
            }),
          unload: () => Effect.void,
        });
        expect(
          Exit.isFailure(yield* Effect.exit(scheduler.withLease("nemotron", Effect.void))),
        ).toBe(true);
        expect(loads).toBe(0);
        yield* scheduler.withLease("nemotron", Effect.void);
        expect([probes, loads]).toEqual([2, 1]);
      }),
    ),
  );
});

test("changing the device of a resident CPU slot does not bypass a live exclusive GPU lease", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        let device = "cpu";
        let loads = 0;
        let unloads = 0;
        const newProbe = yield* Deferred.make<void>();
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          vramConfigKey: () => device,
          resolveVramMib: () =>
            device === "cpu"
              ? Effect.succeed(0)
              : Deferred.succeed(newProbe, undefined).pipe(Effect.as(3500)),
          load: () =>
            Effect.sync(() => {
              loads++;
            }),
          unload: () =>
            Effect.sync(() => {
              unloads++;
            }),
        });
        yield* scheduler.register({
          id: "heavy_llm",
          vramMib: 6000,
          exclusive: true,
          load: () => Effect.void,
          unload: () => Effect.void,
        });
        yield* scheduler.withLease("nemotron", Effect.void);
        const entered = yield* Deferred.make<void>();
        const leave = yield* Deferred.make<void>();
        const heavy = yield* Effect.forkChild(
          scheduler.withLease(
            "heavy_llm",
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(leave))),
          ),
        );
        yield* Deferred.await(entered);
        device = "gpu";
        const lease = yield* Effect.forkChild(scheduler.withLease("nemotron", Effect.void));
        yield* Deferred.await(newProbe).pipe(Effect.timeout("1 second"));
        expect([loads, unloads]).toEqual([1, 1]);
        yield* Deferred.succeed(leave, undefined);
        yield* Fiber.join(heavy);
        yield* Fiber.join(lease);
        expect(loads).toBe(2);
      }),
    ),
  );
});

test("unregistering a probed slot waiting for VRAM cannot turn its pending request into an unguarded lease", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const scheduler = yield* makeGpuScheduler({ readVram: () => Effect.succeed(null) });
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let ran = false;
        yield* scheduler.register({
          id: "heavy_llm",
          vramMib: 6000,
          exclusive: true,
          load: () => Effect.void,
          unload: () => Effect.void,
        });
        yield* scheduler.register({
          id: "nemotron",
          vramMib: 3500,
          resolveVramMib: () =>
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(3500),
            ),
          load: () => Effect.void,
          unload: () => Effect.void,
        });
        const requestScope = yield* Effect.scope;
        const pending = yield* scheduler.withLease(
          "heavy_llm",
          Effect.gen(function* () {
            const request = yield* Effect.forkIn(
              scheduler.withLease(
                "nemotron",
                Effect.sync(() => {
                  ran = true;
                }),
              ),
              requestScope,
            );
            yield* Deferred.await(started);
            yield* Deferred.succeed(release, undefined);
            yield* scheduler.unregister("nemotron");
            return request;
          }),
        );
        expect(Exit.isFailure(yield* Fiber.await(pending))).toBe(true);
        expect(ran).toBe(false);
      }),
    ),
  );
});
