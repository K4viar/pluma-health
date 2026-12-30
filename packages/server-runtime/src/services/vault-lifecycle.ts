import { Context, Effect, Layer, Semaphore } from "effect";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import type { NativeSystemEvent } from "@pluma/contracts/native-audit";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import type { VaultSecuritySettingsInput, VaultStatus } from "@pluma/contracts/vault";
import { getClinicalRecord } from "@pluma/projections/record";
import { validateNativeVaultOnOpen } from "@pluma/projections/integrity";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import { newId } from "@pluma/shared/ids";
import { clearLabReviews } from "../native-clinical/lab-review";
import { clearDocumentReviews } from "../native-clinical/document-review";
import { recoverVaultCreation } from "../vault/creation";
import { acquireVaultLease, openVault, readCheckpoint } from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";
import { enrollImportedDevice, validateStoredIdentity } from "../auth/import-policy";
import { toVaultPublicProfiles } from "../auth/local-auth";
import { EventBusService } from "../events/event-bus";
import { VaultManager } from "../vault/manager";
import type { CreateVaultManagerInput, VaultManagerOptions } from "../vault/manager";
import { readVaultMeta } from "../vault/meta-store";
import {
  beginVaultReplacement,
  finishVaultReplacement,
  recoverVaultReplacement,
} from "./native-vault-files";

export interface VaultReplacement<A> {
  readonly path: string;
  readonly passphrase: string;
  readonly jobId: string;
  readonly beforePublish: (vault: Vault) => Promise<A>;
}

export interface VaultLifecycleOptions extends VaultManagerOptions {
  readonly checkpointPath?: string;
}

export interface VaultLifecycleServiceShape {
  readonly status: Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly create: <A = undefined>(
    input: string | CreateVaultManagerInput,
    initialize?: (vault: Vault) => Promise<A>,
  ) => Effect.Effect<
    { status: VaultStatus; recoveryKey: string; prepared: A | undefined },
    VaultLifecycleError
  >;
  readonly unlock: (passphrase: string) => Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly unlockWithOsKeyring: Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly unlockWithRecoveryKey: (
    recoveryKey: string,
    newMasterPassword: string,
  ) => Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly tryAutoUnlockOnStartup: Effect.Effect<boolean>;
  readonly rotateMasterPassword: (
    actor: NativeActor,
    currentPassword: string,
    newPassword: string,
  ) => Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly regenerateRecoveryKey: (
    actor: NativeActor,
    currentPassword: string,
  ) => Effect.Effect<{ recoveryKey: string; status: VaultStatus }, VaultLifecycleError>;
  readonly setOsUnlock: (
    actor: NativeActor,
    currentPassword: string,
    enabled: boolean,
  ) => Effect.Effect<VaultStatus, VaultLifecycleError>;
  readonly setSecuritySettings: (
    actor: NativeActor,
    input: VaultSecuritySettingsInput,
  ) => Effect.Effect<VaultStatus, VaultLifecycleError, EventBusService>;
  readonly syncPublicProfiles: Effect.Effect<void>;
  readonly generationSignal: (vault: Vault) => AbortSignal;
  readonly withVault: <A, E, R>(
    work: (vault: Vault) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | VaultLifecycleError, R>;
  readonly lock: <E, R>(
    authorize: (vault: Vault) => Effect.Effect<void, E, R>,
  ) => Effect.Effect<void, E | VaultLifecycleError, R>;
  readonly replace: <A, E, R>(
    prepare: (vault: Vault) => Effect.Effect<VaultReplacement<A>, E, R>,
  ) => Effect.Effect<A, unknown, R>;
}

export class VaultLifecycleService extends Context.Service<
  VaultLifecycleService,
  VaultLifecycleServiceShape
>()("@pluma/VaultLifecycleService") {}

function recordEvent(vault: Vault, event: NativeSystemEvent): void {
  vault.appendSystem(prepareSystemAudit(event, newId()), nativeSystemAuditReducer);
}

export function makeVaultLifecycleLayer(path: string, options: VaultLifecycleOptions = {}) {
  return Layer.effect(
    VaultLifecycleService,
    Effect.gen(function* () {
      const lease = yield* Effect.acquireRelease(
        Effect.try({
          try: () => acquireVaultLease(path),
          catch: () => failure("unavailable"),
        }),
        (heldLease) => Effect.sync(() => heldLease.close()),
      );
      const manager = new VaultManager(path, options, lease);
      yield* Effect.tryPromise({
        try: () => manager.retireOsUnlock(recoverVaultCreation(lease, manager.metaPath)),
        catch: () => failure("unavailable"),
      });
      let recovery = yield* Effect.try({
        try: () => recoverVaultReplacement(path, manager.metaPath),
        catch: () => failure("unavailable"),
      });
      const semaphore = yield* Semaphore.make(1);
      let disposed = false;
      let opening = false;
      const openExclusively = <A, E>(operation: Effect.Effect<A, E>) =>
        semaphore.withPermits(1)(
          Effect.suspend(() => {
            opening = true;
            return operation.pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  opening = false;
                }),
              ),
            );
          }),
        );
      const generations = new WeakMap<Vault, AbortController>();
      const generationSignal = (vault: Vault) => {
        let controller = generations.get(vault);
        if (!controller) {
          controller = new AbortController();
          generations.set(vault, controller);
        }
        return controller.signal;
      };

      const close = () => {
        manager.lock((held) => {
          generations.get(held)?.abort();
          clearDocumentReviews(held);
          clearLabReviews(held);
          recordEvent(held, { type: "VaultLocked.v1", actor: null, data: {} });
        });
      };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          disposed = true;
        }).pipe(Effect.flatMap(() => semaphore.withPermits(1)(Effect.sync(close)))),
      );

      const postOpen = async (
        opened: Vault,
        lifecycleEvent: "VaultUnlocked.v1" | "VaultRecoveredWithKey.v1",
      ): Promise<void> => {
        if (recovery) opened.verifyCheckpoint(recovery.checkpoint);
        await validateStoredIdentity(opened);
        const sealed = opened.snapshotSealed();
        const awaitingImport = sealed ? null : opened.pendingImport();
        validateNativeVaultOnOpen(opened, recovery !== null || sealed || awaitingImport !== null);
        opened.setCompressionLevel(
          getClinicalRecord(opened, "backupPolicy", opened.vaultId)?.entity.compressionLevel ?? 6,
        );
        if (recovery) {
          await manager.retireOsUnlock(recovery.previousMeta).catch(() => undefined);
          recordEvent(opened, {
            type: "RestoreRecovered.v1",
            actor: null,
            data: { jobId: recovery.jobId, outcome: recovery.outcome },
          });
          finishVaultReplacement(path);
          recovery = null;
        }
        await enrollImportedDevice(opened, sealed, awaitingImport);
        recordEvent(opened, { type: lifecycleEvent, actor: null, data: {} });
        manager.syncPublicProfiles(toVaultPublicProfiles(opened));
      };

      const readStatus = Effect.tryPromise({
        try: async (): Promise<VaultStatus> => {
          if (disposed) throw failure("disposed");
          return manager.getVaultStatus();
        },
        catch: (error) => (error instanceof VaultLifecycleError ? error : failure("unavailable")),
      });
      const status = readStatus.pipe(
        Effect.flatMap((observed) =>
          opening ? semaphore.withPermits(1)(readStatus) : Effect.succeed(observed),
        ),
      );

      const runOpenFlow = <A>(
        openAction: (
          checkpoint: unknown,
          signal: AbortSignal,
        ) => Promise<{ vault: Vault; extra: A }>,
        lifecycleEvent?: "VaultUnlocked.v1" | "VaultRecoveredWithKey.v1",
      ) => {
        const open = Effect.tryPromise({
          try: async (signal) => {
            if (disposed) throw failure("disposed");
            if (manager.current) throw failure("already-unlocked");
            if (!lifecycleEvent && options.checkpointPath) throw failure("unavailable");
            const checkpoint = options.checkpointPath
              ? readCheckpoint(options.checkpointPath)
              : undefined;
            const { vault: opened, extra } = await openAction(checkpoint, signal);
            if (disposed || signal.aborted) {
              manager.attachVault(null);
              opened.close();
              throw failure(disposed ? "disposed" : "unavailable");
            }
            try {
              if (lifecycleEvent) await postOpen(opened, lifecycleEvent);
            } catch (error) {
              manager.attachVault(null);
              opened.close();
              throw error;
            }
            return { status: await manager.getVaultStatus(), extra };
          },
          catch: (error) => (error instanceof VaultLifecycleError ? error : failure("unavailable")),
        });
        // A retry must not recover the creation journal while its initializer still has the staged vault open.
        return openExclusively(lifecycleEvent ? open : Effect.uninterruptible(open));
      };

      const create = <A = undefined>(
        input: string | CreateVaultManagerInput,
        initialize?: (vault: Vault) => Promise<A>,
      ) => {
        const normalized: CreateVaultManagerInput =
          typeof input === "string" ? { masterPassword: input } : input;
        return runOpenFlow(async (_, signal) => {
          const { vault, recoveryKey, prepared } = await manager.createVault(
            normalized,
            async (staged) => {
              recordEvent(staged, {
                type: "VaultInitialized.v1",
                actor: null,
                data: {},
              });
              const initialized = await initialize?.(staged);
              if (disposed || signal.aborted) throw failure(disposed ? "disposed" : "unavailable");
              return initialized;
            },
          );
          return { vault, extra: { recoveryKey, prepared } };
        }).pipe(
          Effect.map(({ status: nextStatus, extra }) => ({
            status: nextStatus,
            ...extra,
          })),
        );
      };

      const unlock = (passphrase: string) =>
        runOpenFlow(async (checkpoint) => {
          const opened = await manager.unlockWithMasterPassword(passphrase, {
            checkpoint,
          });
          return { vault: opened.vault, extra: undefined };
        }, "VaultUnlocked.v1").pipe(Effect.map(({ status: nextStatus }) => nextStatus));

      const unlockWithOsKeyring = runOpenFlow(async (checkpoint) => {
        const opened = await manager.unlockWithOsKeyring({ checkpoint });
        return { vault: opened.vault, extra: undefined };
      }, "VaultUnlocked.v1").pipe(Effect.map(({ status: nextStatus }) => nextStatus));

      const unlockWithRecoveryKey = (recoveryKey: string, newMasterPassword: string) =>
        runOpenFlow(async (checkpoint) => {
          const opened = await manager.unlockWithRecoveryKey(recoveryKey, newMasterPassword, {
            checkpoint,
          });
          return { vault: opened.vault, extra: undefined };
        }, "VaultRecoveredWithKey.v1").pipe(Effect.map(({ status: nextStatus }) => nextStatus));

      const tryAutoUnlockOnStartup = openExclusively(
        Effect.tryPromise({
          try: async () => {
            if (disposed) return false;
            const checkpoint = options.checkpointPath
              ? readCheckpoint(options.checkpointPath)
              : undefined;
            const unlocked = await manager.tryAutoUnlockOnStartup({
              checkpoint,
            });
            const opened = manager.current;
            if (!unlocked || !opened) return false;
            try {
              await postOpen(opened, "VaultUnlocked.v1");
              return true;
            } catch {
              manager.attachVault(null);
              opened.close();
              return false;
            }
          },
          catch: () => false,
        }),
      ).pipe(Effect.catch(() => Effect.succeed(false)));

      const withVault = <A, E, R>(
        work: (vault: Vault) => Effect.Effect<A, E, R>,
      ): Effect.Effect<A, E | VaultLifecycleError, R> =>
        Effect.suspend(() => {
          if (disposed) return Effect.fail(failure("disposed"));
          if (manager.isRestoring) return Effect.fail(failure("restoring"));
          return semaphore.withPermits(1)(
            Effect.suspend((): Effect.Effect<A, E | VaultLifecycleError, R> => {
              if (disposed) return Effect.fail(failure("disposed"));
              const vault = manager.current;
              if (!vault) return Effect.fail(failure("locked"));
              return work(vault);
            }),
          );
        });

      const withUnlockedMutation = <A>(
        work: (vault: Vault) => Promise<A>,
      ): Effect.Effect<A, VaultLifecycleError> =>
        withVault((vault) =>
          Effect.tryPromise({
            try: () => work(vault),
            catch: (error) =>
              error instanceof VaultLifecycleError ? error : failure("unavailable"),
          }),
        );

      const rotateMasterPassword = (
        actor: NativeActor,
        currentPassword: string,
        newPassword: string,
      ) =>
        withUnlockedMutation(() =>
          manager.rotateMasterPassword(currentPassword, newPassword, [
            {
              command: prepareSystemAudit(
                { type: "VaultRecoveryChanged.v1", actor, data: {} },
                newId(),
              ),
              reducer: nativeSystemAuditReducer,
            },
          ]),
        );

      const regenerateRecoveryKey = (actor: NativeActor, currentPassword: string) =>
        withUnlockedMutation(() =>
          manager.regenerateRecoveryKey(currentPassword, [
            { type: "VaultRecoveryKeyRegenerated.v1", actor, data: {} },
          ]),
        );

      const setOsUnlock = (actor: NativeActor, currentPassword: string, enabled: boolean) =>
        withUnlockedMutation(async (vault) => {
          const next = await manager.setOsUnlock(currentPassword, enabled);
          recordEvent(vault, {
            type: "VaultOsUnlockChanged.v1",
            actor,
            data: { enabled },
          });
          return next;
        });

      const setSecuritySettings = (actor: NativeActor, input: VaultSecuritySettingsInput) =>
        withUnlockedMutation(async () => {
          const currentStatus = await manager.getVaultStatus();
          const currentInactivity =
            currentStatus.state === "unlocked" ? currentStatus.inactivityTimeoutMinutes : null;
          const currentExposeLan =
            currentStatus.state === "unlocked" ? currentStatus.exposeProfilesOnLan : false;
          const nextInactivity =
            input.inactivityTimeoutMinutes !== undefined
              ? input.inactivityTimeoutMinutes
              : currentInactivity;
          const nextExposeLan =
            input.exposeProfilesOnLan !== undefined ? input.exposeProfilesOnLan : currentExposeLan;
          return manager.setSecuritySettings(input, [
            {
              type: "VaultSecuritySettingsChanged.v1",
              actor,
              data: {
                inactivityTimeoutMinutes: nextInactivity,
                exposeProfilesOnLan: nextExposeLan,
              },
            },
          ]);
        }).pipe(
          Effect.tap(() =>
            Effect.flatMap(EventBusService, (events) =>
              events.publish({ type: "vault.security.changed" }),
            ),
          ),
        );

      const syncPublicProfiles = Effect.sync(() => {
        const vault = manager.current;
        if (vault) manager.syncPublicProfiles(toVaultPublicProfiles(vault));
      });

      const replace = <A, E, R>(
        prepare: (vault: Vault) => Effect.Effect<VaultReplacement<A>, E, R>,
      ): Effect.Effect<A, unknown, R> =>
        withVault((held) =>
          Effect.gen(function* () {
            manager.beginRestore();
            const replacement = yield* prepare(held);
            return yield* Effect.tryPromise({
              try: (signal) =>
                held.withReopenKey(async (reopen) => {
                  let candidate: Vault | undefined;
                  let published: Vault | undefined;
                  let swap: ReturnType<typeof beginVaultReplacement> | undefined;
                  let previousClosed = false;
                  try {
                    candidate = await openVault(replacement.path, replacement.passphrase);
                    if (disposed || signal.aborted) throw failure("disposed");
                    const value = await replacement.beforePublish(candidate);
                    const { meta } = await manager.prepareRestoredMeta(
                      candidate,
                      replacement.passphrase,
                      toVaultPublicProfiles(candidate),
                    );
                    if (disposed || signal.aborted) throw failure("disposed");
                    if (options.checkpointPath)
                      candidate.verifyCheckpoint(readCheckpoint(options.checkpointPath));
                    const previousCheckpoint = held.verify().checkpoint;
                    const nextCheckpoint = validateNativeVaultOnOpen(candidate).checkpoint;
                    const previousMeta = readVaultMeta(manager.metaPath);
                    candidate.close();
                    candidate = undefined;
                    generations.get(held)?.abort();
                    held.close();
                    previousClosed = true;
                    manager.attachVault(null);
                    swap = beginVaultReplacement(
                      path,
                      replacement.path,
                      replacement.jobId,
                      previousCheckpoint,
                      nextCheckpoint,
                      manager.metaPath,
                      meta,
                    );
                    published = await openVault(
                      path,
                      replacement.passphrase,
                      options.checkpointPath
                        ? { checkpoint: readCheckpoint(options.checkpointPath) }
                        : {},
                    );
                    if (disposed || signal.aborted) throw failure("disposed");
                    const restored = published.verifyCheckpoint(nextCheckpoint);
                    if (restored.currentGlobalSeq !== restored.throughGlobalSeq)
                      throw failure("unavailable");
                    validateNativeVaultOnOpen(published);
                    published.setCompressionLevel(
                      getClinicalRecord(published, "backupPolicy", published.vaultId)?.entity
                        .compressionLevel ?? 6,
                    );
                    try {
                      swap.complete();
                    } catch {
                      recovery = recoverVaultReplacement(path, manager.metaPath);
                    }
                    manager.attachVault(published);
                    published = undefined;
                    await manager.retireOsUnlock(previousMeta).catch(() => undefined);
                    return value;
                  } catch (error) {
                    candidate?.close();
                    published?.close();
                    if (previousClosed) {
                      if (swap) swap.rollback();
                      const previous = reopen(path);
                      try {
                        validateNativeVaultOnOpen(previous);
                        previous.setCompressionLevel(
                          getClinicalRecord(previous, "backupPolicy", previous.vaultId)?.entity
                            .compressionLevel ?? 6,
                        );
                        manager.attachVault(previous);
                      } catch (validationError) {
                        previous.close();
                        throw validationError;
                      }
                    }
                    throw error;
                  }
                }),
              catch: (error) => error,
            });
          }).pipe(Effect.uninterruptible, Effect.ensuring(Effect.sync(() => manager.endRestore()))),
        );

      return {
        replace,
        status,
        create,
        unlock,
        unlockWithOsKeyring,
        unlockWithRecoveryKey,
        tryAutoUnlockOnStartup,
        rotateMasterPassword,
        regenerateRecoveryKey,
        setOsUnlock,
        setSecuritySettings,
        syncPublicProfiles,
        withVault,
        generationSignal,
        lock: (authorize) =>
          withVault((vault) =>
            authorize(vault).pipe(
              Effect.tap(() => Effect.try({ try: close, catch: () => failure("unavailable") })),
            ),
          ),
      } satisfies VaultLifecycleServiceShape;
    }),
  );
}

function failure(code: VaultLifecycleError["code"]): VaultLifecycleError {
  return new VaultLifecycleError({
    code,
    message: "O cofre não está disponível para esta operação.",
  });
}
