import { expect, test } from "bun:test";
import { generateDeviceKeys, signBytes } from "@pluma/vault-crypto";
import { decodeDelta, encodeDelta } from "../src/delta-format";
import { VaultError } from "../src/format";

const legacyArtifact = Buffer.from(
  [
    "UEVQREVMVEEBAAACr3siYm9keVNoYTI1NiI6ImY0NjlmNzFkYTFkMzA3NTVmMDAwMzJmMTZhNGQyOWU4OGRhNGZhZWQ3MTM5",
    "ODE5MWQ4YzEwOGNkMTdlOTRlNmQiLCJjcmVhdGVkQXQiOiIyMDI2LTExLTI4VDAwOjAwOjAwLjAwMFoiLCJmcm9tRGV2aWNl",
    "U2VxIjoxLCJpbmNsdWRlZFNjb3BlcyI6WyIzMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiXSwibWVya2xl",
    "Um9vdCI6IkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkEiLCJwcmV2aW91c0RldmljZUhhc2gi",
    "Om51bGwsInJlZmVyZW5jZWRCbG9icyI6W10sInNpZ25hdHVyZSI6IkotYW51WHNveGdaWFlxamgyUWtlTHlLMm1QMDJyZUlt",
    "S0p5UUNWd2hJTlJ0VW1jQUlqY1JqbHdjWDBwMzFBcVVheW5NNGNsUTg2Rm84Q2ZRN1UtQkJnIiwic291cmNlRGV2aWNlSWQi",
    "OiIyMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJzb3VyY2VQdWJsaWNLZXkiOiJNQ293QlFZREsyVndB",
    "eUVBQzFFNjJiU1NRQlhLQ1FMdEI1QkUwNnhkdnNJd2J3YVVqQkRhanJiam55MCIsInRocm91Z2hEZXZpY2VIYXNoIjoiQUFB",
    "QUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQSIsInRocm91Z2hEZXZpY2VTZXEiOjEsInZhdWx0SWQi",
    "OiIxMDAwMDAwMC0wMDAwLTQwMDAtODAwMC0wMDAwMDAwMDAwMDAiLCJ2ZXJzaW9uIjoxfZVkW0zAU/+g5S0CDC3BS3dxcgFf",
    "KBHQFp79RDCsRfDwzqhtejwVsbMhU0ujRbyOBppLGabo4hT4HqdNp/b2GmrLOTCptqUM91vx0br0qB1gRM4ltygmrIcjaaoV",
    "xra9VwQ=",
  ].join(""),
  "base64",
);

test("refuses legacy delta versions and authenticates the current opaque format", () => {
  const key = Buffer.alloc(32, 0x7c);
  const signer = generateDeviceKeys();
  const signHeader = (bytes: Buffer) => signBytes(signer.privateKey, bytes);
  expect(() => decodeDelta(legacyArtifact, key)).toThrow(new VaultError("integrity"));
  const fields = {
    version: 3 as const,
    vaultId: "10000000-0000-4000-8000-000000000000",
    sourceDeviceId: "20000000-0000-4000-8000-000000000000",
    sourcePublicKey: signer.publicKey,
    fromDeviceSeq: 1,
    throughDeviceSeq: 1,
    previousDeviceHash: null,
    throughDeviceHash: "A".repeat(43),
    merkleRoot: "A".repeat(43),
    includedScopes: ["30000000-0000-4000-8000-000000000000"],
    referencedBlobs: [],
    createdAt: "2026-11-28T00:00:00.000Z",
  };
  const body = { key_envelopes: [], device_identities: [], facts: ["SYNTHETIC_BODY"], blobs: [] };
  const { bytes, publicationId } = encodeDelta(fields, body, key, signHeader);
  const { header } = decodeDelta(bytes, key);
  for (const sentinel of [
    header.vaultId,
    header.sourceDeviceId,
    header.sourcePublicKey,
    header.createdAt,
    header.includedScopes[0]!,
    header.bodySha256,
    body.facts[0]!,
  ]) {
    expect(bytes.includes(sentinel)).toBeFalse();
  }
  expect(decodeDelta(bytes, key)).toMatchObject({ header: fields, body, publicationId });
  const second = encodeDelta(fields, body, key, signHeader);
  expect(second.publicationId).toBe(publicationId);
  expect(second.bytes).not.toEqual(bytes);
  expect(decodeDelta(second.bytes, key)).toMatchObject({ header: fields, body, publicationId });
  expect(
    encodeDelta(fields, { ...body, facts: ["other"] }, key, signHeader).publicationId,
  ).not.toBe(publicationId);
  for (const position of [8, 9, 41, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[position]! ^= 1;
    expect(() => decodeDelta(changed, key)).toThrow(new VaultError("integrity"));
  }
  const invalidSignature = encodeDelta(fields, body, key, () =>
    header.signature.replace(/^./u, (first) => (first === "A" ? "B" : "A")),
  ).bytes;
  expect(() => decodeDelta(invalidSignature, key)).toThrow(new VaultError("integrity"));
});
