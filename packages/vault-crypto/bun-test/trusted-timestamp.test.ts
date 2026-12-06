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
