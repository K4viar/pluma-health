import { existsSync } from "node:fs";
import type { NativeSystemEvent } from "@pluma/contracts/native-audit";
import type {
  VaultInactivityTimeout,
  VaultMethods,
  VaultPublicProfile,
  VaultSecuritySettingsInput,
  VaultStatus,
} from "@pluma/contracts/vault";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import { validateNativeVaultOnOpen } from "@pluma/projections/integrity";
import { newId } from "@pluma/shared/ids";
import {
  generateRecoveryKey,
  newKey,
  normalizeRecoveryKey,
  rewrapRecovery,
  unwrapKeyWithPassword,
  unwrapKeyWithSecretKey,
  wrapKeyWithPassword,
  wrapKeyWithSecretKey,
} from "@pluma/vault-crypto";
import type { PasswordKeyEnvelope } from "@pluma/vault-crypto";
import type { AppendCommand, ProjectionReducer, Vault } from "@pluma/vault-store";
import { publishVaultCreation, recoverVaultCreation } from "./creation";
import {
  acquireVaultLease,
  createVaultWithMasterKey,
  openVaultWithMasterKey,
} from "@pluma/vault-store";
import {
  clearDecodedAuthState,
  readVaultSyncedMeta,
  syncVaultMetaIntoSystemState,
  toVaultPublicProfiles,
} from "../auth/local-auth";
import { readVaultMeta, vaultMetaPath, writeVaultMetaAtomic } from "./meta-store";
import type { OsKeyringMetaEnvelope, VaultMeta } from "./meta-store";
import { createSystemOsKeyring } from "./os-keyring";
import type { OsKeyringAdapter } from "./os-keyring";

const MASTER_PURPOSE = "vault-meta/master/v1";
const RECOVERY_PURPOSE = "vault-meta/recovery/v1";
const OS_KEYRING_PURPOSE = "vault-meta/os-keyring/v1";
const OS_KEYRING_SERVICE = "pluma-health.vault";

export interface CreateVaultManagerInput {
  readonly masterPassword: string;
  readonly enableOsUnlock?: boolean;
  readonly inactivityTimeoutMinutes?: VaultInactivityTimeout;
  readonly exposeProfilesOnLan?: boolean;
}

export interface VaultManagerOptions {
  readonly metaPath?: string;
  readonly osKeyring?: OsKeyringAdapter;
}

function validateMasterPassword(password: string): void {
  if (typeof password !== "string" || password.length < 12 || password.length > 1024) {
    throw new VaultLifecycleError({
      code: "invalid-credentials",
      message: "A senha mestra do cofre deve ter entre 12 e 1024 caracteres.",
    });
  }
}

export async function buildVaultMetaForKey(input: {
  vaultId: string;
  vmk: Uint8Array;
  masterPassword: string;
  enableOsUnlock?: boolean;
  inactivityTimeoutMinutes?: VaultInactivityTimeout;
  exposeProfilesOnLan?: boolean;
  publicProfiles?: readonly VaultPublicProfile[];
  existingRecoveryKeyEnvelope?: PasswordKeyEnvelope | null;
  osKeyring: OsKeyringAdapter;
}): Promise<{ meta: VaultMeta; recoveryKey: string | null }> {
  validateMasterPassword(input.masterPassword);
  const masterEnvelope = await wrapKeyWithPassword(
    input.vmk,
    input.masterPassword,
    input.vaultId,
    MASTER_PURPOSE,
    { minLength: 12, maxLength: 1024 },
  );

  let recoveryKey: string | null = null;
  let recoveryEnvelope: PasswordKeyEnvelope;
  if (
    input.existingRecoveryKeyEnvelope &&
    input.existingRecoveryKeyEnvelope.vaultId === input.vaultId
  ) {
    recoveryEnvelope = input.existingRecoveryKeyEnvelope;
  } else {
    recoveryKey = generateRecoveryKey();
    const normalizedRecovery = normalizeRecoveryKey(recoveryKey);
    recoveryEnvelope = await wrapKeyWithPassword(
      input.vmk,
      normalizedRecovery,
      input.vaultId,
      RECOVERY_PURPOSE,
      { minLength: 16, maxLength: 128 },
    );
  }

  let osKeyringEnvelope: OsKeyringMetaEnvelope | null = null;
  if (input.enableOsUnlock) {
    const osKey = newKey();
    const keyId = newId();
    const account = `vault:${input.vaultId}:${keyId}`;
    try {
      await input.osKeyring.storeKey(OS_KEYRING_SERVICE, account, osKey);
      const wrapped = wrapKeyWithSecretKey(
        input.vmk,
        osKey,
        input.vaultId,
        keyId,
        OS_KEYRING_PURPOSE,
      );
      osKeyringEnvelope = {
        ...wrapped,
        service: OS_KEYRING_SERVICE,
        account,
      };
    } finally {
      osKey.fill(0);
    }
  }

  const now = new Date().toISOString();
  const meta: VaultMeta = {
    schemaVersion: 1,
    vaultId: input.vaultId,
    createdAt: now,
    updatedAt: now,
    envelopes: {
      masterPassword: masterEnvelope,
      recoveryKey: recoveryEnvelope,
      osKeyring: osKeyringEnvelope,
    },
    publicProfiles: [...(input.publicProfiles ?? [])],
    inactivityTimeoutMinutes: input.inactivityTimeoutMinutes ?? null,
    exposeProfilesOnLan: input.exposeProfilesOnLan ?? false,
  };
  return { meta, recoveryKey };
}

type VaultAccess =
  | { kind: "locked"; manuallyLocked: boolean }
  | { kind: "unlocked"; vault: Vault }
  | { kind: "restoring"; vaultId: string; vault: Vault | null };

export class VaultManager {
  readonly metaPath: string;
  private readonly osKeyring: OsKeyringAdapter;
  private access: VaultAccess = { kind: "locked", manuallyLocked: false };

  constructor(
    readonly vaultPath: string,
    options: VaultManagerOptions = {},
    private readonly serverLease?: ReturnType<typeof acquireVaultLease>,
  ) {
    this.metaPath = options.metaPath ?? vaultMetaPath(vaultPath);
    this.osKeyring = options.osKeyring ?? createSystemOsKeyring();
  }

  get current(): Vault | null {
    return this.access.kind === "unlocked" ? this.access.vault : null;
  }

  get isRestoring(): boolean {
    return this.access.kind === "restoring";
  }

  beginRestore(): void {
    const vault = this.requireUnlocked();
    this.access = { kind: "restoring", vaultId: vault.vaultId, vault };
  }

  endRestore(): void {
    if (this.access.kind !== "restoring") return;
    const { vault } = this.access;
    this.access = vault ? { kind: "unlocked", vault } : { kind: "locked", manuallyLocked: false };
  }

  attachVault(vault: Vault | null): void {
    if (this.access.kind === "restoring") this.access = { ...this.access, vault };
    else if (vault) this.access = { kind: "unlocked", vault };
    else if (this.access.kind === "unlocked")
      this.access = { kind: "locked", manuallyLocked: false };
  }

  private async buildMethods(meta: VaultMeta | null): Promise<VaultMethods> {
    const osAvailability = await this.osKeyring.checkAvailability();
    return {
      masterPassword: Boolean(meta?.envelopes.masterPassword),
      recoveryKey: Boolean(meta?.envelopes.recoveryKey),
      osKeyring: Boolean(meta?.envelopes.osKeyring) && osAvailability.available,
      osKeyringAvailable: osAvailability.available,
      osKeyringUnavailableReason: osAvailability.reason,
    };
  }

  async getVaultStatus(): Promise<VaultStatus> {
    const initialAccess = this.access;
    if (initialAccess.kind === "restoring")
      return { state: "restoring", vaultId: initialAccess.vaultId };
    const dbExists = existsSync(this.vaultPath);
    const metaExists = existsSync(this.metaPath);
    if (initialAccess.kind === "locked" && !dbExists && !metaExists) {
      return {
        state: "uninitialized",
        initialized: false,
        methods: await this.buildMethods(null),
        publicProfiles: [],
        inactivityTimeoutMinutes: null,
        exposeProfilesOnLan: false,
      };
    }

    let meta: VaultMeta | null = null;
    if (metaExists) {
      try {
        meta = readVaultMeta(this.metaPath);
      } catch {
        meta = null;
      }
    }

    const methods = await this.buildMethods(meta);
    const access = this.access;
    if (access.kind === "restoring") return { state: "restoring", vaultId: access.vaultId };
    if (access.kind === "unlocked" && meta) {
      return {
        state: "unlocked",
        vaultId: access.vault.vaultId,
        methods,
        publicProfiles: meta.publicProfiles,
        inactivityTimeoutMinutes: meta.inactivityTimeoutMinutes,
        exposeProfilesOnLan: meta.exposeProfilesOnLan,
      };
    }
    return {
      state: "locked",
      initialized: dbExists || metaExists,
      vaultId: meta?.vaultId ?? null,
      metaMissing: !meta || !dbExists,
      manuallyLocked: access.kind === "locked" && access.manuallyLocked,
      methods,
      publicProfiles: meta?.publicProfiles ?? [],
      inactivityTimeoutMinutes: meta?.inactivityTimeoutMinutes ?? null,
      exposeProfilesOnLan: meta?.exposeProfilesOnLan ?? false,
    };
  }

  private requireMetaForUnlock(): VaultMeta {
    if (!existsSync(this.vaultPath)) {
      throw new VaultLifecycleError({
        code: "unavailable",
        message: "O arquivo do cofre não existe neste computador.",
      });
    }
    if (!existsSync(this.metaPath)) {
      throw new VaultLifecycleError({
        code: "meta-missing",
        message:
          "Metadados do cofre (vault.meta.json) ausentes. Cofres antigos sem metadados são recusados por segurança.",
      });
    }
    const meta = readVaultMeta(this.metaPath);
    if (!meta) {
      throw new VaultLifecycleError({
        code: "meta-missing",
        message: "Metadados do cofre (vault.meta.json) ausentes.",
      });
    }
    return meta;
  }

  async createVault<A = undefined>(
    input: CreateVaultManagerInput,
    initialize?: (vault: Vault) => Promise<A>,
  ): Promise<{
    vault: Vault;
    recoveryKey: string;
    status: VaultStatus;
    prepared: A | undefined;
  }> {
    if (this.access.kind !== "locked") {
      throw new VaultLifecycleError({
        code: "already-unlocked",
        message: "O cofre já está aberto.",
      });
    }
    validateMasterPassword(input.masterPassword);
    const lease = this.serverLease ?? acquireVaultLease(this.vaultPath);
    try {
      await this.retireOsUnlock(recoverVaultCreation(lease, this.metaPath));
      return await this.createUnderLease(input, lease, initialize);
    } finally {
      if (!this.serverLease) lease.close();
    }
  }

  private async createUnderLease<A>(
    input: CreateVaultManagerInput,
    lease: ReturnType<typeof acquireVaultLease>,
    initialize?: (vault: Vault) => Promise<A>,
  ) {
    if (existsSync(this.vaultPath) || existsSync(this.metaPath)) {
      throw new VaultLifecycleError({
        code: "unavailable",
        message: "Já existe um cofre inicializado neste caminho.",
      });
    }
    const vaultId = newId();
    const vmk = newKey();
    let created: Vault | undefined;
    let storedOsAccount: { service: string; account: string } | null = null;
    try {
      const { recovery } = await rewrapRecovery(vmk, input.masterPassword, vaultId);
      const { meta, recoveryKey } = await buildVaultMetaForKey({
        vaultId,
        vmk,
        masterPassword: input.masterPassword,
        ...(input.enableOsUnlock !== undefined ? { enableOsUnlock: input.enableOsUnlock } : {}),
        ...(input.inactivityTimeoutMinutes !== undefined
          ? { inactivityTimeoutMinutes: input.inactivityTimeoutMinutes }
          : {}),
        ...(input.exposeProfilesOnLan !== undefined
          ? { exposeProfilesOnLan: input.exposeProfilesOnLan }
          : {}),
        osKeyring: this.osKeyring,
      });
      if (!recoveryKey) {
        throw new VaultLifecycleError({
          code: "unavailable",
          message: "Não foi possível gerar a chave de recuperação do cofre.",
        });
      }
      if (meta.envelopes.osKeyring) {
        storedOsAccount = {
          service: meta.envelopes.osKeyring.service,
          account: meta.envelopes.osKeyring.account,
        };
      }
      const prepared = await publishVaultCreation(lease, this.metaPath, meta, async (staged) => {
        const vault = createVaultWithMasterKey(staged, vaultId, vmk, recovery);
        try {
          syncVaultMetaIntoSystemState(vault, {
            recoveryKeyEnvelope: meta.envelopes.recoveryKey,
            inactivityTimeoutMinutes: meta.inactivityTimeoutMinutes,
            exposeProfilesOnLan: meta.exposeProfilesOnLan,
          });
          const initialized = await initialize?.(vault);
          validateNativeVaultOnOpen(vault);
          return {
            publicProfiles: toVaultPublicProfiles(vault),
            prepared: initialized,
          };
        } finally {
          vault.close();
        }
      });
      storedOsAccount = null;
      created = openVaultWithMasterKey(this.vaultPath, vmk);
      this.attachVault(created);
      const status = await this.getVaultStatus();
      return { vault: created, recoveryKey, status, prepared };
    } catch (error) {
      this.attachVault(null);
      created?.close();
      if (
        storedOsAccount &&
        (!existsSync(this.vaultPath) || readVaultMeta(this.metaPath)?.vaultId !== vaultId)
      ) {
        await this.osKeyring.deleteKey(storedOsAccount.service, storedOsAccount.account);
      }
      throw error;
    } finally {
      vmk.fill(0);
    }
  }

  async unlockWithMasterPassword(
    password: string,
    options: { checkpoint?: unknown } = {},
  ): Promise<{ vault: Vault; status: VaultStatus }> {
    if (this.access.kind !== "locked") {
      throw new VaultLifecycleError({
        code: "already-unlocked",
        message: "O cofre já está aberto.",
      });
    }
    const meta = this.requireMetaForUnlock();
    let vmk: Buffer;
    try {
      vmk = await unwrapKeyWithPassword(
        meta.envelopes.masterPassword,
        password,
        meta.vaultId,
        MASTER_PURPOSE,
        { minLength: 1, maxLength: 1024 },
      );
    } catch {
      throw new VaultLifecycleError({
        code: "invalid-credentials",
        message: "Senha mestra do cofre incorreta.",
      });
    }
    try {
      const vault = openVaultWithMasterKey(
        this.vaultPath,
        vmk,
        options.checkpoint !== undefined ? { checkpoint: options.checkpoint } : {},
      );
      if (vault.vaultId !== meta.vaultId) {
        vault.close();
        throw new VaultLifecycleError({
          code: "unavailable",
          message: "Os metadados não correspondem a este arquivo de cofre.",
        });
      }
      this.attachVault(vault);
      return { vault, status: await this.getVaultStatus() };
    } finally {
      vmk.fill(0);
    }
  }

  async unlockWithOsKeyring(
    options: { checkpoint?: unknown } = {},
  ): Promise<{ vault: Vault; status: VaultStatus }> {
    if (this.access.kind !== "locked") {
      throw new VaultLifecycleError({
        code: "already-unlocked",
        message: "O cofre já está aberto.",
      });
    }
    const meta = this.requireMetaForUnlock();
    const osEnvelope = meta.envelopes.osKeyring;
    if (!osEnvelope) {
      throw new VaultLifecycleError({
        code: "os-keyring-unavailable",
        message: "O auto-desbloqueio pelo cofre do sistema não está ativado.",
      });
    }
    const osKey = await this.osKeyring.loadKey(osEnvelope.service, osEnvelope.account);
    if (!osKey) {
      throw new VaultLifecycleError({
        code: "os-keyring-unavailable",
        message: "A chave do cofre do sistema não foi encontrada neste computador.",
      });
    }
    let vmk: Buffer | undefined;
    try {
      vmk = unwrapKeyWithSecretKey(
        {
          version: osEnvelope.version,
          vaultId: osEnvelope.vaultId,
          keyId: osEnvelope.keyId,
          envelope: osEnvelope.envelope,
        },
        osKey,
        meta.vaultId,
        OS_KEYRING_PURPOSE,
      );
      const vault = openVaultWithMasterKey(
        this.vaultPath,
        vmk,
        options.checkpoint !== undefined ? { checkpoint: options.checkpoint } : {},
      );
      if (vault.vaultId !== meta.vaultId) {
        vault.close();
        throw new VaultLifecycleError({
          code: "unavailable",
          message: "Os metadados não correspondem a este arquivo de cofre.",
        });
      }
      this.attachVault(vault);
      return { vault, status: await this.getVaultStatus() };
    } catch (error) {
      if (error instanceof VaultLifecycleError) throw error;
      throw new VaultLifecycleError({
        code: "invalid-credentials",
        message: "Não foi possível desbloquear o cofre com o chaveiro do sistema.",
      });
    } finally {
      osKey.fill(0);
      vmk?.fill(0);
    }
  }

  async unlockWithRecoveryKey(
    recoveryKey: string,
    newMasterPassword: string,
    options: { checkpoint?: unknown } = {},
  ): Promise<{ vault: Vault; status: VaultStatus }> {
    if (this.access.kind !== "locked") {
      throw new VaultLifecycleError({
        code: "already-unlocked",
        message: "O cofre já está aberto.",
      });
    }
    validateMasterPassword(newMasterPassword);
    const meta = this.requireMetaForUnlock();
    let normalized: string;
    try {
      normalized = normalizeRecoveryKey(recoveryKey);
    } catch {
      throw new VaultLifecycleError({
        code: "invalid-credentials",
        message: "Chave de recuperação inválida.",
      });
    }
    let vmk: Buffer;
    try {
      vmk = await unwrapKeyWithPassword(
        meta.envelopes.recoveryKey,
        normalized,
        meta.vaultId,
        RECOVERY_PURPOSE,
        { minLength: 16, maxLength: 128 },
      );
    } catch {
      throw new VaultLifecycleError({
        code: "invalid-credentials",
        message: "Chave de recuperação incorreta.",
      });
    }
    let vault: Vault | undefined;
    try {
      vault = openVaultWithMasterKey(
        this.vaultPath,
        vmk,
        options.checkpoint !== undefined ? { checkpoint: options.checkpoint } : {},
      );
      if (vault.vaultId !== meta.vaultId) {
        vault.close();
        throw new VaultLifecycleError({
          code: "unavailable",
          message: "Os metadados não correspondem a este arquivo de cofre.",
        });
      }
      const nextMasterEnvelope = await wrapKeyWithPassword(
        vmk,
        newMasterPassword,
        meta.vaultId,
        MASTER_PURPOSE,
        { minLength: 12, maxLength: 1024 },
      );
      const { recovery } = await rewrapRecovery(vmk, newMasterPassword, meta.vaultId);
      if (vault.snapshotSealed()) {
        vault.beginSnapshotImport();
      }
      vault.updateRecoveryEnvelope(recovery);
      writeVaultMetaAtomic(this.metaPath, {
        ...meta,
        updatedAt: new Date().toISOString(),
        envelopes: {
          ...meta.envelopes,
          masterPassword: nextMasterEnvelope,
        },
      });
      this.attachVault(vault);
      return { vault, status: await this.getVaultStatus() };
    } catch (error) {
      vault?.close();
      throw error;
    } finally {
      vmk.fill(0);
    }
  }

  private async verifyCurrentMasterPassword(
    meta: VaultMeta,
    currentPassword: string,
  ): Promise<void> {
    let candidate: Buffer;
    try {
      candidate = await unwrapKeyWithPassword(
        meta.envelopes.masterPassword,
        currentPassword,
        meta.vaultId,
        MASTER_PURPOSE,
        { minLength: 1, maxLength: 1024 },
      );
    } catch {
      throw new VaultLifecycleError({
        code: "invalid-credentials",
        message: "Senha mestra atual incorreta.",
      });
    }
    try {
      const vault = this.requireUnlocked();
      const matches = await vault.withMasterKey((vmk) => candidate.equals(vmk));
      if (!matches) {
        throw new VaultLifecycleError({
          code: "invalid-credentials",
          message: "Senha mestra atual incorreta.",
        });
      }
    } finally {
      candidate.fill(0);
    }
  }

  private requireUnlocked(): Vault {
    const vault = this.current;
    if (!vault) {
      throw new VaultLifecycleError({
        code: "locked",
        message: "O cofre está bloqueado.",
      });
    }
    return vault;
  }

  async setOsUnlock(currentPassword: string, enabled: boolean): Promise<VaultStatus> {
    const vault = this.requireUnlocked();
    const meta = this.requireMetaForUnlock();
    await this.verifyCurrentMasterPassword(meta, currentPassword);
    const previous = meta.envelopes.osKeyring;
    if (!enabled) {
      if (previous) await this.osKeyring.deleteKey(previous.service, previous.account);
      writeVaultMetaAtomic(this.metaPath, {
        ...meta,
        updatedAt: new Date().toISOString(),
        envelopes: { ...meta.envelopes, osKeyring: null },
      });
      return this.getVaultStatus();
    }
    const osKey = newKey();
    const keyId = newId();
    const account = `vault:${meta.vaultId}:${keyId}`;
    try {
      await this.osKeyring.storeKey(OS_KEYRING_SERVICE, account, osKey);
      const wrapped = await vault.withMasterKey((vmk) =>
        wrapKeyWithSecretKey(vmk, osKey, meta.vaultId, keyId, OS_KEYRING_PURPOSE),
      );
      writeVaultMetaAtomic(this.metaPath, {
        ...meta,
        updatedAt: new Date().toISOString(),
        envelopes: {
          ...meta.envelopes,
          osKeyring: { ...wrapped, service: OS_KEYRING_SERVICE, account },
        },
      });
      if (previous) await this.osKeyring.deleteKey(previous.service, previous.account);
      return this.getVaultStatus();
    } catch (error) {
      await this.osKeyring.deleteKey(OS_KEYRING_SERVICE, account);
      throw error;
    } finally {
      osKey.fill(0);
    }
  }

  async rotateMasterPassword(
    currentPassword: string,
    newPassword: string,
    audit: readonly {
      command: AppendCommand;
      reducer: ProjectionReducer;
    }[] = [],
  ): Promise<VaultStatus> {
    const vault = this.requireUnlocked();
    validateMasterPassword(newPassword);
    const meta = this.requireMetaForUnlock();
    await this.verifyCurrentMasterPassword(meta, currentPassword);
    const { masterEnvelope, recovery } = await vault.withMasterKey(async (vmk) => {
      const nextMaster = await wrapKeyWithPassword(vmk, newPassword, meta.vaultId, MASTER_PURPOSE, {
        minLength: 12,
        maxLength: 1024,
      });
      const nextRecovery = await rewrapRecovery(vmk, newPassword, meta.vaultId);
      return { masterEnvelope: nextMaster, recovery: nextRecovery.recovery };
    });
    vault.updateRecoveryEnvelope(recovery, audit);
    writeVaultMetaAtomic(this.metaPath, {
      ...meta,
      updatedAt: new Date().toISOString(),
      envelopes: { ...meta.envelopes, masterPassword: masterEnvelope },
    });
    return this.getVaultStatus();
  }

  async regenerateRecoveryKey(
    currentPassword: string,
    audit: readonly NativeSystemEvent[] = [],
  ): Promise<{
    recoveryKey: string;
    status: VaultStatus;
  }> {
    const vault = this.requireUnlocked();
    const meta = this.requireMetaForUnlock();
    await this.verifyCurrentMasterPassword(meta, currentPassword);
    const recoveryKey = generateRecoveryKey();
    const normalized = normalizeRecoveryKey(recoveryKey);
    const recoveryEnvelope = await vault.withMasterKey((vmk) =>
      wrapKeyWithPassword(vmk, normalized, meta.vaultId, RECOVERY_PURPOSE, {
        minLength: 16,
        maxLength: 128,
      }),
    );
    syncVaultMetaIntoSystemState(vault, { recoveryKeyEnvelope: recoveryEnvelope }, audit);
    writeVaultMetaAtomic(this.metaPath, {
      ...meta,
      updatedAt: new Date().toISOString(),
      envelopes: { ...meta.envelopes, recoveryKey: recoveryEnvelope },
    });
    return { recoveryKey, status: await this.getVaultStatus() };
  }

  async setSecuritySettings(
    input: VaultSecuritySettingsInput,
    audit: readonly NativeSystemEvent[] = [],
  ): Promise<VaultStatus> {
    const vault = this.requireUnlocked();
    const meta = this.requireMetaForUnlock();
    const nextInactivity =
      input.inactivityTimeoutMinutes !== undefined
        ? input.inactivityTimeoutMinutes
        : meta.inactivityTimeoutMinutes;
    const nextExposeLan =
      input.exposeProfilesOnLan !== undefined
        ? input.exposeProfilesOnLan
        : meta.exposeProfilesOnLan;
    syncVaultMetaIntoSystemState(
      vault,
      {
        inactivityTimeoutMinutes: nextInactivity,
        exposeProfilesOnLan: nextExposeLan,
      },
      audit,
    );
    writeVaultMetaAtomic(this.metaPath, {
      ...meta,
      updatedAt: new Date().toISOString(),
      inactivityTimeoutMinutes: nextInactivity,
      exposeProfilesOnLan: nextExposeLan,
    });
    return this.getVaultStatus();
  }

  syncPublicProfiles(profiles: readonly VaultPublicProfile[]): void {
    if (!existsSync(this.metaPath)) return;
    const meta = readVaultMeta(this.metaPath);
    if (!meta || JSON.stringify(meta.publicProfiles) === JSON.stringify(profiles)) return;
    writeVaultMetaAtomic(this.metaPath, {
      ...meta,
      updatedAt: new Date().toISOString(),
      publicProfiles: [...profiles],
    });
  }

  async prepareRestoredMeta(
    vault: Vault,
    masterPassword: string,
    profiles: readonly VaultPublicProfile[],
  ): Promise<{ meta: VaultMeta; recoveryKey: string | null }> {
    const synced = readVaultSyncedMeta(vault);
    const { meta, recoveryKey } = await vault.withMasterKey((vmk) =>
      buildVaultMetaForKey({
        vaultId: vault.vaultId,
        vmk,
        masterPassword,
        enableOsUnlock: false,
        inactivityTimeoutMinutes: synced.inactivityTimeoutMinutes,
        exposeProfilesOnLan: synced.exposeProfilesOnLan,
        publicProfiles: profiles,
        existingRecoveryKeyEnvelope: synced.recoveryKeyEnvelope,
        osKeyring: this.osKeyring,
      }),
    );
    if (!synced.recoveryKeyEnvelope) {
      syncVaultMetaIntoSystemState(vault, {
        recoveryKeyEnvelope: meta.envelopes.recoveryKey,
        inactivityTimeoutMinutes: meta.inactivityTimeoutMinutes,
        exposeProfilesOnLan: meta.exposeProfilesOnLan,
      });
    }
    return { meta, recoveryKey };
  }

  async retireOsUnlock(previous: VaultMeta | null): Promise<void> {
    const envelope = previous?.envelopes.osKeyring;
    if (
      envelope &&
      envelope.service === OS_KEYRING_SERVICE &&
      envelope.vaultId === previous?.vaultId &&
      envelope.account === `vault:${envelope.vaultId}:${envelope.keyId}`
    )
      await this.osKeyring.deleteKey(envelope.service, envelope.account);
  }

  async tryAutoUnlockOnStartup(options: { checkpoint?: unknown } = {}): Promise<boolean> {
    if (this.access.kind !== "locked" || this.access.manuallyLocked) return false;
    if (!existsSync(this.vaultPath) || !existsSync(this.metaPath)) return false;
    let meta: VaultMeta | null;
    try {
      meta = readVaultMeta(this.metaPath);
    } catch {
      return false;
    }
    if (!meta?.envelopes.osKeyring) return false;
    try {
      await this.unlockWithOsKeyring(options);
      return true;
    } catch {
      return false;
    }
  }

  lock(beforeClose?: (vault: Vault) => void): void {
    const held = this.access.kind === "locked" ? null : this.access.vault;
    this.access = { kind: "locked", manuallyLocked: true };
    if (held) {
      try {
        beforeClose?.(held);
      } finally {
        clearDecodedAuthState(held);
        held.close();
      }
    }
  }
}
