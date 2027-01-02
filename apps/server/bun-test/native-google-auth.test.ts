import { expect, test } from "bun:test";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { Hono } from "hono";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  googleLoginConfig,
  makeGoogleLoginFlow,
  registerNativeGoogleAuth,
} from "../src/native-google-auth";
import type { NativeRouteAccess } from "../src/native-route-access";

const unused = async (): Promise<never> => {
  throw new Error("unused");
};

const unusedAccess: NativeRouteAccess = {
  execute: unused,
  withVault: unused,
  syncProfiles: unused,
  actor: unused,
  authorizedSession: unused,
  requireAuthenticatedSession: unused,
};

const clientId = "synthetic.apps.googleusercontent.com";
const userId = randomUUID();
const config = {
  clientId,
  clientSecret: "SYNTHETIC_CLIENT_SECRET",
  bindings: { "123456789": userId },
};
const origin = "https://staging.plumahealth.com.br";
test("Google login config is disabled by default, requires HTTPS and explicit subject bindings", () => {
  expect(googleLoginConfig({}, origin)).toBeUndefined();
  const env = {
    PLUMA_GOOGLE_LOGIN_CLIENT_ID: clientId,
    PLUMA_GOOGLE_LOGIN_CLIENT_SECRET: config.clientSecret,
    PLUMA_GOOGLE_LOGIN_BINDINGS: JSON.stringify(config.bindings),
  };
  expect(googleLoginConfig(env, origin)).toEqual(config);
  expect(() => googleLoginConfig(env, "http://localhost:8787")).toThrow();
  expect(() =>
    googleLoginConfig(
      { ...env, PLUMA_GOOGLE_LOGIN_BINDINGS: JSON.stringify({ "email@example.invalid": userId }) },
      origin,
    ),
  ).toThrow();
});
test("Google code flow uses PKCE, browser-bound one-use state, signed nonce/audience and subject binding", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [{ ...jwk, kid: "synthetic", alg: "RS256" }] });
  let nonce = "",
    challenge = "",
    subject = "123456789",
    audience = clientId;
  let calls = 0;
  const send: typeof fetch = Object.assign(
    async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      calls++;
      expect(url).toBe("https://oauth2.googleapis.com/token");
      expect(init?.redirect).toBe("error");
      const body = new URLSearchParams(await new Response(init?.body).text());
      expect(body.get("redirect_uri")).toBe(origin + "/api/auth/google/callback");
      expect(
        createHash("sha256")
          .update(body.get("code_verifier") ?? "")
          .digest("base64url"),
      ).toBe(challenge);
      const token = await new SignJWT({ nonce })
        .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
        .setIssuer("https://accounts.google.com")
        .setAudience(audience)
        .setSubject(subject)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ id_token: token });
    },
    { preconnect() {} },
  );
  const flow = makeGoogleLoginFlow(config, origin, { send, keys });
  function begin() {
    const request = flow.begin(),
      url = new URL(request.url);
    expect(url.origin).toBe("https://accounts.google.com");
    nonce = url.searchParams.get("nonce") ?? "";
    challenge = url.searchParams.get("code_challenge") ?? "";
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("scope")).toBe("openid");
    expect(request.url).not.toContain(config.clientSecret);
    return request.state;
  }
  const state = begin();
  await expect(flow.finish(state, "x".repeat(43), "code")).rejects.toThrow();
  expect(calls).toBe(0);
  expect(await flow.finish(state, state, "code")).toBe(userId);
  await expect(flow.finish(state, state, "code")).rejects.toThrow();
  expect(calls).toBe(1);
  const other = begin();
  subject = "987654321";
  await expect(flow.finish(other, other, "code")).rejects.toThrow();
  subject = "123456789";
  const wrongAudience = begin();
  audience = "another.apps.googleusercontent.com";
  await expect(flow.finish(wrongAudience, wrongAudience, "code")).rejects.toThrow();
  audience = clientId;
  const wrongNonce = begin();
  nonce = "not-the-issued-nonce";
  await expect(flow.finish(wrongNonce, wrongNonce, "code")).rejects.toThrow();
});

test("Google system-browser handoff enforces PKCE verifier, one-time start token, CSRF isolation, and sets session cookie only on exchange", async () => {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [{ ...jwk, kid: "synthetic", alg: "RS256" }] });
  let expectedNonce = "";
  const currentNow = Date.now();
  const send: typeof fetch = Object.assign(
    async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const body = new URLSearchParams(await new Response(init?.body).text());
      expect(body.get("redirect_uri")).toBe(origin + "/api/auth/google/callback");
      const token = await new SignJWT({ nonce: expectedNonce })
        .setProtectedHeader({ alg: "RS256", kid: "synthetic" })
        .setIssuer("https://accounts.google.com")
        .setAudience(clientId)
        .setSubject("123456789")
        .setIssuedAt(Math.floor(currentNow / 1000))
        .setExpirationTime(Math.floor(currentNow / 1000) + 300)
        .sign(privateKey);
      return Response.json({ id_token: token });
    },
    { preconnect() {} },
  );

  const flow = makeGoogleLoginFlow(config, origin, { send, keys, now: () => currentNow });
  const verifier = randomBytes(32).toString("base64url");
  const wrongVerifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");

  const started = flow.beginHandoff(challenge, "desktop");
  const token = /\/handoff\/([A-Za-z0-9_-]{43})\/start$/u.exec(started.authorizeUrl)?.[1];
  expect(token).toBeTruthy();

  expect(() => flow.exchangeHandoff(started.handoffId, wrongVerifier)).toThrow();
  expect(flow.exchangeHandoff(started.handoffId, verifier)).toEqual({ status: "pending" });

  const oidc = flow.startHandoff(token);
  expect(oidc).not.toBeNull();
  expect(flow.startHandoff(token)).toBeNull();
  expectedNonce = new URL(oidc!.url).searchParams.get("nonce") ?? "";

  // A CSRF callback with mismatched browser cookie must not consume or fail the handoff.
  await expect(flow.finishInternal(oidc!.state, "x".repeat(43), "code")).rejects.toThrow();
  expect(flow.exchangeHandoff(started.handoffId, verifier)).toEqual({ status: "pending" });

  const completed = await flow.finishInternal(oidc!.state, oidc!.state, "code");
  expect(completed).toEqual({ userId, handoffId: started.handoffId });
  expect(flow.markHandoffReady(started.handoffId, userId)).not.toBeNull();

  expect(() => flow.exchangeHandoff(started.handoffId, wrongVerifier)).toThrow();
  expect(flow.exchangeHandoff(started.handoffId, verifier)).toEqual({
    status: "authenticated",
    userId,
  });
  expect(() => flow.exchangeHandoff(started.handoffId, verifier)).toThrow();

  // Cancellation removes pending handoff and rejects later start.
  const cancelled = flow.beginHandoff(challenge, "android");
  const cancelledToken = /\/handoff\/([A-Za-z0-9_-]{43})\/start$/u.exec(
    cancelled.authorizeUrl,
  )?.[1];
  flow.cancelHandoff(cancelled.handoffId, wrongVerifier);
  expect(flow.exchangeHandoff(cancelled.handoffId, verifier)).toEqual({ status: "pending" });
  flow.cancelHandoff(cancelled.handoffId, verifier);
  expect(flow.startHandoff(cancelledToken)).toBeNull();
  expect(() => flow.exchangeHandoff(cancelled.handoffId, verifier)).toThrow();

  // Denied authorization with matching browser cookie marks the handoff failed.
  const denied = flow.beginHandoff(challenge, "android");
  const deniedToken = /\/handoff\/([A-Za-z0-9_-]{43})\/start$/u.exec(denied.authorizeUrl)?.[1];
  const deniedOidc = flow.startHandoff(deniedToken)!;
  await expect(
    flow.finishInternal(deniedOidc.state, deniedOidc.state, undefined),
  ).rejects.toThrow();
  expect(flow.exchangeHandoff(denied.handoffId, verifier)).toEqual({ status: "failed" });

  expect(() =>
    registerNativeGoogleAuth(
      new Hono(),
      config,
      "http://127.0.0.1:8787",
      unusedAccess,
      () => "127.0.0.1",
    ),
  ).toThrow();
});
