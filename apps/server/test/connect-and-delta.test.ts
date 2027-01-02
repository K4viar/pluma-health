import { afterEach, describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import {
  consumePairingTokenOutputSchema,
  createPairingTokenOutputSchema,
} from "@pluma/contracts/pairing-token";
import { DeltaJobSummarySchema, DeltaVaultStatusSchema } from "@pluma/contracts/vault-delta";
import { createNativeHttpFixture } from "../bun-test/native-http-helpers";
import { discoverServerEndpoints } from "../src/network-endpoints";
import { Hono } from "hono";
import { registerNativeRequestSecurity } from "../src/native-request-security";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
afterEach(async () => {
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.close()));
});

describe("one-time QR connect routes and multi-vault delta endpoints", () => {
  test("Tailscale HTTPS keeps external PDF import separate from direct local signing", async () => {
    const fixture = await createNativeHttpFixture();
    fixtures.push(fixture);
    const local = "http://127.0.0.1:8787";
    const remote = "https://clinica.example.ts.net:4433";
    const app = new Hono();
    const security = registerNativeRequestSecurity(app, {
      runtime: fixture.runtime,
      baseUrl: local,
      webOrigin: local,
      extraOrigins: [remote, "https://other.example.ts.net"],
      resolveClientIp: () => "127.0.0.1",
    });
    app.get("/qa-boundary", (c) =>
      c.json({
        local: security.isDirectLocalSigningClient(c),
        external: security.isExternalSigningClient(c),
        secure: security.secureCookie(c),
      }),
    );
    const inspect = (origin: string, headers: Record<string, string> = {}) =>
      app.request(origin + "/qa-boundary", {
        headers: { Host: new URL(origin).host, Origin: origin, ...headers },
      });
    expect(await (await inspect(local)).json()).toEqual({
      local: true,
      external: true,
      secure: false,
    });
    expect(await (await inspect(remote, { "X-Forwarded-For": "100.64.0.2" })).json()).toEqual({
      local: false,
      external: true,
      secure: true,
    });
    expect(await (await inspect(local, { "X-Forwarded-For": "100.64.0.2" })).json()).toEqual({
      local: false,
      external: false,
      secure: false,
    });
    expect(
      await (await inspect(remote, { Origin: "https://other.example.ts.net" })).json(),
    ).toEqual({ local: false, external: false, secure: true });
    expect((await inspect("https://unconfigured.example.ts.net")).status).toBe(403);
  });

  test("advertises secure Tailscale and LAN origins without publishing plaintext routes", () => {
    const discovered = discoverServerEndpoints({
      baseUrl: "https://clinica.example.ts.net",
      extraOrigins: ["https://clinica.local", "http://192.168.15.42:8787"],
    });

    expect(discovered.capabilities).toEqual({
      localOnly: false,
      tailscaleAccess: true,
      lanAccess: true,
    });
    expect(discovered.connectRoutes.map((route) => [route.provider, route.url])).toEqual([
      ["tailscale", "https://clinica.example.ts.net"],
      ["lan", "https://clinica.local"],
    ]);
    expect(discovered.authorizedHosts).not.toContain("192.168.15.42:8787");

    const tailscale = "https://clinica.example.ts.net:4433";
    const viaServe = discoverServerEndpoints({
      baseUrl: "http://127.0.0.1:8787",
      requestHost: new URL(tailscale).host,
      extraOrigins: [tailscale],
    });
    expect(viaServe.endpoints.find((endpoint) => endpoint.isDefault)?.httpBaseUrl).toBe(tailscale);
    expect(viaServe.connectRoutes.map((route) => route.url)).toEqual([tailscale]);
  });

  test("omits phone routes on a local-only host and consumes the manual token once", async () => {
    const fixture = await createNativeHttpFixture();
    fixtures.push(fixture);

    const envRes = await fixture.send("/api/environment", "GET", undefined, "");
    expect(envRes.status).toBe(200);
    const envPayload = Schema.decodeUnknownSync(PlumaEnvironmentResponseSchema)(
      await envRes.json(),
    );

    const createRes = await fixture.send("/api/pairing-tokens", "POST", {
      label: "Celular plantão",
      ttlMinutes: 10,
    });
    expect(createRes.status).toBe(201);
    const created = Schema.decodeUnknownSync(createPairingTokenOutputSchema)(
      await createRes.json(),
    );
    expect(created.connectRoutes).toBeUndefined();
    expect(created.environmentId).toBe(envPayload.environment.environmentId);

    const consumeRes = await fixture.send(
      "/api/pairing-tokens/consume",
      "POST",
      { token: created.token, deviceName: "Android plantão" },
      "",
    );
    expect(consumeRes.status).toBe(200);
    const consumed = Schema.decodeUnknownSync(consumePairingTokenOutputSchema)(
      await consumeRes.json(),
    );
    expect(consumed.ok).toBe(true);
  });

  test("exposes delta status, exports .plumadelta, and runs upload + preflight + discard", async () => {
    const fixture = await createNativeHttpFixture();
    fixtures.push(fixture);

    const statusRes = await fixture.send("/api/vault/deltas/status");
    expect(statusRes.status).toBe(200);
    const status = Schema.decodeUnknownSync(DeltaVaultStatusSchema)(await statusRes.json());
    expect(status.latestDeviceSeq).toBeGreaterThan(0);
    expect(
      status.devices.some((device) => device.isLocal && device.deviceId === status.deviceId),
    ).toBe(true);
    expect(status.pendingConflictStreamIds).toEqual([]);

    const exportRes = await fixture.send("/api/vault/deltas/export", "POST", {});
    expect(exportRes.status).toBe(200);
    const sha256 = exportRes.headers.get("X-Content-SHA256") ?? "";
    expect(sha256).toMatch(/^[a-f0-9]{64}$/u);
    const bytes = new Uint8Array(await exportRes.arrayBuffer());
    expect(bytes.byteLength).toBeGreaterThan(64);

    const uploadRes = await fetch(`${fixture.origin}/api/vault/deltas/uploads`, {
      method: "POST",
      headers: {
        Origin: fixture.origin,
        Cookie: fixture.cookie,
        "Content-Type": "application/octet-stream",
      },
      body: bytes,
    });
    expect(uploadRes.status).toBe(201);
    const uploaded = Schema.decodeUnknownSync(
      Schema.Struct({ uploadId: Schema.String, sizeBytes: Schema.Number, sha256: Schema.String }),
    )(await uploadRes.json());
    expect(uploaded.sha256).toBe(sha256);

    const preflightRes = await fixture.send("/api/vault/deltas/preflight", "POST", {
      uploadId: uploaded.uploadId,
      requestId: crypto.randomUUID(),
    });
    expect(preflightRes.status).toBe(202);
    const { jobId } = Schema.decodeUnknownSync(Schema.Struct({ jobId: Schema.String }))(
      await preflightRes.json(),
    );

    const jobOutputSchema = Schema.Struct({ job: DeltaJobSummarySchema });
    let job = Schema.decodeUnknownSync(jobOutputSchema)(
      await (await fixture.send(`/api/vault/deltas/jobs/${jobId}`)).json(),
    ).job;
    for (
      let attempt = 0;
      attempt < 30 && (job.status === "queued" || job.status === "running");
      attempt++
    ) {
      await Bun.sleep(100);
      job = Schema.decodeUnknownSync(jobOutputSchema)(
        await (await fixture.send(`/api/vault/deltas/jobs/${jobId}`)).json(),
      ).job;
    }
    expect(job.status).toBe("succeeded");
    expect(job.result?.type).toBe("delta-preflight");
    if (job.result?.type === "delta-preflight") {
      expect(job.result.sourceSha256).toBe(sha256);
      expect(job.result.duplicates).toBeGreaterThan(0);
    }

    const discardRes = await fixture.send("/api/vault/deltas/transient", "DELETE");
    expect(discardRes.status).toBe(200);
  });
});
