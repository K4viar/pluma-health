import { UuidString } from "@pluma/contracts/schema";
import { Schema } from "effect";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  VaultInactivityTimeoutSchema,
  VaultLifecycleError,
  VaultPublicProfileSchema,
} from "@pluma/contracts/vault";
import { newId } from "@pluma/shared/ids";

const EncryptedEnvelopeSchema = Schema.Struct({
  version: Schema.Literal(1),
  keyVersion: Schema.Int.check(Schema.isGreaterThan(0)),
  nonce: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ciphertext: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  tag: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

const Argon2KdfSchema = Schema.Struct({
  algorithm: Schema.Literal("argon2id"),
  version: Schema.Literal(19),
  memoryKiB: Schema.Int.check(Schema.isBetween({ minimum: 16384, maximum: 262144 })),
  passes: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 12 })),
  parallelism: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
  keylen: Schema.Literal(32),
  salt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

export const PasswordKeyEnvelopeSchema = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  kdf: Argon2KdfSchema,
  envelope: EncryptedEnvelopeSchema,
});

const OsKeyringEnvelopeSchema = Schema.Struct({
  version: Schema.Literal(1),
  vaultId: UuidString,
  keyId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  service: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  account: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  envelope: EncryptedEnvelopeSchema,
});

export const VaultMetaSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  vaultId: UuidString,
  createdAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  updatedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  envelopes: Schema.Struct({
    masterPassword: PasswordKeyEnvelopeSchema,
    recoveryKey: PasswordKeyEnvelopeSchema,
    osKeyring: Schema.NullOr(OsKeyringEnvelopeSchema),
  }),
  publicProfiles: Schema.Array(VaultPublicProfileSchema),
  inactivityTimeoutMinutes: VaultInactivityTimeoutSchema,
  exposeProfilesOnLan: Schema.Boolean,
});

export type VaultMeta = typeof VaultMetaSchema.Type;
export type OsKeyringMetaEnvelope = typeof OsKeyringEnvelopeSchema.Type;

export function vaultMetaPath(vaultPath: string): string {
  return join(dirname(resolve(vaultPath)), "vault.meta.json");
}

export function syncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(directory, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function parseVaultMeta(raw: unknown): VaultMeta {
  try {
    return Schema.decodeUnknownSync(VaultMetaSchema, { onExcessProperty: "error" })(raw);
  } catch {
    throw new VaultLifecycleError({
      code: "unavailable",
      message: "Os metadados do cofre (vault.meta.json) estão inválidos ou corrompidos.",
    });
  }
}

export function readVaultMeta(metaPath: string): VaultMeta | null {
  if (!existsSync(metaPath)) return null;
  let fd: number;
  try {
    fd = openSync(metaPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new VaultLifecycleError({
      code: "unavailable",
      message: "Não foi possível ler os metadados do cofre.",
    });
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 2 || stat.size > 1024 * 1024) {
      throw new VaultLifecycleError({
        code: "unavailable",
        message: "Arquivo de metadados do cofre inválido.",
      });
    }
    const text = readFileSync(fd, "utf8");
    const parsed: unknown = JSON.parse(text);
    return parseVaultMeta(parsed);
  } catch (error) {
    if (error instanceof VaultLifecycleError) throw error;
    throw new VaultLifecycleError({
      code: "unavailable",
      message: "Os metadados do cofre (vault.meta.json) estão inválidos ou corrompidos.",
    });
  } finally {
    closeSync(fd);
  }
}

function writeAndFsyncTempFile(targetPath: string, payload: string): string {
  const tempPath = `${targetPath}.tmp.${newId()}`;
  const fd = openSync(tempPath, "wx", 0o600);
  try {
    writeFileSync(fd, payload, "utf8");
    fsyncSync(fd);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  } finally {
    closeSync(fd);
  }
  return tempPath;
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function atomicRenameOver(tempPath: string, targetPath: string): void {
  const maxAttempts = process.platform === "win32" ? 5 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      renameSync(tempPath, targetPath);
      return;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error && typeof error.code === "string"
          ? error.code
          : "";
      const retryableWindowsLock =
        process.platform === "win32" &&
        (code === "EPERM" || code === "EBUSY" || code === "EACCES") &&
        attempt < maxAttempts;
      if (!retryableWindowsLock) throw error;
      sleepSyncMs(25 * attempt);
    }
  }
}

export function writeVaultMetaAtomic(
  metaPath: string,
  meta: VaultMeta,
  options: { exclusive?: boolean } = {},
): void {
  const validated = parseVaultMeta(meta);
  const directory = dirname(resolve(metaPath));
  const payload = JSON.stringify(validated, null, 2) + "\n";

  const tempPath = writeAndFsyncTempFile(metaPath, payload);
  let linked = false;
  try {
    if (options.exclusive) {
      linkSync(tempPath, metaPath);
      linked = true;
    } else atomicRenameOver(tempPath, metaPath);
    syncDirectory(directory);
  } catch (error) {
    if (linked) rmSync(metaPath, { force: true });
    throw error;
  } finally {
    rmSync(tempPath, { force: true });
  }
}
