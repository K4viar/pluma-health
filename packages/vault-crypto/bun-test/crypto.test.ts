import { expect, test } from "bun:test";
import { argon2Sync, createCipheriv, hkdfSync, randomBytes, webcrypto } from "node:crypto";
import {
  canonicalBytes,
  newKey,
  seal,
  open,
  deriveSubkey,
  blindIndex,
  hashEnvelope,
  generateDeviceKeys,
  signBytes,
  verifyBytes,
  createRecovery,
  unlockRecovery,
  wrapPatientKey,
  unwrapPatientKey,
  rewrapRecovery,
} from "../src/index";

const context = { vaultId: "vault-a", factId: "fact-a", patientId: "patient-a", schemaVersion: 1 };
const key = Buffer.alloc(32, 7);
const plaintext = Buffer.from("SENTINELA_CLÍNICA_çã_938745");

test("primitive known answers match RFC 9106 Argon2id, RFC 5869 HKDF and NIST AES-256-GCM", () => {
  expect(
    argon2Sync("argon2id", {
      message: Buffer.alloc(32, 1),
      nonce: Buffer.alloc(16, 2),
      secret: Buffer.alloc(8, 3),
      associatedData: Buffer.alloc(12, 4),
      memory: 32,
      passes: 3,
      parallelism: 4,
      tagLength: 32,
    }).toString("hex"),
  ).toBe("0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659");

  expect(
    Buffer.from(
      hkdfSync(
        "sha256",
        Buffer.alloc(22, 11),
        Buffer.from("000102030405060708090a0b0c", "hex"),
        Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex"),
        42,
      ),
    ).toString("hex"),
  ).toBe("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");

  const cipher = createCipheriv("aes-256-gcm", Buffer.alloc(32), Buffer.alloc(12));
  expect(Buffer.concat([cipher.update(Buffer.alloc(16)), cipher.final()]).toString("hex")).toBe(
    "cea7403d4d606b6e074ec5d3baf39d18",
  );
  expect(cipher.getAuthTag().toString("hex")).toBe("d0d1c8a799996bf0265b98b5d48ab919");
});

test("authenticated envelopes interoperate with WebCrypto, detect every bit flip and enforce strict validation", async () => {
  const envelope = seal(key, plaintext, context, 3);
  expect(open(key, envelope, context)).toEqual(plaintext);
  const imported = await webcrypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
  const decrypted = await webcrypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: Buffer.from(envelope.nonce, "base64url"),
      additionalData: canonicalBytes({ version: 1, keyVersion: 3, context }),
      tagLength: 128,
    },
    imported,
    Buffer.concat([
      Buffer.from(envelope.ciphertext, "base64url"),
      Buffer.from(envelope.tag, "base64url"),
    ]),
  );
  expect(Buffer.from(decrypted)).toEqual(plaintext);
  expect(JSON.stringify(envelope)).not.toContain(plaintext.toString());

  const standard = seal(key, plaintext, context);
  expect(() => open(newKey(), standard, context)).toThrow();
  for (const field of Object.keys(context)) {
    expect(() => open(key, standard, { ...context, [field]: "changed" })).toThrow();
  }
  for (const version of [0, 2, 1.1, Number.MAX_SAFE_INTEGER]) {
    expect(() => open(key, { ...standard, version }, context)).toThrow();
  }
  expect(() => open(key, { ...standard, keyVersion: 2 }, context)).toThrow();

  for (const field of ["nonce", "tag", "ciphertext"] as const) {
    const bytes = Buffer.from(standard[field], "base64url");
    for (let index = 0; index < bytes.length; index++) {
      const changed = Buffer.from(bytes);
      changed[index] = changed[index]! ^ 1;
      expect(() =>
        open(key, { ...standard, [field]: changed.toString("base64url") }, context),
      ).toThrow();
    }
  }

  for (const bad of [
    null,
    {},
    [],
    { ...standard, extra: 1 },
    { ...standard, nonce: "!" },
    { ...standard, tag: "" },
    { ...standard, ciphertext: standard.ciphertext + "=" },
    { ...standard, ciphertext: "A".repeat(1500000) },
  ]) {
    expect(() => open(key, bad, context)).toThrow();
  }
  expect(() => seal(Buffer.alloc(16), plaintext, context)).toThrow();
  expect(() => seal(key, Buffer.alloc(1048577), context)).toThrow();

  const seen = new Set<string>();
  for (let i = 0; i < 10000; i++) {
    const sample = seal(key, plaintext, context);
    expect(seen.has(sample.nonce)).toBe(false);
    seen.add(sample.nonce);
  }
  expect(hashEnvelope(context, seal(key, plaintext, context))).not.toEqual(
    hashEnvelope(context, seal(key, plaintext, context)),
  );
});

test("canonical encoding, HKDF purpose separation, blind indexes and patient key wrapping bind context", () => {
  expect(canonicalBytes({ z: "ç", a: -0, nested: { b: 2, a: 1 } }).toString()).toBe(
    '{"a":0,"nested":{"a":1,"b":2},"z":"ç"}',
  );
  expect(canonicalBytes({ z: 1, a: 2 })).toEqual(canonicalBytes({ a: 2, z: 1 }));
  for (const bad of [NaN, Infinity, "\ud800", { "\ud800": 1 }])
    expect(() => canonicalBytes(bad)).toThrow();

  const a = deriveSubkey(key, "vault-a", "lookup-index/v1");
  expect(a).toHaveLength(32);
  expect(a).toEqual(
    Buffer.from(hkdfSync("sha256", key, "vault-a", "pluma-health/lookup-index/v1", 32)),
  );
  expect(a).toEqual(deriveSubkey(key, "vault-a", "lookup-index/v1"));
  expect(a).not.toEqual(deriveSubkey(key, "vault-b", "lookup-index/v1"));
  expect(a).not.toEqual(deriveSubkey(key, "vault-a", "projection/v1"));
  expect(blindIndex(a, "cpf", "123")).not.toEqual(blindIndex(a, "phone", "123"));
  expect(blindIndex(a, "cpf", "123")).toEqual(blindIndex(a, "cpf", "123"));
  expect(blindIndex(a, "cpf", "123")).not.toEqual(blindIndex(newKey(), "cpf", "123"));

  const patient = newKey();
  const header = { vaultId: "vault-a", scopeId: "patient-a", keyId: "key-a", keyVersion: 1 };
  const wrapped = wrapPatientKey(key, patient, header);
  expect(unwrapPatientKey(key, wrapped)).toEqual(patient);
  for (const changed of [
    { scopeId: "patient-b" },
    { vaultId: "vault-b" },
    { keyId: "key-b" },
    { keyVersion: 2 },
  ])
    expect(() => unwrapPatientKey(key, { ...wrapped, ...changed })).toThrow();
  const rotated = newKey();
  const next = wrapPatientKey(key, rotated, { ...header, keyId: "key-c", keyVersion: 2 });
  expect(unwrapPatientKey(key, next)).toEqual(rotated);
  expect(unwrapPatientKey(key, wrapped)).toEqual(patient);
  expect(() => open(rotated, seal(patient, plaintext, context), context)).toThrow();
});

test("ML-DSA-65 signs and detects wrong device, mutation and truncation", () => {
  const device = generateDeviceKeys();
  const data = randomBytes(128);
  const signature = signBytes(device.privateKey, data);
  expect(Buffer.from(signature, "base64url")).toHaveLength(3309);
  expect(verifyBytes(device.publicKey, data, signature)).toBe(true);
  expect(verifyBytes(generateDeviceKeys().publicKey, data, signature)).toBe(false);
  expect(verifyBytes(device.publicKey, Buffer.concat([data, Buffer.from([1])]), signature)).toBe(
    false,
  );
  expect(verifyBytes(device.publicKey, data, signature.slice(1))).toBe(false);
  expect(verifyBytes("not a key", data, signature)).toBe(false);
});

test("calibrated recovery survives transfer and rewrap without rewriting facts", async () => {
  const { vmk, recovery, calibrationMs } = await createRecovery(
    "uma senha sintética longa",
    "vault-a",
  );
  expect(calibrationMs).toBeGreaterThan(0);
  expect(recovery.kdf.memoryKiB).toBeGreaterThanOrEqual(65536);
  expect(recovery.kdf.passes).toBeGreaterThanOrEqual(3);
  expect(recovery.kdf.passes).toBeLessThanOrEqual(10);
  expect(
    await unlockRecovery(JSON.parse(JSON.stringify(recovery)), "uma senha sintética longa"),
  ).toEqual(vmk);
  await expect(unlockRecovery(recovery, "outra senha sintética longa")).rejects.toThrow();
  const fact = seal(vmk, plaintext, context);
  const before = JSON.stringify(fact);
  const next = await rewrapRecovery(vmk, "outra senha sintética longa", "vault-a");
  expect(await unlockRecovery(next.recovery, "outra senha sintética longa")).toEqual(vmk);
  await expect(unlockRecovery(next.recovery, "uma senha sintética longa")).rejects.toThrow();
  expect(JSON.stringify(fact)).toBe(before);
  expect(open(vmk, fact, context)).toEqual(plaintext);
  expect(JSON.stringify(recovery)).not.toContain(vmk.toString("base64url"));
  expect(JSON.stringify(recovery)).not.toContain("uma senha");
  await Promise.all(
    [
      { memoryKiB: 1 },
      { memoryKiB: 2 ** 32 },
      { passes: 0 },
      { passes: 1000000 },
      { parallelism: 1000 },
      { algorithm: "argon2i" },
      { salt: "" },
    ].map(async (parameters) => {
      await expect(
        unlockRecovery(
          { ...recovery, kdf: { ...recovery.kdf, ...parameters } },
          "uma senha sintética longa",
        ),
      ).rejects.toThrow();
    }),
  );
  await expect(
    unlockRecovery({ ...recovery, vaultId: "vault-b" }, "uma senha sintética longa"),
  ).rejects.toThrow();
}, 15000);
