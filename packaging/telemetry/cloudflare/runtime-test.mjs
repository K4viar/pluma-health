import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve as resolvePath, join } from "node:path";
import { randomUUID } from "node:crypto";
import { Miniflare, Response } from "miniflare";

const base = ".cloudflare/output/v1/workers/default";
const config = JSON.parse(readFileSync(base + "/worker.config.json", "utf8"));
config.env.UPSTREAM_TOKEN = { type: "text", value: "fake-test-project-token" };
config.manifest = {
  mainModule: "index.js",
  modulesRoot: resolvePath(base + "/bundle"),
  modules: {
    "index.js": { type: "esm", contents: readFileSync(base + "/bundle/index.js", "utf8") },
  },
};
const directory = mkdtempSync(join(tmpdir(), "pluma-worker-test-"));
const requests = [];
let upstreamStatus = 200;
let slow = false;
let release;
let entered;
const gate = () =>
  new Promise((resolve) => {
    release = resolve;
  });
let pending = gate();
const mfOptions = {
  resourcePersistencePath: directory,
  telemetry: { enabled: false },
  workers: [
    {
      config,
      dev: {
        outboundService: {
          type: "fetcher",
          handler: async (req) => {
            assert.equal(new URL(req.url).origin, "https://us.i.posthog.com");
            const body = await req.json();
            requests.push({
              path: new URL(req.url).pathname,
              body,
              headers: Object.fromEntries(req.headers),
            });
            entered?.();
            if (slow) await pending;
            if (upstreamStatus === 302)
              return new Response(null, {
                status: 302,
                headers: { location: "https://example.invalid/" },
              });
            if (upstreamStatus !== 200) return new Response(null, { status: upstreamStatus });
            if (new URL(req.url).pathname === "/i/v1/ai/events")
              return Response.json({
                results: Object.fromEntries(body.batch.map((e) => [e.uuid, { result: "ok" }])),
              });
            return new Response(null, { status: 200 });
          },
        },
      },
    },
  ],
};
let mf = new Miniflare(mfOptions);
const install = randomUUID();
const normal = (distinct_id = install) => ({
  event: "feature_used",
  uuid: randomUUID(),
  distinct_id,
  timestamp: new Date().toISOString(),
  properties: {
    app_version: "0.0.0-alpha.0",
    platform: "linux",
    architecture: "x64",
    $process_person_profile: false,
    $geoip_disable: true,
    feature: "ocr",
  },
});
const post = (batch, path = "/batch/") =>
  mf.dispatchFetch("https://relay.example.invalid" + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "CF-Connecting-IP": "192.0.2.42",
      "x-private": "must-not-forward",
    },
    body: JSON.stringify(
      path === "/batch/"
        ? { api_key: "pluma-relay-v1", batch }
        : { created_at: new Date().toISOString(), batch },
    ),
  });
const requestQuota = async (
  path,
  body,
  headers = { "content-type": "application/json" },
  method = "POST",
) => {
  const ns = await mf.getDurableObjectNamespace("QUOTA");
  return ns.get(ns.idFromName("global-v1")).fetch("https://quota.internal" + path, {
    method,
    headers,
    body: method === "GET" ? undefined : body,
  });
};
try {
  assert.equal((await mf.dispatchFetch("https://relay.example.invalid/healthz")).status, 204);
  assert.equal(
    (await post([{ ...normal(), properties: { ...normal().properties, prompt: "private" } }]))
      .status,
    400,
  );
  assert.equal((await post([normal()])).status, 200);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.api_key, "fake-test-project-token");
  assert.equal(requests[0].headers["x-private"], undefined);
  assert.equal(requests[0].headers["cf-connecting-ip"], undefined);
  assert.equal((await requestQuota("/request", "{")).status, 400);
  assert.equal(
    (await requestQuota("/request", JSON.stringify({ subject: "x".repeat(600) }))).status,
    413,
  );
  assert.equal((await requestQuota("/request", "{}", {})).status, 415);
  assert.equal((await requestQuota("/request", undefined, {}, "GET")).status, 404);
  const ai = normal();
  ai.event = "$ai_generation";
  delete ai.properties.feature;
  Object.assign(ai.properties, {
    $ai_trace_id: randomUUID(),
    $ai_span_id: randomUUID(),
    $ai_session_id: null,
    $ai_span_name: "pluma.inference",
    $ai_latency: 10,
    duration_ms: 10,
    role: "scribe",
    backend: "local",
    $ai_input_tokens: 20,
    $ai_output_tokens: 10,
  });
  ai.options = { process_person_profile: false };
  const aiResponse = await post([ai], "/i/v1/ai/events");
  assert.equal(aiResponse.status, 200);
  assert.equal((await aiResponse.json()).results[ai.uuid].result, "ok");
  upstreamStatus = 302;
  assert.equal((await post([normal()])).status, 502);
  upstreamStatus = 200;

  // Hold all upstream requests until the isolate's 16 slots are exhausted.
  slow = true;
  let count = 0;
  const ready = new Promise((resolve) => {
    entered = () => {
      if (++count === 16) resolve();
    };
  });
  const jobs = Array.from({ length: 16 }, () => post([normal()]));
  await Promise.race([
    ready,
    new Promise((_, reject) => setTimeout(() => reject(Error("admission did not fill")), 3000)),
  ]);
  assert.equal((await post([normal()])).status, 429);
  slow = false;
  release();
  assert((await Promise.all(jobs)).every((r) => r.status === 200));
  assert.equal((await post([normal()])).status, 200);

  // 51 concurrent 20-event reservations for a fresh installation: exactly 50 succeed.
  const limited = randomUUID();
  const reservation = () =>
    requestQuota("/events", JSON.stringify({ subject: limited, ai: false, amount: 20 }));
  const statuses = (await Promise.all(Array.from({ length: 51 }, reservation))).map(
    (r) => r.status,
  );
  assert.equal(statuses.filter((s) => s === 204).length, 50);
  assert.equal(statuses.filter((s) => s === 429).length, 1);
  const failingInstall = randomUUID();
  const charge = () =>
    requestQuota("/events", JSON.stringify({ subject: failingInstall, ai: false, amount: 20 }));
  const nearCap = (await Promise.all(Array.from({ length: 49 }, charge))).map((r) => r.status);
  assert(nearCap.every((status) => status === 204));
  upstreamStatus = 503;
  assert.equal((await post(Array.from({ length: 20 }, () => normal(failingInstall)))).status, 502);
  upstreamStatus = 200;
  assert.equal((await post([normal(failingInstall)])).status, 429);
  await mf.dispose();
  mf = new Miniflare(mfOptions);
  assert.equal((await reservation()).status, 429);
  assert.equal((await post([normal(randomUUID())])).status, 200);
  console.log(
    "Cloudflare runtime: Worker/DO, validation, privacy, redirect handling, admission, atomic reservations and restart persistence passed.",
  );
} finally {
  slow = false;
  release?.();
  await mf.dispose();
  rmSync(directory, { recursive: true, force: true });
}
