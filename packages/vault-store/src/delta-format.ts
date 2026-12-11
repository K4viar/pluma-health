import { UuidString } from "@pluma/contracts/schema";
import { canonicalBytes, verifyBytes } from "@pluma/vault-crypto";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import { Schema } from "effect";
import {
  ContentSchema,
  DeviceAuthorizationSchema,
  Hash,
  Positive,
  VaultError,
  decode,
} from "./format";

export const deltaFormatVersion = 3 as const;
const magic = Buffer.from("PLUMADELTA\x03", "ascii");
const commitmentBytes = 32;
const lengthBytes = 4;
const tagBytes = 16;
const headerLimit = 512 * 1024;
export const maximumDeltaBytes = 64 * 1024 * 1024;
const bodyLimit =
  maximumDeltaBytes - headerLimit - magic.length - lengthBytes - tagBytes - commitmentBytes;
const HexHash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const PublicKey = DeviceAuthorizationSchema.fields.publicKey;

const DeltaHeaderSchema = Schema.Struct({
  version: Schema.Literal(deltaFormatVersion),
  vaultId: UuidString,
  sourceDeviceId: UuidString,
  sourcePublicKey: PublicKey,
  fromDeviceSeq: Positive,
  throughDeviceSeq: Positive,
  previousDeviceHash: Schema.NullOr(Hash),
  throughDeviceHash: Hash,
  merkleRoot: Hash,
  includedScopes: Schema.Array(UuidString),
  referencedBlobs: Schema.Array(Schema.Struct({ id: UuidString, sha256: HexHash })),
  createdAt: ContentSchema.fields.recordedAt,
  bodySha256: HexHash,
});
const SignedHeader = Schema.Struct({
  ...DeltaHeaderSchema.fields,
  signature: DeviceAuthorizationSchema.fields.signature,
});
export type DeltaHeader = (typeof SignedHeader)["Type"];
export type DeltaHeaderFields = Omit<DeltaHeader, "signature" | "bodySha256">;

const DeltaBlobSchema = Schema.Struct({
  id: UuidString,
  manifest: Schema.String,
  chunks: Schema.Array(Schema.Struct({ contentHash: Hash, record: Schema.String })),
});
export type DeltaBlob = (typeof DeltaBlobSchema)["Type"];
const BodySchema = Schema.Struct({
  key_envelopes: Schema.Array(Schema.String),
  device_identities: Schema.Array(DeviceAuthorizationSchema),
  facts: Schema.Array(Schema.String),
  blobs: Schema.Array(DeltaBlobSchema),
});
export type DeltaBody = (typeof BodySchema)["Type"];

export const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");

function canonicalValue<A, I>(schema: Schema.Codec<A, I>, bytes: Uint8Array, maximum: number): A {
  if (bytes.byteLength > maximum) throw new VaultError("integrity");
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!canonicalBytes(value, maximum).equals(bytes)) throw new VaultError("integrity");
  return decode(schema, value);
}

function headerBytes(header: Omit<DeltaHeader, "signature">) {
  return canonicalBytes(
    { purpose: `plumadelta-header/v${header.version}`, ...header },
    headerLimit,
  );
}

function packageCommitment(key: Buffer, ...parts: Buffer[]) {
  const mac = createHmac("sha256", key).update("plumadelta-commitment/v3\0");
  for (const part of parts) mac.update(part);
  return mac.digest();
}

function packageKey(key: Buffer, commitment: Buffer) {
  return createHmac("sha256", key)
    .update("plumadelta-package-key/v3\0")
    .update(commitment)
    .digest();
}

function publicationId(key: Buffer, unsignedHeader: Buffer): string {
  return createHmac("sha256", key)
    .update("plumadelta-publication/v3\0")
    .update(unsignedHeader)
    .digest("hex");
}

export function encodeDelta(
  fields: DeltaHeaderFields,
  body: DeltaBody,
  key: Buffer,
  sign: (message: Buffer) => string,
): { bytes: Buffer; publicationId: string } {
  const plaintext = canonicalBytes(body, bodyLimit);
  try {
    const header = { ...fields, version: deltaFormatVersion, bodySha256: sha256(plaintext) };
    const message = headerBytes(header);
    const signed = canonicalBytes({ ...header, signature: sign(message) }, headerLimit);
    const size = Buffer.alloc(lengthBytes);
    size.writeUInt32BE(signed.length);
    const commitment = packageCommitment(key, size, signed, plaintext);
    const prefix = Buffer.concat([magic, commitment]);
    const derived = packageKey(key, commitment);
    try {
      const cipher = createCipheriv("aes-256-gcm", derived, Buffer.alloc(12), {
        authTagLength: tagBytes,
      });
      cipher.setAAD(prefix);
      return {
        publicationId: publicationId(key, message),
        bytes: Buffer.concat([
          prefix,
          cipher.update(size),
          cipher.update(signed),
          cipher.update(plaintext),
          cipher.final(),
          cipher.getAuthTag(),
        ]),
      };
    } finally {
      derived.fill(0);
    }
  } finally {
    plaintext.fill(0);
  }
}

function splitHeader(bytes: Buffer) {
  if (bytes.length <= lengthBytes) throw new VaultError("integrity");
  const size = bytes.readUInt32BE(0);
  const end = lengthBytes + size;
  if (!size || size > headerLimit || end >= bytes.length) throw new VaultError("integrity");
  return [bytes.subarray(lengthBytes, end), bytes.subarray(end)] as const;
}

function readHeader(bytes: Buffer) {
  const header = canonicalValue(SignedHeader, bytes, headerLimit);
  const { signature, ...fields } = header;
  const message = headerBytes(fields);
  if (!verifyBytes(header.sourcePublicKey, message, signature)) throw new VaultError("integrity");
  return { header, message };
}

function readBody(header: DeltaHeader, bytes: Buffer, limit: number) {
  if (bytes.length > limit || sha256(bytes) !== header.bodySha256)
    throw new VaultError("integrity");
  return { header, body: canonicalValue(BodySchema, bytes, limit) };
}

function decryptPackage<T>(
  encrypted: Buffer,
  derived: Buffer,
  aad: Buffer,
  read: (plaintext: Buffer) => T,
): T {
  let plaintext: Buffer | undefined;
  try {
    if (encrypted.length <= tagBytes) throw new VaultError("integrity");
    const cipher = createDecipheriv("aes-256-gcm", derived, Buffer.alloc(12), {
      authTagLength: tagBytes,
    });
    cipher.setAAD(aad);
    cipher.setAuthTag(encrypted.subarray(-tagBytes));
    plaintext = cipher.update(encrypted.subarray(0, -tagBytes));
    cipher.final();
    return read(plaintext);
  } finally {
    derived.fill(0);
    plaintext?.fill(0);
  }
}

export function decodeDelta(
  bytes: Buffer,
  key: Buffer,
): { header: DeltaHeader; body: DeltaBody; publicationId: string } {
  try {
    const end = magic.length + commitmentBytes;
    if (
      bytes.length <= end + tagBytes ||
      bytes.length > maximumDeltaBytes ||
      !bytes.subarray(0, magic.length).equals(magic)
    )
      throw new VaultError("integrity");
    const prefix = bytes.subarray(0, end);
    const commitment = prefix.subarray(magic.length);
    return decryptPackage(bytes.subarray(end), packageKey(key, commitment), prefix, (plain) => {
      if (!timingSafeEqual(commitment, packageCommitment(key, plain)))
        throw new VaultError("integrity");
      const [encodedHeader, body] = splitHeader(plain);
      const { header, message } = readHeader(encodedHeader);
      return { ...readBody(header, body, bodyLimit), publicationId: publicationId(key, message) };
    });
  } catch {
    throw new VaultError("integrity");
  }
}
