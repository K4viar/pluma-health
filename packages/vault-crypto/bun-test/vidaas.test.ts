import { expect, test } from "bun:test";
import { createHash, X509Certificate } from "node:crypto";
import { VidaasSigningAttempt } from "../src/vidaas";
import { verifyVidaasCms } from "../src/vidaas-cms";
import fixture from "./fixtures/synthetic-vidaas-cms.json";

const content = Buffer.from("synthetic Pluma clinical document");
const root = Buffer.from(fixture.root, "base64");
const leaf = Buffer.from(fixture.leaf, "base64");
const cms = Buffer.from(fixture.cms, "base64");
const cert = new X509Certificate(leaf);
const at = new Date(cert.validFrom);
at.setTime(at.getTime() + 60_000);

test("detached VIDaaS CMS verifies content, signer and trusted chain; revocation required by default", async () => {
  const options = { at, requireRevocationEvidence: false };
  expect(await verifyVidaasCms(content, cms, leaf, [root], options)).toMatchObject({
    contentSha256: createHash("sha256").update(content).digest("hex"),
  });
  await expect(
    verifyVidaasCms(Buffer.from("altered"), cms, leaf, [root], options),
  ).rejects.toThrow();
  await expect(verifyVidaasCms(content, cms, root, [root], options)).rejects.toThrow();
  await expect(verifyVidaasCms(content, cms, leaf, [], options)).rejects.toThrow();
  await expect(verifyVidaasCms(content, cms, leaf, [root], { at })).rejects.toThrow();
  const altered = Buffer.from(cms);
  altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
  await expect(verifyVidaasCms(content, altered, leaf, [root], options)).rejects.toThrow();
});

test("VIDaaS adapter selects provider, pins authorization, sends only digest and refuses unverified CMS or reuse", async () => {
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
    expect(request.requests[0].contentDigest).toBe(
      createHash("sha256").update(content).digest("base64"),
    );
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
            signedContent: fixture.cms,
          },
        ],
      },
    });
  };
  const attempt = new VidaasSigningAttempt({
    channel: "test-channel",
    physicianCpf,
    callbackUri: "https://example.invalid/callback",
    content,
    fetcher,
  });
  await expect(attempt.begin()).resolves.toContain("/clearances/test");
  // Synthetic fixture contains no revocation evidence; live path must reject it.
  await expect(attempt.finish("test-credential", [root])).rejects.toThrow();
  await expect(attempt.finish("test-credential", [root])).rejects.toThrow();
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
    content,
    fetcher: outsideProvider,
  });
  await expect(attempt.begin()).rejects.toThrow();
});
