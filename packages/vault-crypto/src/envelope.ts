import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import {
  VaultCryptoError,
  canonicalBytes,
  decodeBytes,
  exactObject,
  identifier,
  positiveVersion,
  requireKey,
} from "./encoding";

export interface EncryptedEnvelope<V extends 1 | 2 = 1 | 2> {
  version: V;
  keyVersion: number;
  nonce: string;
  ciphertext: string;
  tag: string;
}

export type KeyPurpose =
  | "clinical-archive/v1"
  | "verified-image/v1"
  | "patient-key-wrap/v1"
  | "system-data/v1"
  | "lookup-index/v1"
  | "projection/v1"
  | "auth-session/v1"
  | "google-calendar/v1"
  | "google-calendar-identifier/v1"
  | "sync-envelope/v1"
  | "plumadelta/v1"
  | "system-scope/v1"
  | "device-credentials/v1"
  | "device-key-wrap/v1"
  | "fact/v1"
  | "blob-key-wrap/v1"
  | "blob/v1"
  | "blob-manifest/v1"
  | "descriptor/v1";
const maximumPlaintextBytes = 1048576;

export function newKey(): Buffer {
  return randomBytes(32);
}

export function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: unknown,
  keyVersion?: number,
): EncryptedEnvelope<1>;
export function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: unknown,
  keyVersion: number,
  compressionLevel: number,
): EncryptedEnvelope;
export function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  context: unknown,
  keyVersion = 1,
  compressionLevel?: number,
): EncryptedEnvelope {
  requireKey(key);
  positiveVersion(keyVersion);
  if (!(plaintext instanceof Uint8Array) || plaintext.length > maximumPlaintextBytes)
    throw new VaultCryptoError("format");
  if (
    compressionLevel !== undefined &&
    (!Number.isInteger(compressionLevel) || compressionLevel < 1 || compressionLevel > 22)
  )
    throw new VaultCryptoError("parameters");
  let compressed: Buffer | undefined;
  try {
    if (compressionLevel !== undefined && plaintext.length >= 128) {
      compressed = zstdCompressSync(plaintext, {
        params: { [constants.ZSTD_c_compressionLevel]: compressionLevel },
      });
    }
    // Keep incompressible or already encoded objects in the original raw format.
    const useCompression = compressed !== undefined && compressed.length + 16 < plaintext.length;
    const version = useCompression ? 2 : 1;
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    cipher.setAAD(canonicalBytes({ version, keyVersion, context }, 16384));
    const ciphertext = Buffer.concat([
      cipher.update(useCompression ? compressed! : plaintext),
      cipher.final(),
    ]);
    return {
      version,
      keyVersion,
      nonce: nonce.toString("base64url"),
      ciphertext: ciphertext.toString("base64url"),
      tag: cipher.getAuthTag().toString("base64url"),
    };
  } finally {
    compressed?.fill(0);
  }
}

export interface DecodedEnvelope {
  readonly version: 1 | 2;
  readonly keyVersion: number;
  readonly nonce: Buffer;
  readonly ciphertext: Buffer;
  readonly tag: Buffer;
}

export function decodeEnvelope(
  value: unknown,
  maxCiphertext = maximumPlaintextBytes,
): DecodedEnvelope {
  const envelope = exactObject(value, ["version", "keyVersion", "nonce", "ciphertext", "tag"]);
  if (envelope.version !== 1 && envelope.version !== 2) throw new VaultCryptoError("format");
  const keyVersion = positiveVersion(envelope.keyVersion);
  const nonce = decodeBytes(envelope.nonce, 12, 12);
  const ciphertext = decodeBytes(envelope.ciphertext, maxCiphertext);
  const tag = decodeBytes(envelope.tag, 16, 16);
  return { version: envelope.version, keyVersion, nonce, ciphertext, tag };
}

export function openDecoded(key: Uint8Array, envelope: DecodedEnvelope, context: unknown): Buffer {
  requireKey(key);
  const decipher = createDecipheriv("aes-256-gcm", key, envelope.nonce, {
    authTagLength: 16,
  });
  decipher.setAAD(
    canonicalBytes({ version: envelope.version, keyVersion: envelope.keyVersion, context }, 16384),
  );
  decipher.setAuthTag(envelope.tag);
  let pending: Buffer | undefined;
  try {
    pending = decipher.update(envelope.ciphertext);
    const authenticated = Buffer.concat([pending, decipher.final()]);
    if (envelope.version === 1) return authenticated;
    try {
      // Never decompress unauthenticated bytes or permit an unbounded expansion.
      return zstdDecompressSync(authenticated, {
        maxOutputLength: maximumPlaintextBytes,
        params: { [constants.ZSTD_d_windowLogMax]: 20 },
        rejectGarbageAfterEnd: true,
      });
    } finally {
      authenticated.fill(0);
    }
  } catch {
    throw new VaultCryptoError("authentication");
  } finally {
    pending?.fill(0);
  }
}

export function open(key: Uint8Array, value: unknown, context: unknown): Buffer {
  requireKey(key);
  return openDecoded(key, decodeEnvelope(value), context);
}

export function parseEnvelope(value: unknown): EncryptedEnvelope {
  const envelope = exactObject(value, ["version", "keyVersion", "nonce", "ciphertext", "tag"]);
  if (
    (envelope.version !== 1 && envelope.version !== 2) ||
    typeof envelope.nonce !== "string" ||
    typeof envelope.ciphertext !== "string" ||
    typeof envelope.tag !== "string"
  ) {
    throw new VaultCryptoError("format");
  }
  const keyVersion = positiveVersion(envelope.keyVersion);
  decodeBytes(envelope.nonce, 12, 12);
  decodeBytes(envelope.ciphertext, maximumPlaintextBytes);
  decodeBytes(envelope.tag, 16, 16);
  return {
    version: envelope.version,
    keyVersion,
    nonce: envelope.nonce,
    ciphertext: envelope.ciphertext,
    tag: envelope.tag,
  };
}

export function deriveSubkey(key: Uint8Array, vaultId: string, purpose: KeyPurpose): Buffer {
  requireKey(key);
  identifier(vaultId);
  return Buffer.from(
    hkdfSync("sha256", key, Buffer.from(vaultId), Buffer.from(`pluma-health/${purpose}`), 32),
  );
}

export function blindIndex(key: Uint8Array, namespace: string, normalizedValue: string): Buffer {
  requireKey(key);
  if (
    !/^[a-z][a-z0-9._/-]{0,127}$/u.test(namespace) ||
    typeof normalizedValue !== "string" ||
    normalizedValue.length > 4096 ||
    !normalizedValue.isWellFormed()
  )
    throw new VaultCryptoError("format");
  return createHmac("sha256", key)
    .update(namespace)
    .update(Buffer.from([0]))
    .update(normalizedValue, "utf8")
    .digest();
}

export function hashEnvelope(context: unknown, envelope: EncryptedEnvelope): Buffer {
  return createHash("sha256")
    .update(canonicalBytes({ context, envelope: parseEnvelope(envelope) }))
    .digest();
}
