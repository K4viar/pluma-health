import { Schema, Struct } from "effect";
import { NativeCheckpointSchema } from "@pluma/contracts/vault-jobs";
import {
  canonicalBytes,
  decodeDeviceSignature,
  devicePublicKeyLength,
  deviceSignatureBytes,
  parseEnvelope,
} from "@pluma/vault-crypto";
import type { EncryptedEnvelope } from "@pluma/vault-crypto";
import type { JsonValue } from "@pluma/contracts/shared";
import { ActorIdString, UuidString } from "@pluma/contracts/schema";

export class VaultError extends Error {
  constructor(
    readonly code:
      "integrity" | "schema" | "conflict" | "projection" | "readonly" | "closed" | "input",
  ) {
    super(`Vault operation refused: ${code}`);
    this.name = "VaultError";
  }
}

export const Positive = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
export const Hash = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u));
export const StreamResolutionType = "StreamResolved.v1";
const MergeParents = Schema.Array(Hash).check(Schema.isMinLength(1));
const DevicePublicKey = Schema.String.check(
  Schema.isPattern(new RegExp(`^[A-Za-z0-9_-]{${devicePublicKeyLength}}$`, "u")),
);
export const DeviceSignature = NativeCheckpointSchema.fields.signature;
const Namespace = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9._/-]{0,127}$/u));
let canonicalDecodeMaxBytes: number | null = null;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const schemaDecoders = new WeakMap<object, (input: unknown) => unknown>();

const Json = Schema.declare<JsonValue>((value): value is JsonValue => {
  // When validating a parsed tree already proven canonical by decodeCanonical
  // within the 1 MiB payload ceiling, every subtree is guaranteed valid JSON
  // within bounds without re-canonicalizing it a second time.
  if (canonicalDecodeMaxBytes !== null && canonicalDecodeMaxBytes <= 1048576) return true;
  try {
    canonicalBytes(value, 1048576);
    return true;
  } catch {
    return false;
  }
});

export const CommandSchema = Schema.Struct({
  scopeId: Schema.NullOr(UuidString),
  streamId: Schema.NullOr(UuidString),
  expectedHead: Schema.NullOr(Hash),
  mergeParents: Schema.optionalKey(MergeParents),
  type: Schema.String.check(
    Schema.isPattern(/^[A-Za-z][A-Za-z0-9]*\.v[1-9][0-9]*$/u),
    Schema.isMaxLength(128),
  ),
  schemaVersion: Positive,
  requestId: UuidString,
  actorId: ActorIdString,
  payload: Json,
});
export type AppendCommand = (typeof CommandSchema)["Type"];

const HeaderSchema = Schema.Struct({
  vaultId: UuidString,
  envelopeVersion: Schema.Literal(1),
  schemaVersion: Positive,
  factId: UuidString,
  streamId: UuidString,
  streamSeq: Positive,
  previousStreamHash: Schema.optionalKey(Schema.NullOr(Hash)),
  mergeParents: Schema.optionalKey(MergeParents),
  scopeId: UuidString,
  keyId: UuidString,
  keyVersion: Positive,
  deviceId: UuidString,
  deviceSeq: Positive,
  previousDeviceHash: Schema.NullOr(Hash),
  typeToken: Hash,
});
export type FactHeader = (typeof HeaderSchema)["Type"];
export const ContentSchema = Schema.Struct({
  type: CommandSchema.fields.type,
  actorId: ActorIdString,
  requestId: UuidString,
  requestFingerprint: Hash,
  recordedAt: Schema.String.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u),
  ),
  payload: Json,
});
export type FactContent = (typeof ContentSchema)["Type"];
export interface DecodedFact {
  readonly header: FactHeader;
  readonly content: FactContent;
  readonly contentHash: string;
}

export const ProjectionSchema = Schema.Struct({
  value: Json,
  lookups: Schema.Array(
    Schema.Struct({
      namespace: Namespace,
      value: Schema.String.check(Schema.isMaxLength(4096)),
      unique: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(64)),
});
export type Projection = (typeof ProjectionSchema)["Type"];
export interface ProjectionReducer {
  readonly version: number;
  reduce(previous: Projection | null, fact: DecodedFact): Projection;
}

const ResultSchema = Schema.Struct({
  factId: UuidString,
  scopeId: UuidString,
  streamId: UuidString,
  head: Hash,
  streamSeq: Positive,
});
export type AppendResult = (typeof ResultSchema)["Type"];
export const RequestContentSchema = Schema.Struct({ fingerprint: Hash, result: ResultSchema });
export const ProjectionRecordSchema = Schema.Struct({
  vaultId: UuidString,
  streamId: UuidString,
  scopeId: UuidString,
  keyId: UuidString,
  keyVersion: Positive,
  throughFactHash: Hash,
  reducerVersion: Positive,
  envelope: Schema.Unknown,
});
const FactRecordSchema = Schema.Struct({
  header: HeaderSchema,
  envelope: Schema.Unknown,
  contentHash: Hash,
  signature: DeviceSignature,
});
export interface StoredFact {
  header: FactHeader;
  envelope: EncryptedEnvelope;
  contentHash: string;
  signature: string;
}
export const DescriptorSchema = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  deviceId: UuidString,
  schemaHash: Hash,
  recovery: Schema.Unknown,
  mode: Schema.Literals(["working", "snapshot"]),
  authentication: Hash,
});
export type Descriptor = (typeof DescriptorSchema)["Type"];
export const DeviceAuthorizationSchema = Schema.Struct({
  deviceId: UuidString,
  publicKey: DevicePublicKey,
  issuerDeviceId: UuidString,
  signature: DeviceSignature,
});
export type DeviceAuthorization = (typeof DeviceAuthorizationSchema)["Type"];

const LocalDeviceSchema = Schema.Struct({
  deviceId: UuidString,
  publicKey: DevicePublicKey,
  privateKey: Schema.Unknown,
  activationState: Schema.Literals(["active", "import-pending"]),
  previousDeviceId: Schema.NullOr(UuidString),
  importContentHash: Schema.NullOr(Hash),
  authorization: Schema.optionalKey(DeviceAuthorizationSchema),
});
type LocalDevice = typeof LocalDeviceSchema.Type;
const RootDeviceSchema = LocalDeviceSchema.mapFields(Struct.omit(["authorization"]));
const EnrolledDeviceSchema = Schema.Struct({
  ...LocalDeviceSchema.fields,
  authorization: DeviceAuthorizationSchema.mapFields(Struct.omit(["signature"])),
  signature: DeviceSignature,
});
export const PatientKeySchema = Schema.Struct({
  vaultId: UuidString,
  scopeId: UuidString,
  keyId: UuidString,
  keyVersion: Positive,
  wrappingVersion: Positive,
  envelope: Schema.Unknown,
});
export const CheckpointBodySchema = NativeCheckpointSchema.mapFields(Struct.omit(["signature"]));
export type CheckpointBody = (typeof CheckpointBodySchema)["Type"];
export const CheckpointSchema = NativeCheckpointSchema;
export type SignedCheckpoint = (typeof CheckpointSchema)["Type"];

export function decode<A, I>(schema: Schema.Codec<A, I>, value: unknown): A {
  try {
    let cached = schemaDecoders.get(schema);
    if (!cached) {
      cached = Schema.decodeUnknownSync(schema, { onExcessProperty: "error" });
      schemaDecoders.set(schema, cached);
    }
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- WeakMap erases schema type parameters, but each entry is populated by Schema.decodeUnknownSync(schema).
    return cached(value) as A;
  } catch {
    throw new VaultError("integrity");
  }
}

export function decodeCanonical<A, I>(schema: Schema.Codec<A, I>, bytes: Uint8Array): A {
  try {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > 2097152)
      throw new VaultError("integrity");
    const value: unknown = JSON.parse(utf8Decoder.decode(bytes));
    const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!canonicalBytes(value).equals(view)) throw new VaultError("integrity");
    const previous = canonicalDecodeMaxBytes;
    canonicalDecodeMaxBytes = bytes.byteLength;
    try {
      return decode(schema, value);
    } finally {
      canonicalDecodeMaxBytes = previous;
    }
  } catch {
    throw new VaultError("integrity");
  }
}

const UnsignedRecord = Schema.Record(Schema.String, Schema.Unknown);

export function encodeSignedRecord({ signature, ...body }: { signature: string }): Buffer {
  return Buffer.concat([
    decodeDeviceSignature(signature),
    canonicalBytes(body, 2097152 - deviceSignatureBytes),
  ]);
}

export function decodeSignedRecord<A, I>(schema: Schema.Codec<A, I>, bytes: Uint8Array): A {
  if (bytes.length <= deviceSignatureBytes || bytes.length > 2097152)
    throw new VaultError("integrity");
  const body = decodeCanonical(UnsignedRecord, bytes.subarray(deviceSignatureBytes));
  if (Object.hasOwn(body, "signature")) throw new VaultError("integrity");
  return decode(schema, {
    ...body,
    signature: Buffer.from(bytes.subarray(0, deviceSignatureBytes)).toString("base64url"),
  });
}

export function encodeDeviceRecord(value: LocalDevice | DeviceAuthorization): Buffer {
  if (!("privateKey" in value)) return Buffer.concat([Buffer.of(2), encodeSignedRecord(value)]);
  if (!value.authorization) return Buffer.concat([Buffer.of(0), canonicalBytes(value)]);
  const { signature, ...authorization } = value.authorization;
  const enrolled = { ...value, authorization, signature };
  return Buffer.concat([Buffer.of(1), encodeSignedRecord(enrolled)]);
}

export function decodeDeviceRecord(bytes: Uint8Array): LocalDevice | DeviceAuthorization {
  const record = bytes.subarray(1);
  switch (bytes[0]) {
    case 0:
      return decodeCanonical(RootDeviceSchema, record);
    case 1: {
      const { signature, authorization, ...identity } = decodeSignedRecord(
        EnrolledDeviceSchema,
        record,
      );
      return { ...identity, authorization: { ...authorization, signature } };
    }
    case 2:
      return decodeSignedRecord(DeviceAuthorizationSchema, record);
    default:
      throw new VaultError("integrity");
  }
}

export function decodeLocalDeviceRecord(bytes: Uint8Array): LocalDevice {
  const value = decodeDeviceRecord(bytes);
  if (!("privateKey" in value)) throw new VaultError("integrity");
  return value;
}

export function decodeFact(bytes: Uint8Array): StoredFact {
  const value = decodeSignedRecord(FactRecordSchema, bytes);
  return { ...value, envelope: parseEnvelope(value.envelope) };
}

export function decodeWireFact(bytes: Uint8Array): StoredFact {
  const value = decodeCanonical(FactRecordSchema, bytes);
  return { ...value, envelope: parseEnvelope(value.envelope) };
}

export function factContext(header: FactHeader) {
  return { purpose: "clinical-fact/v1", ...header };
}
export function checkpointBytes(checkpoint: CheckpointBody): Buffer {
  return canonicalBytes({ purpose: "checkpoint/v2", ...checkpoint });
}
