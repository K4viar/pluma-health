import { createHmac, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";
import { canonicalBytes } from "@pluma/vault-crypto";
import { UuidString } from "@pluma/contracts/schema";
import { decodeCanonical, VaultError } from "./format";

const digest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const payload = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  deviceId: UuidString,
  schemaHash: Schema.String,
  image: digest,
  logical: digest,
  policy: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  frontier: Schema.Array(Schema.Union([Schema.Null, Schema.String])).check(Schema.isMaxLength(53)),
});
const envelope = Schema.Struct({ body: payload, tag: digest });
type Seal = typeof payload.Type;
const maximumBytes = 8192;

function tag(key: Buffer, body: Seal) {
  return createHmac("sha256", key).update(canonicalBytes(body, maximumBytes)).digest();
}

export function decodeVerificationSeal(bytes: Buffer, key: Buffer): Seal {
  const record = decodeCanonical(envelope, bytes);
  if (!timingSafeEqual(tag(key, record.body), Buffer.from(record.tag, "hex")))
    throw new VaultError("integrity");
  return record.body;
}

export function encodeVerificationSeal(body: Seal, key: Buffer): Buffer {
  return canonicalBytes({ body, tag: tag(key, body).toString("hex") }, maximumBytes);
}
