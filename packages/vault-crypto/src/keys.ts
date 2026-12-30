import { argon2, randomBytes } from "node:crypto";
import {
  VaultCryptoError,
  decodeBytes,
  exactObject,
  identifier,
  positiveVersion,
  requireKey,
} from "./encoding";
import {
  decodeEnvelope,
  deriveSubkey,
  newKey,
  open,
  openDecoded,
  parseEnvelope,
  seal,
} from "./envelope";
import type { EncryptedEnvelope } from "./envelope";

export interface RecoveryKdf {
  algorithm: "argon2id";
  version: 19;
  memoryKiB: number;
  passes: number;
  parallelism: number;
  salt: string;
}

export interface RecoveryEnvelope {
  version: 1;
  vaultId: string;
  vmkVersion: number;
  kdf: RecoveryKdf;
  envelope: EncryptedEnvelope<1>;
}

export interface PatientKeyHeader {
  vaultId: string;
  scopeId: string;
  keyId: string;
  keyVersion: number;
}

export interface WrappedPatientKey extends PatientKeyHeader {
  wrappingVersion: number;
  envelope: EncryptedEnvelope<1>;
}

export async function createRecovery(passphrase: string, vaultId: string) {
  const vmk = newKey();
  try {
    return { vmk, ...(await rewrapRecovery(vmk, passphrase, vaultId)) };
  } catch (error) {
    vmk.fill(0);
    throw error;
  }
}

export async function rewrapRecovery(
  vmk: Uint8Array,
  passphrase: string,
  vaultId: string,
  vmkVersion = 1,
): Promise<{ recovery: RecoveryEnvelope; calibrationMs: number }> {
  requireKey(vmk);
  identifier(vaultId);
  positiveVersion(vmkVersion);
  validatePassphrase(passphrase);
  const kdf: RecoveryKdf = {
    algorithm: "argon2id",
    version: 19,
    memoryKiB: 65536,
    passes: 3,
    parallelism: 1,
    salt: randomBytes(16).toString("base64url"),
  };
  const calibrationStart = performance.now();
  const probe = await deriveRecoveryKey(randomBytes(32).toString("base64url"), kdf);
  const elapsed = Math.max(1, performance.now() - calibrationStart);
  probe.fill(0);
  kdf.passes = Math.max(3, Math.min(10, Math.ceil((3 * 350) / elapsed)));
  const kek = await deriveRecoveryKey(passphrase, kdf);
  try {
    const header = { version: 1 as const, vaultId, vmkVersion, kdf };
    return {
      recovery: {
        ...header,
        envelope: seal(kek, vmk, { purpose: "recovery/v1", ...header }, vmkVersion),
      },
      calibrationMs: performance.now() - calibrationStart,
    };
  } finally {
    kek.fill(0);
  }
}

export async function unlockRecovery(value: unknown, passphrase: string): Promise<Buffer> {
  const input = exactObject(value, ["version", "vaultId", "vmkVersion", "kdf", "envelope"]);
  if (input.version !== 1) throw new VaultCryptoError("format");
  const header = {
    version: 1 as const,
    vaultId: identifier(input.vaultId),
    vmkVersion: positiveVersion(input.vmkVersion),
    kdf: parseKdf(input.kdf),
  };
  const envelope = parseEnvelope(input.envelope);
  if (
    envelope.version !== 1 ||
    envelope.keyVersion !== header.vmkVersion ||
    decodeBytes(envelope.ciphertext, 32).length !== 32
  )
    throw new VaultCryptoError("format");
  const kek = await deriveRecoveryKey(passphrase, header.kdf);
  try {
    return open(kek, envelope, { purpose: "recovery/v1", ...header });
  } finally {
    kek.fill(0);
  }
}

export function wrapPatientKey(
  vmk: Uint8Array,
  patientKey: Uint8Array,
  header: PatientKeyHeader,
  wrappingVersion = 1,
): WrappedPatientKey {
  requireKey(patientKey);
  const parsed = parsePatientHeader(header);
  positiveVersion(wrappingVersion);
  const wrappingKey = deriveSubkey(vmk, parsed.vaultId, "patient-key-wrap/v1");
  try {
    return {
      ...parsed,
      wrappingVersion,
      envelope: seal(
        wrappingKey,
        patientKey,
        { purpose: "patient-key-wrap/v1", ...parsed, wrappingVersion },
        wrappingVersion,
      ),
    };
  } finally {
    wrappingKey.fill(0);
  }
}

export function unwrapPatientKeyWithKey(wrappingKey: Uint8Array, value: unknown): Buffer {
  requireKey(wrappingKey);
  const input = exactObject(value, [
    "vaultId",
    "scopeId",
    "keyId",
    "keyVersion",
    "wrappingVersion",
    "envelope",
  ]);
  const header = parsePatientHeader({
    vaultId: input.vaultId,
    scopeId: input.scopeId,
    keyId: input.keyId,
    keyVersion: input.keyVersion,
  });
  const wrappingVersion = positiveVersion(input.wrappingVersion);
  const envelope = decodeEnvelope(input.envelope, 32);
  if (
    envelope.version !== 1 ||
    envelope.keyVersion !== wrappingVersion ||
    envelope.ciphertext.length !== 32
  )
    throw new VaultCryptoError("format");
  return openDecoded(wrappingKey, envelope, {
    purpose: "patient-key-wrap/v1",
    ...header,
    wrappingVersion,
  });
}

export function unwrapPatientKey(vmk: Uint8Array, value: unknown): Buffer {
  const input = exactObject(value, [
    "vaultId",
    "scopeId",
    "keyId",
    "keyVersion",
    "wrappingVersion",
    "envelope",
  ]);
  const vaultId = identifier(input.vaultId);
  const wrappingKey = deriveSubkey(vmk, vaultId, "patient-key-wrap/v1");
  try {
    return unwrapPatientKeyWithKey(wrappingKey, value);
  } finally {
    wrappingKey.fill(0);
  }
}

function parsePatientHeader(value: unknown): PatientKeyHeader {
  const input = exactObject(value, ["vaultId", "scopeId", "keyId", "keyVersion"]);
  return {
    vaultId: identifier(input.vaultId),
    scopeId: identifier(input.scopeId),
    keyId: identifier(input.keyId),
    keyVersion: positiveVersion(input.keyVersion),
  };
}

function parseKdf(value: unknown): RecoveryKdf {
  const input = exactObject(value, [
    "algorithm",
    "version",
    "memoryKiB",
    "passes",
    "parallelism",
    "salt",
  ]);
  if (input.algorithm !== "argon2id" || input.version !== 19)
    throw new VaultCryptoError("parameters");
  const memoryKiB = bounded(input.memoryKiB, 65536, 262144);
  const passes = bounded(input.passes, 3, 10);
  const parallelism = bounded(input.parallelism, 1, 4);
  const salt = decodeBytes(input.salt, 16, 16).toString("base64url");
  return { algorithm: "argon2id", version: 19, memoryKiB, passes, parallelism, salt };
}

function validatePassphrase(passphrase: string): void {
  if (
    typeof passphrase !== "string" ||
    passphrase.length < 12 ||
    passphrase.length > 1024 ||
    !passphrase.isWellFormed()
  )
    throw new VaultCryptoError("parameters");
}

function deriveRecoveryKey(passphrase: string, value: RecoveryKdf): Promise<Buffer> {
  validatePassphrase(passphrase);
  const parameters = parseKdf(value);
  const message = Buffer.from(passphrase, "utf8");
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
          tagLength: 32,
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
function bounded(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new VaultCryptoError("parameters");
  return value;
}
