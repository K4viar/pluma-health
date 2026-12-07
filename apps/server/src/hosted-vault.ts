import { constants, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { Effect, Schema } from "effect";
import { NativeInitialAdminInputSchema } from "@medsuite/contracts/native-auth";
import { createInitialLocalAdmin } from "@medsuite/server-runtime/native-auth";
import { makeNativeRuntime } from "@medsuite/server-runtime/native-runtime";
import { NativeBackupService } from "@medsuite/server-runtime/native-backup";
import { VaultLifecycleService } from "@medsuite/server-runtime/vault";

export const managedUnlockPath = "/run/secrets/pluma-vault-unlock";
const SecretSchema = Schema.Struct({
  passphrase: Schema.String.check(Schema.isBetweenCodePoints(32, 1024)),
});

// Read a bounded, private regular file, not a command-line argument, environment
// secret, or file inside the portable clinical volume.
export function readManagedUnlockSecret(path = managedUnlockPath): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(8193);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.size > 8192 || stat.size === 0)
      throw new Error("Invalid managed vault secret");
    let used = 0;
    while (used < bytes.length) {
      const n = readSync(fd, bytes, used, bytes.length - used, null);
      if (n === 0) break;
      used += n;
    }
    if (used === 0 || used > 8192) throw new Error("Invalid managed vault secret");
    return Schema.decodeUnknownSync(SecretSchema, { onExcessProperty: "error" })(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used))),
    ).passphrase;
  } finally {
    bytes.fill(0);
    closeSync(fd);
  }
}

export async function provisionHostedVault(
  path: string,
  input: unknown,
  passphrase: string,
  snapshotDirectory: string,
) {
  const admin = Schema.decodeUnknownSync(NativeInitialAdminInputSchema, {
    onExcessProperty: "error",
  })(input);
  if (passphrase === admin.password) throw new Error("Separate vault and account credentials");
  const runtime = makeNativeRuntime(path, { snapshotDirectory });
  try {
    return await runtime.runPromise(
      Effect.gen(function* () {
        const lifecycle = yield* VaultLifecycleService;
        if ((yield* lifecycle.status).state !== "uninitialized")
          throw new Error("Workspace already initialized");
        const created = yield* lifecycle.create(
          {
            masterPassword: passphrase,
            enableOsUnlock: false,
            inactivityTimeoutMinutes: null,
            exposeProfilesOnLan: false,
          },
          (vault) => createInitialLocalAdmin(vault, admin),
        );
        const user = created.prepared!;
        // Creation has already committed. Always return the recovery receipt,
        // even if setting the automatic backup policy encounters a disk error.
        const backupConfigured = yield* (yield* NativeBackupService)
          .setPolicy(
            { id: user.id, name: user.name, role: user.role },
            {
              enabled: true,
              intervalMinutes: 1440,
              intervalEnabled: true,
              onClose: true,
              onLock: true,
              directory: snapshotDirectory,
            },
          )
          .pipe(
            Effect.as(true),
            Effect.catchCause(() => Effect.succeed(false)),
          );
        return { userId: user.id, recoveryKey: created.recoveryKey, backupConfigured };
      }),
    );
  } finally {
    await runtime.dispose();
  }
}
