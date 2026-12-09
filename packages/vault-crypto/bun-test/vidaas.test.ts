import { expect, test } from "bun:test";
import { createHash, createPrivateKey, sign, verify, X509Certificate } from "node:crypto";
import { VidaasSigningAttempt } from "../src/vidaas";
import fixture from "./fixtures/synthetic-pades.json";

const content = Buffer.from("synthetic Pluma clinical document");
const digest = createHash("sha256").update(content).digest();
const cert = new X509Certificate(Buffer.from(fixture.leaf, "base64"));
const key = createPrivateKey({
  key: Buffer.from(fixture.testPrivateKey, "base64"),
  format: "der",
  type: "pkcs8",
});
test("VIDaaS adapter selects provider, pins authorization, sends only a RAW digest and refuses reuse", async () => {
  const calls: { url: URL; body?: string }[] = [];
  const physicianCpf = "12345678909";
  let challenge = "";
  const info = {
    subjectIdentification: { identificationType: "CPF", identificationKey: physicianCpf },
    certificateInformation: { encodedX509: cert.toString(), fingerprint256: cert.fingerprint256 },
  };
  const fetcher = async (url: URL, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? init.body : undefined;
    calls.push({ url, ...(body && { body }) });
    expect(url.origin).toBe("https://services.integraicp.com.br");
    expect(init?.redirect).toBe("error");
    if (url.pathname.endsWith("/authentications")) {
      challenge = url.searchParams.get("secret_data") ?? "";
      expect(url.searchParams.get("secret_type")).toBe("code_challenge");
      return Response.json({
        data: {
          clearances: [
            {
              productName: "VIDaaS",
              providerName: "Valid",
              clearanceId: "test",
              clearanceEndpoint:
                "https://services.integraicp.com.br/test-channel/icp/v3/clearances/test",
            },
          ],
        },
      });
    }
    if (url.pathname.endsWith("/credentials/test-credential")) {
      expect(
        createHash("sha256")
          .update(url.searchParams.get("secret_data") ?? "")
          .digest("base64url"),
      ).toBe(challenge);
      return Response.json({
        data: {
          ...info,
          credentialId: "test-credential",
          executionStatus: { currentStatus: "PENDING_SIGNATURE" },
        },
      });
    }
    const request = JSON.parse(body ?? "");
    expect(request.requests).toHaveLength(1);
    expect(request.requests[0].signaturePolicy).toBe("RAW");
    expect(request.requests[0].contentDigest).toBe(digest.toString("base64"));
    expect(body).not.toContain(content.toString());
    return Response.json({
      data: {
        ...info,
        executionStatus: { currentStatus: "COMPLETED_WITH_SUCCESS" },
        signatures: [
          {
            signatureId: "test-signature",
            contentId: request.requests[0].contentId,
            contentDigest: request.requests[0].contentDigest,
            signedContent: sign("sha256", content, key).toString("base64"),
          },
        ],
      },
    });
  };
  const attempt = new VidaasSigningAttempt({
    channel: "test-channel",
    physicianCpf,
    callbackUri: "https://example.invalid/callback",
    fetcher,
  });
  expect(await attempt.beginAuthorization()).toEqual({
    kind: "redirect",
    authorizationUrl: "https://services.integraicp.com.br/test-channel/icp/v3/clearances/test",
  });
  const authorized = await attempt.authorize("test-credential");
  expect(Buffer.from(authorized.certificate)).toEqual(cert.raw);
  const result = await authorized.signDigest(digest);
  expect(result.signatureId).toBe("test-signature");
  expect(verify("sha256", content, cert.publicKey, result.signature)).toBe(true);
  expect(() => authorized.signDigest(digest)).toThrow();
  attempt.clear();
  await expect(attempt.authorize("test-credential")).rejects.toThrow();
  expect(calls).toHaveLength(3);
});

const outsideProvider = async () =>
  Response.json({
    data: {
      clearances: [
        {
          productName: "VIDaaS",
          providerName: "Valid",
          clearanceId: "test",
          clearanceEndpoint: "https://example.invalid/test",
        },
      ],
    },
  });

test("VIDaaS rejects authorization URLs outside the provider", async () => {
  const attempt = new VidaasSigningAttempt({
    channel: "test-channel",
    physicianCpf: "12345678909",
    callbackUri: "https://example.invalid/callback",
    fetcher: outsideProvider,
  });
  await expect(attempt.beginAuthorization()).rejects.toThrow();
});
