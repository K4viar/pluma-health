import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { VaultCryptoError, decodeBytes, exactObject, identifier, requireKey } from "./encoding";
import { open, parseEnvelope, seal } from "./envelope";
import type { EncryptedEnvelope } from "./envelope";

export interface Argon2KdfParams {
  algorithm: "argon2id";
  version: 19;
  memoryKiB: number;
  passes: number;
  parallelism: number;
  keylen: 32;
  salt: string;
}

export interface PasswordKeyEnvelope {
  version: 1;
  vaultId: string;
  kdf: Argon2KdfParams;
  envelope: EncryptedEnvelope<1>;
}

export interface RawKeyEnvelope {
  version: 1;
  vaultId: string;
  keyId: string;
  envelope: EncryptedEnvelope<1>;
}

export interface StoredSecretHash {
  version: 1;
  kdf: Argon2KdfParams;
  hash: string;
}

export interface SecretValidationBounds {
  minLength: number;
  maxLength: number;
}

const DEFAULT_MEMORY_KIB = 65536;
const DEFAULT_PASSES = 3;
const DEFAULT_PARALLELISM = 1;

function bounded(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new VaultCryptoError("parameters");
  return value;
}

function validateSecret(secret: string, bounds: SecretValidationBounds): void {
  if (
    typeof secret !== "string" ||
    secret.length < bounds.minLength ||
    secret.length > bounds.maxLength ||
    !secret.isWellFormed()
  )
    throw new VaultCryptoError("parameters");
}

export function parseArgon2Kdf(value: unknown): Argon2KdfParams {
  const input = exactObject(value, [
    "algorithm",
    "version",
    "memoryKiB",
    "passes",
    "parallelism",
    "keylen",
    "salt",
  ]);
  if (input.algorithm !== "argon2id" || input.version !== 19 || input.keylen !== 32)
    throw new VaultCryptoError("parameters");
  const memoryKiB = bounded(input.memoryKiB, 16384, 262144);
  const passes = bounded(input.passes, 2, 12);
  const parallelism = bounded(input.parallelism, 1, 4);
  const salt = decodeBytes(input.salt, 32, 16).toString("base64url");
  return {
    algorithm: "argon2id",
    version: 19,
    memoryKiB,
    passes,
    parallelism,
    keylen: 32,
    salt,
  };
}

function deriveArgon2Key(secret: string, kdf: Argon2KdfParams): Promise<Buffer> {
  const parameters = parseArgon2Kdf(kdf);
  const message = Buffer.from(secret, "utf8");
  return new Promise<Buffer>((resolve, reject) => {
    try {
      argon2(
        "argon2id",
        {
          message,
          nonce: decodeBytes(parameters.salt, 16, 16),
          memory: parameters.memoryKiB,
          passes: parameters.passes,
          parallelism: parameters.parallelism,
          tagLength: parameters.keylen,
        },
        (error, result) => {
          message.fill(0);
          if (error) reject(new VaultCryptoError("parameters"));
          else resolve(result);
        },
      );
    } catch {
      message.fill(0);
      reject(new VaultCryptoError("parameters"));
    }
  });
}

function createKdfParams(): Argon2KdfParams {
  return {
    algorithm: "argon2id",
    version: 19,
    memoryKiB: DEFAULT_MEMORY_KIB,
    passes: DEFAULT_PASSES,
    parallelism: DEFAULT_PARALLELISM,
    keylen: 32,
    salt: randomBytes(16).toString("base64url"),
  };
}

export async function wrapKeyWithPassword(
  vmk: Uint8Array,
  secret: string,
  vaultId: string,
  purpose: string,
  bounds: SecretValidationBounds = { minLength: 12, maxLength: 1024 },
): Promise<PasswordKeyEnvelope> {
  requireKey(vmk);
  identifier(vaultId);
  validateSecret(secret, bounds);
  const kdf = createKdfParams();
  const kek = await deriveArgon2Key(secret, kdf);
  try {
    const header = { version: 1 as const, vaultId, kdf };
    return {
      ...header,
      envelope: seal(kek, vmk, { purpose, ...header }, 1),
    };
  } finally {
    kek.fill(0);
  }
}

export async function unwrapKeyWithPassword(
  value: unknown,
  secret: string,
  vaultId: string,
  purpose: string,
  bounds: SecretValidationBounds = { minLength: 4, maxLength: 1024 },
): Promise<Buffer> {
  identifier(vaultId);
  validateSecret(secret, bounds);
  const input = exactObject(value, ["version", "vaultId", "kdf", "envelope"]);
  if (input.version !== 1 || identifier(input.vaultId) !== vaultId)
    throw new VaultCryptoError("format");
  const kdf = parseArgon2Kdf(input.kdf);
  const envelope = parseEnvelope(input.envelope);
  if (
    envelope.version !== 1 ||
    envelope.keyVersion !== 1 ||
    decodeBytes(envelope.ciphertext, 32).length !== 32
  )
    throw new VaultCryptoError("format");
  const kek = await deriveArgon2Key(secret, kdf);
  try {
    return open(kek, envelope, { purpose, version: 1, vaultId, kdf });
  } finally {
    kek.fill(0);
  }
}

export function wrapKeyWithSecretKey(
  vmk: Uint8Array,
  wrappingKey: Uint8Array,
  vaultId: string,
  keyId: string,
  purpose: string,
): RawKeyEnvelope {
  requireKey(vmk);
  requireKey(wrappingKey);
  identifier(vaultId);
  identifier(keyId);
  const header = { version: 1 as const, vaultId, keyId };
  return {
    ...header,
    envelope: seal(wrappingKey, vmk, { purpose, ...header }, 1),
  };
}

export function unwrapKeyWithSecretKey(
  value: unknown,
  wrappingKey: Uint8Array,
  vaultId: string,
  purpose: string,
): Buffer {
  requireKey(wrappingKey);
  identifier(vaultId);
  const input = exactObject(value, ["version", "vaultId", "keyId", "envelope"]);
  if (input.version !== 1 || identifier(input.vaultId) !== vaultId)
    throw new VaultCryptoError("format");
  const keyId = identifier(input.keyId);
  const envelope = parseEnvelope(input.envelope);
  if (
    envelope.version !== 1 ||
    envelope.keyVersion !== 1 ||
    decodeBytes(envelope.ciphertext, 32).length !== 32
  )
    throw new VaultCryptoError("format");
  return open(wrappingKey, envelope, { purpose, version: 1, vaultId, keyId });
}

export async function hashPasswordOrPin(
  secret: string,
  bounds: SecretValidationBounds,
): Promise<StoredSecretHash> {
  validateSecret(secret, bounds);
  const kdf = createKdfParams();
  const derived = await deriveArgon2Key(secret, kdf);
  try {
    return {
      version: 1,
      kdf,
      hash: derived.toString("base64url"),
    };
  } finally {
    derived.fill(0);
  }
}

export async function verifyPasswordOrPin(
  secret: string,
  stored: unknown,
  bounds: SecretValidationBounds,
): Promise<boolean> {
  if (
    typeof secret !== "string" ||
    secret.length < bounds.minLength ||
    secret.length > bounds.maxLength ||
    !secret.isWellFormed()
  )
    return false;
  const input = exactObject(stored, ["version", "kdf", "hash"]);
  if (input.version !== 1) throw new VaultCryptoError("format");
  const kdf = parseArgon2Kdf(input.kdf);
  const expected = decodeBytes(input.hash, 32, 32);
  const actual = await deriveArgon2Key(secret, kdf);
  try {
    return timingSafeEqual(actual, expected);
  } finally {
    actual.fill(0);
    expected.fill(0);
  }
}
