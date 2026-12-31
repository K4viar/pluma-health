import { expect, test } from "bun:test";
import {
  createHash,
  createPrivateKey,
  privateEncrypt,
  constants,
  X509Certificate,
} from "node:crypto";
import { createNativeHttpFixture } from "./native-http-helpers";
import {
  configureSigningProfessional,
  reviewSigningDraft,
  prepareSigningAttempt,
} from "./signing-review-helpers";
import type { VidaasConfiguration } from "../src/native-vidaas-config";
import fixture from "./fixtures/synthetic-pades.json";

test("Bird ID requires one reviewed document per authorization and logout clears attempts", async () => {
  const certificate = new X509Certificate(Buffer.from(fixture.leaf, "base64"));
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    type: "pkcs8",
    format: "der",
  });
  let challenge = "",
    tokens = 0,
    signs = 0;
  const config: VidaasConfiguration = {
    channel: "fixture",
    callbackUri: "https://example.invalid/callback",
    physicians: [],
    selfEnrollment: true,
    trust: {
      roots: [Buffer.from(fixture.root, "base64")],
      intermediates: [],
      crls: [Buffer.from(fixture.fresh, "base64")],
    },
    birdid: {
      clientId: "fixture",
      clientSecret: "synthetic-only",
      callbackUri: "https://example.invalid/callback",
      fetcher: async (url, init) => {
        if (url.pathname.endsWith("/token")) {
          tokens++;
          if (typeof init.body !== "string") throw new Error("Missing JSON");
          expect(
            createHash("sha256").update(JSON.parse(init.body).code_verifier).digest("base64url"),
          ).toBe(challenge);
          return Response.json({
            token_type: "Bearer",
            access_token: "fixture-token",
            authorized_identification_type: "CPF",
            authorized_identification: "12345678909",
            expires_in: 300,
            scope: "single_signature",
          });
        }
        if (url.pathname.endsWith("/certificate-discovery"))
          return Response.json({
            status: "S",
            certificates: [{ alias: "fixture", certificate: certificate.toString() }],
          });
        signs++;
        if (typeof init.body !== "string") throw new Error("Missing JSON");
        const hash = JSON.parse(init.body).hashes[0];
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
    },
  };
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: (provider) => (provider === "birdid" ? config : null),
    crm: "CRM-SP 12345",
  });
  try {
    const patient = await api.patient();
    await configureSigningProfessional(api.send);
    const started = await (
      await api.send("/api/consultations/start", "POST", { patientId: patient.id })
    ).json();
    const endpoint = "/api/encounters/" + started.consultation.id + "/documents";
    const prepare = async () => {
      const draft = (
        await (
          await api.send(endpoint, "POST", {
            title: "Synthetic report",
            kind: "guidance",
            purpose: {
              kind: "guidance",
              instructions: "Synthetic document",
              returnAdvice: "Retorno sintético.",
              minimumNecessaryConfirmed: true,
            },
            contentJson: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Synthetic document" }] },
              ],
            },
          })
        ).json()
      ).document;
      const approved = await reviewSigningDraft(
        api.send,
        patient.id,
        started.consultation.id,
        draft,
        "certify",
        "Synthetic document",
      );
      const response = await api.send("/api/vidaas/prepare", "POST", {
        provider: "birdid",
        cpf: "12345678909",
        kind: "encounterDocument",
        sourceId: draft.id,
        expectedUpdatedAt: approved.updatedAt,
        expectedSourceHead: approved.sourceHead,
        patientId: patient.id,
        confirmIdentityBinding: true,
      });
      expect(response.status).toBe(201);
      return prepareSigningAttempt(api.send, response);
    };
    const rotated = await prepare();
    const original = config.birdid!;
    for (const change of [
      { clientSecret: "synthetic-next" },
      { clientId: "synthetic-new-client" },
      { callbackUri: "https://example.invalid/new-callback" },
      { provider: "safeid" as const },
    ]) {
      config.birdid = { ...original, ...change };
      await api.expectStatus(409, rotated.path + "/begin", "POST", rotated.reviewed);
      expect(tokens).toBe(0);
      config.birdid = original;
    }
    const first = await prepare();
    const response = await api.send(first.path + "/begin", "POST", first.reviewed);
    expect(response.status).toBe(200);
    const url = new URL((await response.json()).authorizationUrl);
    challenge = url.searchParams.get("code_challenge")!;
    await api.expectStatus(201, first.path + "/finish", "POST", {
      credentialId: url.searchParams.get("state") + ".synthetic-code",
    });
    const second = await prepare();
    await api.expectStatus(409, second.path + "/finish", "POST", {});
    const next = new URL(
      (await (await api.send(second.path + "/begin", "POST", second.reviewed)).json())
        .authorizationUrl,
    );
    challenge = next.searchParams.get("code_challenge")!;
    await api.expectStatus(201, second.path + "/finish", "POST", {
      credentialId: next.searchParams.get("state") + ".synthetic-code",
    });
    expect(tokens).toBe(2);
    expect(signs).toBe(2);
    const third = await prepare();
    expect(
      (await (await api.send(third.path + "/begin", "POST", third.reviewed)).json()).kind,
    ).toBe("redirect");
    await api.expectStatus(200, "/api/auth/sign-out", "POST", {});
    await api.expectStatus(404, third.path + "/finish", "POST", {});
    expect(signs).toBe(2);
    await api.expectStatus(401, "/api/vidaas/status");
  } finally {
    await api.close();
  }
}, 30000);
