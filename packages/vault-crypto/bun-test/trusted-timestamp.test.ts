import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { createTimestampRequest, verifyTimestampResponse } from "../src/trusted-timestamp";
import fixture from "./fixtures/synthetic-timestamp.json";
const commitment = Buffer.from("synthetic Pluma timestamp");
const request = Buffer.from(fixture.request, "base64");
const response = Buffer.from(fixture.response, "base64");
const root = Buffer.from(fixture.root, "base64");

describe("RFC 3161 synthetic authority", () => {
  test("authenticates timestamp, imprint, nonce, policy and trust chain", async () => {
    const result = await verifyTimestampResponse(commitment, request, response, [root]);
    expect(result.policy).toBe("1.2.3.4.1");
    expect(result.generatedAt).toBe("2026-12-05T13:17:09.000Z");
    expect(result.signerSha256).toMatch(/^[a-f0-9]{64}$/u);
    await expect(
      verifyTimestampResponse(Buffer.from("different"), request, response, [root]),
    ).rejects.toThrow();
    await expect(
      verifyTimestampResponse(commitment, createTimestampRequest(commitment), response, [root]),
    ).rejects.toThrow();
    await expect(verifyTimestampResponse(commitment, request, response, [])).rejects.toThrow();
    const damaged = Buffer.from(response);
    damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
    await expect(verifyTimestampResponse(commitment, request, damaged, [root])).rejects.toThrow();
    await expect(
      verifyTimestampResponse(commitment, request, response, [root], {
        requireRevocationEvidence: true,
      }),
    ).rejects.toThrow();
  });
});

test.skipIf(!Bun.which("openssl"))(
  "OpenSSL independently verifies the synthetic RFC3161 receipt",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-rfc3161-"));
    try {
      const ca = join(dir, "root.pem"),
        req = join(dir, "request.tsq"),
        res = join(dir, "response.tsr");
      writeFileSync(ca, new X509Certificate(root).toString());
      writeFileSync(req, request);
      writeFileSync(res, response);
      const args = [
        "openssl",
        "ts",
        "-verify",
        "-queryfile",
        req,
        "-in",
        res,
        "-CAfile",
        ca,
        "-attime",
        String(Math.floor(Date.parse("2026-12-05T13:17:09Z") / 1000)),
      ];
      const verified = Bun.spawnSync(args);
      if (verified.exitCode !== 0)
        throw new Error(verified.stdout.toString() + verified.stderr.toString());
      expect(verified.stdout.toString()).toContain("Verification: OK");
      writeFileSync(req, createTimestampRequest(commitment));
      expect(Bun.spawnSync(args).exitCode).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
