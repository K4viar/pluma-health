import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { makeTelemetryRelay } from "./telemetry-relay";
import { analyticsConfig, makeAnalytics } from "../apps/server/src/telemetry/analytics";

const time = Date.now();
const event = {
  event: "feature_used",
  uuid: randomUUID(),
  distinct_id: randomUUID(),
  timestamp: new Date(time).toISOString(),
  properties: {
    app_version: "0.1.0",
    platform: "linux",
    architecture: "x64",
    $process_person_profile: false,
    $geoip_disable: true,
    feature: "ocr",
    duration_ms: 50,
  },
};
const request = (body: unknown, path = "/batch/") =>
  new Request("https://relay.example.invalid" + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "PRIVATE_SENTINEL" },
    body: JSON.stringify(body),
  });
const body = (item: unknown) => ({ api_key: "pluma-relay-v1", batch: [item] });
test("relay strips transport credentials, rejects unknown clinical fields, and enforces quotas", async () => {
  const calls: { url: string; body: string; headers: Headers }[] = [];
  const send: typeof fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls.push({
        url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
        body: await new Response(init?.body).text(),
        headers: new Headers(init?.headers),
      });
      return new Response(null, { status: 200 });
    },
    { preconnect() {} },
  );
  const handler = makeTelemetryRelay({
    origin: "https://eu.i.posthog.com",
    token: "UPSTREAM_PRIVATE_TOKEN",
    send,
    now: () => time,
    limits: { dailyGlobal: 2, dailyInstallation: 1 },
  });
  expect(
    (
      await handler(
        request(
          body({ ...event, properties: { ...event.properties, prompt: "PRIVATE_SENTINEL" } }),
        ),
        "source",
      )
    ).status,
  ).toBe(400);
  expect((await handler(request(body({ ...event, event: "patient_view" })), "source")).status).toBe(
    400,
  );
  expect(
    (
      await handler(
        request(body({ ...event, timestamp: new Date(time - 4 * 86400000).toISOString() })),
        "source",
      )
    ).status,
  ).toBe(400);
  expect((await handler(request(body(event)), "source")).status).toBe(200);
  expect((await handler(request(body({ ...event, uuid: randomUUID() })), "source")).status).toBe(
    429,
  );
  expect(
    (
      await handler(
        request(body({ ...event, uuid: randomUUID(), distinct_id: randomUUID() })),
        "source",
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await handler(
        request(body({ ...event, uuid: randomUUID(), distinct_id: randomUUID() })),
        "source",
      )
    ).status,
  ).toBe(429);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.url).toBe("https://eu.i.posthog.com/batch/");
  expect(calls[0]?.body).toContain("UPSTREAM_PRIVATE_TOKEN");
  expect(calls[0]?.body).not.toContain("PRIVATE_SENTINEL");
  expect(calls[0]?.headers.has("x-forwarded-for")).toBe(false);
});
test("real analytics emitter interoperates with relay for AI, without a client project key", async () => {
  const upstream: typeof fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(url).toBe("https://us.i.posthog.com/i/v1/ai/events");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer UPSTREAM_PRIVATE_TOKEN");
      const raw: unknown = JSON.parse(await new Response(init?.body).text());
      const { Schema } = await import("effect");
      const decoded = Schema.decodeUnknownSync(
        Schema.Struct({
          batch: Schema.Array(Schema.Struct({ uuid: Schema.String, properties: Schema.Unknown })),
        }),
      )(raw);
      expect(JSON.stringify(decoded)).not.toContain("PRIVATE_SENTINEL");
      return Response.json({
        results: Object.fromEntries(decoded.batch.map((x) => [x.uuid, { result: "ok" }])),
        hidden: "PRIVATE_SENTINEL",
      });
    },
    { preconnect() {} },
  );
  const handler = makeTelemetryRelay({
    origin: "https://us.i.posthog.com",
    token: "UPSTREAM_PRIVATE_TOKEN",
    send: upstream,
  });
  const config = analyticsConfig({
    PLUMA_TELEMETRY_ENABLED: "true",
    PLUMA_TELEMETRY_RELAY_URL: "https://relay.example.invalid",
  });
  expect(config).toEqual({ host: "https://relay.example.invalid", token: "pluma-relay-v1" });
  const analytics = makeAnalytics(config, (url, init) => handler(new Request(url, init), "local"));
  try {
    analytics.update({ localDiagnostics: false, usage: false, performance: true, errors: false });
    Effect.runSync(
      analytics.record({
        event: "inference",
        role: "scribe",
        backend: "local",
        success: true,
        durationMs: 200,
        inputTokens: 5,
        outputTokens: 10,
      }),
    );
    await analytics.flush();
    expect(analytics.status().queued).toBe(0);
    expect(analytics.status().dropped).toBe(0);
  } finally {
    await analytics.close();
  }
});

test("persistent quota is shared across restart and monthly AI/product limits are independent", async () => {
  const { Database } = await import("bun:sqlite");
  const { makeRelayQuota, defaultRelayLimits } = await import("./telemetry-quota");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "pluma-quota-"));
  const file = join(directory, "quota.sqlite");
  const limits = {
    ...defaultRelayLimits,
    dailyGlobal: 20,
    monthlyAi: 2,
    monthlyProduct: 3,
    requestsPerAddress: 1,
  };
  const at = Date.parse("2026-12-06T00:00:00Z");
  try {
    const first = new Database(file);
    const a = makeRelayQuota(first, "quota-key", limits);
    expect(a.request("private-address", at)).toBe(true);
    expect(a.events("installation", true, 2, at)).toBe(true);
    expect(a.events("installation", false, 2, at)).toBe(true);
    first.close();
    const second = new Database(file);
    try {
      const b = makeRelayQuota(second, "quota-key", limits);
      expect(b.request("private-address", at)).toBe(false);
      expect(b.events("new-installation", true, 1, at)).toBe(false);
      expect(b.events("new-installation", false, 1, at)).toBe(true);
      expect(b.events("new-installation", false, 1, at + 86400000)).toBe(false);
      expect(b.request("private-address", at + 86400000)).toBe(true);
      expect(b.events("new-installation", true, 1, Date.parse("2027-01-01T00:00:00Z"))).toBe(true);
      expect(JSON.stringify(second.query("SELECT * FROM telemetry_quota").all())).not.toContain(
        "private-address",
      );
    } finally {
      second.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
