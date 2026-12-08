import { expect, test } from "bun:test";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { requireStagingAccess, stagingAccessConfig } from "../src/hosted-staging-access";

test("hosted staging requires explicit Cloudflare Access configuration", () => {
  expect(() => stagingAccessConfig({})).toThrow();
  expect(() =>
    stagingAccessConfig({
      PLUMA_ACCESS_TEAM: "evil.example.com",
      PLUMA_ACCESS_AUDIENCE: "a".repeat(64),
    }),
  ).toThrow();
  expect(
    stagingAccessConfig({
      PLUMA_ACCESS_TEAM: "synthetic-team",
      PLUMA_ACCESS_AUDIENCE: "a".repeat(64),
    }),
  ).toEqual({ issuer: "https://synthetic-team.cloudflareaccess.com", audience: "a".repeat(64) });
});
test("staging validates every request including upgrade before protected handlers", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [{ ...jwk, kid: "synthetic", alg: "RS256" }] });
  const config = stagingAccessConfig({
    PLUMA_ACCESS_TEAM: "synthetic-team",
    PLUMA_ACCESS_AUDIENCE: "a".repeat(64),
  });
  const app = new Hono();
  app.use("*", requireStagingAccess(config, keys));
  app.get("*", (c) => c.text("synthetic protected route"));
  const sign = (issuer = config.issuer, audience = config.audience, expiration = "5m") =>
    new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject("synthetic-user")
      .setIssuedAt()
      .setExpirationTime(expiration)
      .sign(privateKey);
  expect((await app.request("/api/vault/status")).status).toBe(403);
  expect(
    (
      await app.request("/ws", {
        headers: {
          Upgrade: "websocket",
          "CF-Access-Authenticated-User-Email": "fake@example.invalid",
        },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await app.request("/", {
        headers: { "Cf-Access-Jwt-Assertion": await sign("https://other.cloudflareaccess.com") },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await app.request("/", {
        headers: { "Cf-Access-Jwt-Assertion": await sign(config.issuer, "b".repeat(64)) },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await app.request("/", {
        headers: { "Cf-Access-Jwt-Assertion": await sign(config.issuer, config.audience, "-1m") },
      })
    ).status,
  ).toBe(403);
  expect(
    (await app.request("/", { headers: { "Cf-Access-Jwt-Assertion": await sign() } })).status,
  ).toBe(200);
});
