import { expect, test } from "bun:test";
import {
  constants,
  createHash,
  createPrivateKey,
  privateEncrypt,
  X509Certificate,
} from "node:crypto";
import { BirdIdSigningAttempt, type BirdIdConfig } from "../src/birdid";
import { finishRemotePades } from "../src/remote-signing";
import fixture from "./fixtures/synthetic-pades.json";
const cert = new X509Certificate(Buffer.from(fixture.leaf, "base64"));
const key = createPrivateKey({
  key: Buffer.from(fixture.testPrivateKey, "base64"),
  format: "der",
  type: "pkcs8",
});
const trust = {
  roots: [Buffer.from(fixture.root, "base64")],
  intermediates: [],
  crls: [Buffer.from(fixture.fresh, "base64")],
};
const cpf = "12345678909";
function mock(scope = "single_signature") {
  let challenge = "",
    exchanges = 0,
    signs = 0;
  const config: BirdIdConfig = {
    clientId: "fixture",
    clientSecret: "synthetic-only",
    callbackUri: "https://example.invalid/callback",
    fetcher: async (url, init) => {
      expect(url.origin).toBe("https://api.birdid.com.br");
      expect(init.redirect).toBe("error");
      if (url.pathname.endsWith("/token")) {
        exchanges++;
        if (typeof init.body !== "string") throw new Error("Expected JSON request body");
        const body = JSON.parse(init.body);
        expect(createHash("sha256").update(body.code_verifier).digest("base64url")).toBe(challenge);
        expect(body.code).toBe("synthetic-code");
        return Response.json({
          access_token: "fixture-token",
          token_type: "Bearer",
          authorized_identification_type: "CPF",
          authorized_identification: cpf,
          expires_in: 300,
          scope,
        });
      }
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture-token");
      if (url.pathname.endsWith("/certificate-discovery"))
        return Response.json({
          status: "S",
          certificates: [{ alias: "fixture", certificate: cert.toString() }],
        });
      signs++;
      if (typeof init.body !== "string") throw new Error("Expected JSON request body");
      const body = JSON.parse(init.body);
      expect(body.hashes).toHaveLength(1);
      expect(init.body).not.toContain("SYNTHETIC PDF");
      const hash = body.hashes[0];
      expect(hash.hash).toMatch(/^[0-9a-f]{64}$/u);
      expect(hash.signature_format).toBe("RAW");
      const digestInfo = Buffer.concat([
        Buffer.from("3031300d060960864801650304020105000420", "hex"),
        Buffer.from(hash.hash, "hex"),
      ]);
      return Response.json({
        certificate_alias: "fixture",
        signatures: [
          {
            id: hash.id,
            raw_signature: privateEncrypt(
              { key, padding: constants.RSA_PKCS1_PADDING },
              digestInfo,
            ).toString("base64"),
          },
        ],
      });
    },
  };
  return {
    config,
    setChallenge: (value: string) => {
      challenge = value;
    },
    counts: () => ({ exchanges, signs }),
  };
}
test("Bird ID binds state and PKCE and accepts only one signature per authorization", async () => {
  const m = mock(),
    attempt = new BirdIdSigningAttempt(m.config, cpf);
  const auth = await attempt.beginAuthorization();
  if (auth.kind !== "redirect") throw new Error("Expected redirect");
  const url = new URL(auth.authorizationUrl);
  expect(url.href).not.toContain("synthetic-only");
  expect(url.searchParams.get("scope")).toBe("single_signature");
  m.setChallenge(url.searchParams.get("code_challenge")!);
  const credential = url.searchParams.get("state") + ".synthetic-code";
  expect(
    (await finishRemotePades(attempt, credential, Buffer.from("SYNTHETIC PDF"), cpf, trust)).cms
      .length,
  ).toBeGreaterThan(0);
  await expect(
    finishRemotePades(attempt, credential, Buffer.from("SYNTHETIC PDF 2"), cpf, trust),
  ).rejects.toThrow();
  expect(m.counts()).toEqual({ exchanges: 1, signs: 1 });
});
test("Bird ID rejects mismatched state before exchanging code and refuses broader scope", async () => {
  const m = mock("signature_session");
  const attempt = new BirdIdSigningAttempt(m.config, cpf);
  const auth = await attempt.beginAuthorization();
  if (auth.kind !== "redirect") throw new Error("Expected redirect");
  const url = new URL(auth.authorizationUrl);
  expect(url.searchParams.get("scope")).toBe("single_signature");
  await expect(
    finishRemotePades(
      attempt,
      "x".repeat(43) + ".synthetic-code",
      Buffer.from("SYNTHETIC PDF"),
      cpf,
      trust,
    ),
  ).rejects.toThrow();
  expect(m.counts()).toEqual({ exchanges: 0, signs: 0 });
  const next = new BirdIdSigningAttempt(m.config, cpf);
  const second = await next.beginAuthorization();
  if (second.kind !== "redirect") throw new Error("Expected redirect");
  const secondUrl = new URL(second.authorizationUrl);
  m.setChallenge(secondUrl.searchParams.get("code_challenge")!);
  await expect(
    finishRemotePades(
      next,
      secondUrl.searchParams.get("state") + ".synthetic-code",
      Buffer.from("SYNTHETIC PDF"),
      cpf,
      trust,
    ),
  ).rejects.toThrow();
  expect(m.counts()).toEqual({ exchanges: 1, signs: 0 });
});

test("SafeID uses form token exchange, authorized certificate and Base64 RAW digest", async () => {
  let challenge = "",
    calls = 0;
  const attempt = new BirdIdSigningAttempt(
    {
      provider: "safeid",
      clientId: "fixture",
      clientSecret: "synthetic-only",
      callbackUri: "https://example.invalid/callback",
      fetcher: async (url, init) => {
        calls++;
        expect(url.origin).toBe("https://pscsafeweb.safewebpss.com.br");
        expect(init.redirect).toBe("error");
        if (url.pathname.endsWith("/token")) {
          expect(new Headers(init.headers).get("content-type")).toBe(
            "application/x-www-form-urlencoded",
          );
          if (typeof init.body !== "string") throw new Error("Expected form body");
          const params = new URLSearchParams(init.body);
          expect(
            createHash("sha256").update(params.get("code_verifier")!).digest("base64url"),
          ).toBe(challenge);
          expect(params.get("code")).toBe("synthetic-code");
          expect(params.has("lifetime")).toBe(false);
          return Response.json({
            access_token: "fixture-token",
            token_type: "Bearer",
            authorized_identification_type: "CPF",
            authorized_identification: cpf,
            expires_in: 300,
          });
        }
        if (url.pathname.endsWith("/certificate-discovery")) {
          expect(new Headers(init.headers).get("from_authorization")).toBe("true");
          return Response.json({
            status: "S",
            certificates: [{ alias: "fixture", certificate: cert.raw.toString("base64") }],
          });
        }
        if (typeof init.body !== "string") throw new Error("Expected JSON body");
        const hash = JSON.parse(init.body).hashes[0];
        expect(hash.hash).toMatch(/^[A-Za-z0-9+/]{43}=$/u);
        const digestInfo = Buffer.concat([
          Buffer.from("3031300d060960864801650304020105000420", "hex"),
          Buffer.from(hash.hash, "base64"),
        ]);
        return Response.json({
          certificate_alias: "fixture",
          signatures: [
            {
              id: hash.id,
              raw_signature: privateEncrypt(
                { key, padding: constants.RSA_PKCS1_PADDING },
                digestInfo,
              ).toString("base64"),
            },
          ],
        });
      },
    },
    cpf,
  );
  const auth = await attempt.beginAuthorization();
  if (auth.kind !== "redirect") throw new Error("Expected redirect");
  const url = new URL(auth.authorizationUrl);
  challenge = url.searchParams.get("code_challenge")!;
  expect(url.searchParams.get("scope")).toBe("single_signature");
  const signed = await finishRemotePades(
    attempt,
    url.searchParams.get("state") + ".synthetic-code",
    Buffer.from("SYNTHETIC PDF"),
    cpf,
    trust,
  );
  expect(signed.cms.length).toBeGreaterThan(0);
  expect(calls).toBe(3);
});
