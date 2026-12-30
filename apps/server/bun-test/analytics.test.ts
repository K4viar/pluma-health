import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { analyticsConfig, makeAnalytics } from "../src/telemetry/analytics";

const env = {
  PLUMA_TELEMETRY_ENABLED: "true",
  PLUMA_POSTHOG_HOST: "https://example.invalid",
  PLUMA_POSTHOG_TOKEN: "test-token",
};

test("analytics configuration is optional and rejects insecure destinations", () => {
  expect(analyticsConfig({})).toBeUndefined();
  expect(analyticsConfig({ ...env, PLUMA_TELEMETRY_ENABLED: "false" })).toBeUndefined();
  expect(analyticsConfig({ ...env, PLUMA_POSTHOG_HOST: "http://example.invalid" })).toBeUndefined();
  expect(analyticsConfig(env)).toEqual({ host: "https://example.invalid", token: "test-token" });
});

test("disabled analytics makes no network requests", async () => {
  let calls = 0;
  const analytics = makeAnalytics(undefined, async () => {
    calls++;
    return new Response();
  });
  Effect.runSync(analytics.record({ event: "app_started", durationMs: 1 }));
  await analytics.close();
  expect(calls).toBe(0);
});

test("batch delivery strips unexpected fields and serializes concurrent flushes", async () => {
  const requests: string[] = [];
  const analytics = makeAnalytics(analyticsConfig(env), async (url, init) => {
    expect(url).toBe("https://example.invalid/batch/");
    expect(init?.redirect).toBe("error");
    requests.push(await new Response(init?.body).text());
    return new Response();
  });
  try {
    const event = {
      event: "app_started" as const,
      durationMs: 123.4,
      patient: "SYNTHETIC_PRIVATE_SENTINEL",
    };
    Effect.runSync(analytics.record(event));
    await Promise.all([analytics.flush(), analytics.flush()]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain("SYNTHETIC_PRIVATE_SENTINEL");
    expect(JSON.parse(requests[0]!).batch[0]).toMatchObject({
      event: "app_started",
      properties: { duration_ms: 123, $process_person_profile: false, $geoip_disable: true },
    });
  } finally {
    await analytics.close();
  }
});

test("network failure is nonfatal and backs off", async () => {
  let calls = 0;
  const analytics = makeAnalytics(analyticsConfig(env), async () => {
    calls++;
    throw new Error("offline");
  });
  Effect.runSync(analytics.record({ event: "app_start_failed" }));
  await analytics.flush();
  await analytics.flush();
  await analytics.close();
  expect(calls).toBe(1);
});

test("OTLP exports only explicit observations and revocation stops delivery", async () => {
  const { makeOtlpSink } = await import("../src/telemetry/otlp");
  const calls: { url: string; body: string }[] = [];
  const sink = makeOtlpSink(
    { PLUMA_OTLP_ENDPOINT: "https://example.invalid" },
    async (url, init) => {
      calls.push({
        url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
        body: await new Response(init?.body).text(),
      });
      return new Response("{}");
    },
  )!;
  for (let i = 0; i < 10; i++) sink.record("ocr", 12, i !== 0, true);
  await Bun.sleep(150);
  await sink.close();
  expect(calls.some((x) => x.url.endsWith("/v1/metrics"))).toBe(true);
  expect(calls.some((x) => x.url.endsWith("/v1/traces"))).toBe(true);
  expect(calls.some((x) => x.url.endsWith("/v1/logs"))).toBe(true);
  expect(JSON.stringify(calls)).toContain("pluma.operation");
  const next = makeOtlpSink({ PLUMA_OTLP_ENDPOINT: "https://example.invalid" }, async () => {
    throw new Error("revoked network must not run");
  })!;
  next.record("ocr", 12, false, true);
  next.revoke();
  await next.close();
});

test("sharing categories are independently enforced and local diagnostics can be cleared", async () => {
  const requests: string[] = [];
  const analytics = makeAnalytics(analyticsConfig(env), async (_url, init) => {
    requests.push(await new Response(init.body).text());
    return new Response();
  });
  try {
    analytics.update({ localDiagnostics: true, usage: false, performance: false, errors: true });
    Effect.runSync(analytics.record({ event: "app_started", durationMs: 15 }));
    Effect.runSync(
      analytics.record({
        event: "inference",
        role: "scribe",
        backend: "local",
        durationMs: 40,
        success: false,
        inputTokens: 25,
      }),
    );
    await analytics.flush();
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]!).batch.map((x: { event: string }) => x.event)).toEqual([
      "operation_failed",
    ]);
    expect(requests[0]).not.toContain("input_tokens");
    expect(analytics.status().operations).toHaveLength(2);
    analytics.update({ localDiagnostics: false, usage: true, performance: false, errors: false });
    Effect.runSync(analytics.record({ event: "app_started", durationMs: 22 }));
    expect(analytics.status().queued).toBe(1);
    analytics.update({ localDiagnostics: false, usage: false, performance: false, errors: false });
    expect(analytics.status().queued).toBe(0);
    expect(analytics.status().operations).toEqual([]);
    expect(analytics.status().resources).toBeNull();
    await analytics.flush();
    expect(requests).toHaveLength(1);
  } finally {
    await analytics.close();
  }
});

test("installation identity and consent persist across restarts", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { loadTelemetryPreferences } = await import("../src/telemetry/preferences");
  const path = mkdtempSync(join(tmpdir(), "pluma-telemetry-"));
  try {
    const first = loadTelemetryPreferences(path, false);
    expect(first.get().usage).toBe(false);
    first.save({ ...first.get(), usage: true });
    const second = loadTelemetryPreferences(path, false);
    expect(second.id).toBe(first.id);
    expect(second.get().usage).toBe(true);
    writeFileSync(join(path, "telemetry.json"), "{invalid");
    expect(loadTelemetryPreferences(path, true).get().usage).toBe(false);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("resource monitor reports only registered live child categories", async () => {
  const { makeProcessMonitor } = await import("../src/telemetry/processes");
  const monitor = makeProcessMonitor();
  const child = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  try {
    monitor.track("ocr", child);
    const values = await monitor.refresh();
    expect(values[0]?.component).toBe("ocr");
    expect(values[0]?.processCount).toBe(1);
    expect(values[0]?.rssBytes).toBeGreaterThan(0);
    expect(values[0]).not.toHaveProperty("pid");
  } finally {
    child.kill();
    await child.exited;
  }
  expect(await monitor.refresh()).toEqual([]);
}, 20_000);

test("AI observations use the dedicated PostHog endpoint and contain no clinical payload", async () => {
  const calls: { url: string; body: string; headers: Headers }[] = [];
  const analytics = makeAnalytics(analyticsConfig(env), async (url, init) => {
    const body = await new Response(init.body).text();
    calls.push({ url, body, headers: new Headers(init.headers) });
    const batch = Schema.decodeUnknownSync(
      Schema.Struct({ batch: Schema.Array(Schema.Struct({ uuid: Schema.String })) }),
    )(JSON.parse(body)).batch;
    return Response.json({
      results: Object.fromEntries(batch.map((x) => [x.uuid, { result: "ok" }])),
    });
  });
  try {
    analytics.update({ localDiagnostics: true, usage: false, performance: true, errors: false });
    const event = {
      event: "inference" as const,
      role: "scribe" as const,
      backend: "local" as const,
      durationMs: 1000,
      success: true,
      inputTokens: 8,
      outputTokens: 12,
      prompt: "PRIVATE_SENTINEL",
    };
    Effect.runSync(analytics.record(event));
    await analytics.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://example.invalid/i/v1/ai/events");
    expect(calls[0]?.headers.get("PostHog-Attempt")).toBe("1");
    const captured = JSON.parse(calls[0]!.body).batch[0];
    expect(captured).toMatchObject({
      event: "$ai_generation",
      options: { process_person_profile: false },
      properties: {
        $ai_latency: 1,
        $ai_input_tokens: 8,
        $ai_output_tokens: 12,
        role: "scribe",
        backend: "local",
      },
    });
    expect(captured.properties).not.toHaveProperty("$ai_is_error");
    expect(captured.properties).not.toHaveProperty("$ai_input");
    expect(calls[0]?.body).not.toContain("PRIVATE_SENTINEL");
    expect(analytics.status().queued).toBe(0);
  } finally {
    await analytics.close();
  }
});

test("unchanged local peaks do not rewrite history; failed and new-day writes still persist", async () => {
  const { mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } =
    await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { makeTelemetryHistory } = await import("../src/telemetry/history");
  const root = mkdtempSync(join(tmpdir(), "pluma-history-peaks-"));
  const directory = join(root, "diagnostics");
  const file = join(directory, "history-v1.json");
  try {
    let date = new Date("2026-12-01T12:00:00Z");
    writeFileSync(directory, "not a directory");
    const history = makeTelemetryHistory(directory, true, () => date);
    history.sample(100, 80);
    history.flush();
    expect(history.writable()).toBe(false);
    rmSync(directory);
    history.sample(90, 60);
    history.flush();
    expect(history.writable()).toBe(true);

    // Use an explicit old mtime, independent of filesystem clock resolution.
    const marker = new Date("2000-01-01T00:00:00Z");
    utimesSync(file, marker, marker);
    for (let i = 0; i < 90; i++) {
      history.sample(100, 70);
      history.flush();
    }
    expect(statSync(file).mtimeMs).toBe(marker.getTime());
    history.sample(95, 81);
    history.flush();
    expect(JSON.parse(readFileSync(file, "utf8"))[0]).toMatchObject({
      peakRssBytes: 100,
      peakCpuPercent: 81,
    });
    date = new Date("2026-12-02T00:00:00Z");
    history.sample(0, 0);
    history.flush();
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(2);
    date = new Date("2027-01-01T00:00:00Z");
    history.flush();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local history survives restart, expires at 30 days and is cleared on opt-out", async () => {
  const { mkdtempSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { makeTelemetryHistory } = await import("../src/telemetry/history");
  const path = mkdtempSync(join(tmpdir(), "pluma-history-"));
  try {
    let date = new Date("2026-10-01T10:00:00Z");
    const history = makeTelemetryHistory(path, true, () => date);
    history.record("ocr", 50, true);
    history.record("ocr", 70, false);
    history.sample(100, 10);
    history.sample(90, 20);
    history.flush();
    const restarted = makeTelemetryHistory(path, true, () => date);
    expect(restarted.status()).toEqual([
      {
        day: "2026-10-01",
        operations: [{ feature: "ocr", count: 2, failures: 1, totalMs: 120 }],
        peakRssBytes: 100,
        peakCpuPercent: 20,
      },
    ]);
    date = new Date("2026-10-30T23:59:00Z");
    expect(restarted.status()).toHaveLength(1);
    date = new Date("2026-10-31T00:00:00Z");
    expect(restarted.status()).toEqual([]);
    restarted.record("startup", 10, true);
    restarted.flush();
    const analytics = makeAnalytics(undefined, fetch, undefined, undefined, undefined, restarted);
    try {
      expect(analytics.status().history).toHaveLength(1);
      analytics.update({
        localDiagnostics: false,
        usage: false,
        performance: false,
        errors: false,
      });
      expect(analytics.status().history).toEqual([]);
      expect(existsSync(join(path, "history-v1.json"))).toBe(false);
    } finally {
      await analytics.close();
    }
    expect(makeTelemetryHistory(path, false, () => date).status()).toEqual([]);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});

test("process ancestry attributes nested roots once and GPU memory is numeric only", async () => {
  const { parseProcessTable, attributeProcesses, parseGpuProcesses } =
    await import("../src/telemetry/processes");
  const rows = parseProcessTable(
    "1 0 20 00:00:01\n10 1 100 00:01:02\n11 10 300 1-00:01:02\n12 11 400 00:01.20\n20 10 500 01:00\n30 1 800 00:02\ninvalid row",
  );
  expect(rows[2]?.cpuSeconds).toBe(86462);
  expect(rows[3]?.cpuSeconds).toBe(1.2);
  expect([
    ...attributeProcesses(
      rows,
      new Map([
        [10, "strata"],
        [20, "ocr"],
      ]),
    ),
  ]).toEqual([
    [10, "strata"],
    [11, "strata"],
    [12, "strata"],
    [20, "ocr"],
  ]);
  expect([...parseGpuProcesses("10, 20\n10, 30\n11, N/A\n30, 200\nno, no")]).toEqual([
    [10, 50],
    [30, 200],
  ]);
});

test("monitor emits only a categorized nonzero exit without exposing stderr", async () => {
  const { makeProcessMonitor } = await import("../src/telemetry/processes");
  const monitor = makeProcessMonitor();
  let calls = 0;
  monitor.setExitObserver(() => {
    calls++;
  });
  const child = Bun.spawn(
    [process.execPath, "-e", "process.stderr.write('PRIVATE_SENTINEL');process.exit(7)"],
    { stdout: "ignore", stderr: "ignore" },
  );
  monitor.track("ocr", child);
  await child.exited;
  await Promise.resolve();
  expect(calls).toBe(1);
  expect(await monitor.refresh()).toEqual([]);
});

test("unknown or corrupt persisted preferences fail closed even with environment opt-in", async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { randomUUID } = await import("node:crypto");
  const { loadTelemetryPreferences } = await import("../src/telemetry/preferences");
  const directory = mkdtempSync(join(tmpdir(), "pluma-preferences-"));
  try {
    const id = randomUUID();
    writeFileSync(
      join(directory, "telemetry.json"),
      JSON.stringify({
        id,
        preferences: {
          localDiagnostics: true,
          usage: true,
          performance: true,
          errors: true,
          publicStatistics: true,
        },
      }),
    );
    const state = loadTelemetryPreferences(directory, true);
    expect(state.get()).toEqual({
      localDiagnostics: true,
      usage: false,
      performance: false,
      errors: false,
    });
    expect(state.id).not.toBe(id);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("unclean shutdown marker records only a previous dead process and clean shutdown removes it", async () => {
  const { mkdtempSync, rmSync, existsSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { makeSessionMarker } = await import("../src/telemetry/session");
  const directory = mkdtempSync(join(tmpdir(), "pluma-session-"));
  try {
    const first = makeSessionMarker(directory);
    expect(first.start()).toBe(false);
    expect(makeSessionMarker(directory).start()).toBe(false);
    const recovered = makeSessionMarker(directory, () => false);
    expect(recovered.start()).toBe(true);
    first.stop();
    expect(existsSync(join(directory, "running-v1.json"))).toBe(true);
    recovered.stop();
    expect(existsSync(join(directory, "running-v1.json"))).toBe(false);
    const clean = makeSessionMarker(directory);
    expect(clean.start()).toBe(false);
    clean.stop();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
