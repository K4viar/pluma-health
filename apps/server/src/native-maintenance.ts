import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { validateNativeGraph } from "@pluma/projections/integrity";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import {
  prepareImportedIdentity,
  readVaultSyncedMeta,
  recoverLocalAdminPassword,
  toVaultPublicProfiles,
  validateStoredIdentity,
} from "@pluma/server-runtime/native-auth";
import {
  buildVaultMetaForKey,
  createSystemOsKeyring,
  vaultMetaPath,
  writeVaultMetaAtomic,
} from "@pluma/server-runtime/vault-manager";
import { newId } from "@pluma/shared/ids";
import {
  acquireVaultLease,
  openVault,
  publishSnapshot,
  restoreSnapshot,
} from "@pluma/vault-store";

const passphraseSchema = Schema.String.check(Schema.isBetweenCodePoints(12, 1024));
const recoveryInput = Schema.Struct({
  recoveryPassphrase: passphraseSchema,
  email: Schema.optional(
    Schema.String.check(
      Schema.isPattern(
        /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/u,
      ),
    ),
  ),
  userId: Schema.optional(Schema.String.check(Schema.isBetweenCodePoints(1, 200))),
  newPassword: Schema.String.check(Schema.isBetweenCodePoints(8, 128)),
  reason: Schema.Trim.check(Schema.isBetweenCodePoints(5, 500)),
});
const strict = { onExcessProperty: "error" } as const;
const decodeRecovery = Schema.decodeUnknownSync(recoveryInput, strict);
const decodeRestore = Schema.decodeUnknownSync(
  Schema.Struct({ passphrase: passphraseSchema }),
  strict,
);

export async function protectedInput(): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for await (const chunk of Bun.stdin.stream()) {
      total += chunk.byteLength;
      if (total > 8192) {
        chunk.fill(0);
        throw new Error("input");
      }
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } finally {
      bytes.fill(0);
    }
  } finally {
    for (const chunk of chunks) chunk.fill(0);
  }
}

export async function recoverNativeAdministrator(
  path: string,
  input: unknown,
  snapshotDirectory?: string,
) {
  const data = decodeRecovery(input);
  const lease = acquireVaultLease(path);
  try {
    const vault = await openVault(path, data.recoveryPassphrase);
    try {
      validateNativeGraph(vault);
      await validateStoredIdentity(vault, true);
      const directory = resolve(snapshotDirectory ?? join(dirname(path), "snapshots"));
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const safety = await publishSnapshot(vault, directory, directory);
      if (vault.snapshotSealed()) vault.beginSnapshotImport();
      const pending = vault.pendingImport();
      if (pending) {
        await prepareImportedIdentity(vault);
        vault.appendSystem(
          prepareSystemAudit(
            {
              type: "DeviceEnrolled.v1",
              actor: null,
              data: { deviceId: pending.deviceId, previousDeviceId: pending.previousDeviceId },
            },
            newId(),
          ),
          nativeSystemAuditReducer,
        );
      }
      const recovered = await recoverLocalAdminPassword(vault, {
        email: data.email,
        userId: data.userId,
        newPassword: data.newPassword,
        reason: data.reason,
      });
      vault.verify();
      return {
        ok: true,
        userId: recovered.userId,
        revokedSessions: recovered.revokedSessions,
        safetyFileName: basename(safety.path),
        safetySha256: safety.sha256,
      };
    } finally {
      vault.close();
    }
  } finally {
    lease.close();
  }
}

export async function restoreNativeCopy(source: string, destination: string, input: unknown) {
  const { passphrase } = decodeRestore(input);
  const metaPath = vaultMetaPath(destination);
  if (existsSync(metaPath)) throw new Error("Escolha uma pasta nova para restaurar o cofre.");
  const restored = await restoreSnapshot(source, passphrase, destination, {
    validate: async (vault) => {
      validateNativeGraph(vault);
      await validateStoredIdentity(vault, true);
    },
  });
  let published = false;
  try {
    const opened = await openVault(destination, passphrase, { readonly: true });
    const { built, recoveryKeyPreserved } = await (async () => {
      try {
        const synced = readVaultSyncedMeta(opened);
        const recoveryKeyPreservedLocal = synced.recoveryKeyEnvelope?.vaultId === opened.vaultId;
        const builtLocal = await opened.withMasterKey((vmk) =>
          buildVaultMetaForKey({
            vaultId: opened.vaultId,
            vmk,
            masterPassword: passphrase,
            enableOsUnlock: false,
            inactivityTimeoutMinutes: synced.inactivityTimeoutMinutes,
            exposeProfilesOnLan: synced.exposeProfilesOnLan,
            publicProfiles: toVaultPublicProfiles(opened),
            existingRecoveryKeyEnvelope: synced.recoveryKeyEnvelope,
            osKeyring: createSystemOsKeyring(),
          }),
        );
        return { built: builtLocal, recoveryKeyPreserved: recoveryKeyPreservedLocal };
      } finally {
        opened.close();
      }
    })();
    writeVaultMetaAtomic(metaPath, built.meta, { exclusive: true });
    published = true;
    return {
      ok: true,
      vaultId: restored.checkpoint.vaultId,
      sha256: restored.sha256,
      sourceSha256: restored.sourceSha256,
      recoveryKeyPreserved,
      ...(built.recoveryKey ? { recoveryKey: built.recoveryKey } : {}),
    };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new Error("Escolha uma pasta nova para restaurar o cofre.", { cause: error });
    throw error;
  } finally {
    if (!published) rmSync(destination, { force: true });
  }
}
