import { createHash, X509Certificate } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Schema } from "effect";
import type { BirdIdConfig } from "@medsuite/vault-crypto/birdid";
import type { RemoteSigningAttempt } from "@medsuite/vault-crypto/remote-signing";
import type { PadesTrust } from "@medsuite/vault-crypto/pades-cms";

// ITI AC-Raiz repository, verified 2026-12-05. Excludes expired, revoked, TLS and code-signing roots.
const rootPins = new Set([
  "f0c15afd258fb674e7a96e1a50ff873149364b9ec70d4d93c7a9f1eb6060d020",
  "caa53fc6091c6951887c976e378f6ef89aa6377c55d97b6475422b71ed7e9b17",
  "3bdb9b509352f1d3d71c2bf64d9a38a4e6cebda27809d77f7ac476cbde6e314a",
  "5657e70580eb678983f3ed7dfce091d84cae6549389a47fccda8d0e4dc2cf576",
  "d8478e37ce19c690cf657381e68fe600e4e1a042536830f06847e03e554c4b01",
  "2b07d0bc02c4a6e0478ed22d0d99e8f97e1827b269097696a7feb6aad30c3ac8",
]);
const configSchema = Schema.Struct({
  channel: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,200}$/u)),
  callbackUri: Schema.String,
  selfEnrollment: Schema.optionalKey(Schema.Boolean),
  physicians: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        vaultId: Schema.String,
        userId: Schema.String,
        cpf: Schema.String.check(Schema.isPattern(/^\d{11}$/u)),
        crm: Schema.String.check(Schema.isMinLength(1)),
      }),
    ),
  ),
  roots: Schema.optionalKey(Schema.Array(Schema.String)),
  intermediates: Schema.optionalKey(Schema.Array(Schema.String)),
  crls: Schema.optionalKey(Schema.Array(Schema.String)),
});
function boundedRead(file: string, max: number): Buffer {
  if (!isAbsolute(file)) throw new Error("Absolute paths required");
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > max) throw new Error("Invalid file");
  const bytes = readFileSync(file);
  if (bytes.length > max) throw new Error("Invalid file");
  return bytes;
}
export interface VidaasConfiguration {
  channel: string;
  callbackUri: string;
  physicians: readonly { vaultId: string; userId: string; cpf: string; crm: string }[];
  selfEnrollment?: boolean;
  trust?: PadesTrust;
  fetcher?: (url: URL, init: RequestInit) => Promise<Response>;
  createAttempt?: (physicianCpf: string) => RemoteSigningAttempt;
  birdid?: BirdIdConfig;
  safeid?: BirdIdConfig;
}
export function readVidaasConfiguration(
  path = process.env.PLUMA_VIDAAS_CONFIG,
): VidaasConfiguration | null {
  if (!path) return null;
  try {
    const config = Schema.decodeUnknownSync(configSchema)(
      JSON.parse(boundedRead(path, 256 * 1024).toString("utf8")),
    );
    const callback = new URL(config.callbackUri);
    if (
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.hash ||
      callback.search
    )
      return null;
    const physicians = config.physicians ?? [];
    if (
      physicians.length > 1000 ||
      new Set(physicians.map((p) => p.vaultId + ":" + p.userId)).size !== physicians.length ||
      new Set(physicians.map((p) => p.vaultId + ":" + p.cpf)).size !== physicians.length ||
      (!config.selfEnrollment && !physicians.length)
    )
      return null;
    let trust: PadesTrust | undefined;
    if (config.roots || config.intermediates || config.crls) {
      // A partial or invalid offline trust configuration must not silently fall back to discovery.
      if (
        !config.roots?.length ||
        config.roots.length > 16 ||
        !config.intermediates ||
        config.intermediates.length > 32 ||
        !config.crls?.length ||
        config.crls.length > 32
      )
        return null;
      const roots = config.roots.map((file) => new X509Certificate(boundedRead(file, 32768)).raw);
      if (roots.some((root) => !rootPins.has(createHash("sha256").update(root).digest("hex"))))
        return null;
      const intermediates = config.intermediates.map(
        (file) => new X509Certificate(boundedRead(file, 32768)).raw,
      );
      const crls = config.crls.map((file) => boundedRead(file, 16 * 1024 * 1024));
      trust = { roots, intermediates, crls };
    }
    return {
      channel: config.channel,
      callbackUri: config.callbackUri,
      physicians,
      selfEnrollment: config.selfEnrollment === true,
      ...(trust ? { trust } : {}),
    };
  } catch {
    return null;
  }
}

const birdSchema = Schema.Struct({
  clientId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  clientSecret: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  callbackUri: Schema.String,
  selfEnrollment: Schema.Literal(true),
});
/** Independent operator-owned credentials; never bundled in distributed builds. */
export function readBirdIdConfiguration(
  path = process.env.PLUMA_BIRDID_CONFIG,
  provider: "birdid" | "safeid" = "birdid",
): VidaasConfiguration | null {
  if (!path) return null;
  try {
    const config = Schema.decodeUnknownSync(birdSchema)(
      JSON.parse(boundedRead(path, 16384).toString("utf8")),
    );
    const callback = new URL(config.callbackUri);
    if (
      callback.protocol !== "https:" ||
      callback.username ||
      callback.password ||
      callback.search ||
      callback.hash
    )
      return null;
    return {
      channel: config.clientId,
      callbackUri: config.callbackUri,
      physicians: [],
      selfEnrollment: true,
      [provider]: {
        ...(provider === "safeid" ? { provider: "safeid" as const } : {}),
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        callbackUri: config.callbackUri,
      },
    };
  } catch {
    return null;
  }
}
export function readRemoteSigningConfiguration(
  provider: "vidaas" | "birdid" | "safeid" = "vidaas",
) {
  return provider === "safeid"
    ? readBirdIdConfiguration(process.env.PLUMA_SAFEID_CONFIG ?? "", "safeid")
    : provider === "birdid"
      ? readBirdIdConfiguration()
      : readVidaasConfiguration();
}
