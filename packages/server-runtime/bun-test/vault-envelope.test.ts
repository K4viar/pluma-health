import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { readNativePatient } from "@pluma/projections/patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { openVault, publishSnapshot, restoreSnapshot } from "@pluma/vault-store";
import {
  createInitialLocalAdmin,
  readVaultSession,
  signInWithPassword,
  signInWithPin,
  toVaultPublicProfiles,
} from "../src/auth/local-auth";
import { VaultManager, readVaultMeta, vaultMetaPath, writeVaultMetaAtomic } from "../src/vault";
import type { OsKeyringAdapter } from "../src/vault";
import { VaultLifecycleError } from "@pluma/contracts/vault";

const directories: string[] = [];
const managers: VaultManager[] = [];

afterEach(() => {
  for (const manager of managers.splice(0)) manager.lock();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function createMemoryOsKeyring(available = true): {
  adapter: OsKeyringAdapter;
  stored: Map<string, Buffer>;
} {
  const stored = new Map<string, Buffer>();
  const adapter: OsKeyringAdapter = {
    async checkAvailability() {
      return available
        ? { available: true, reason: null }
        : { available: false, reason: "Secret Service indisponível no ambiente simulado." };
    },
    async storeKey(service, account, key) {
      if (!available) {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: "Cofre do SO indisponível.",
        });
      }
      stored.set(`${service}:${account}`, Buffer.from(key));
    },
    async loadKey(service, account) {
      if (!available) {
        throw new VaultLifecycleError({
          code: "os-keyring-unavailable",
          message: "Cofre do SO indisponível.",
        });
      }
      const value = stored.get(`${service}:${account}`);
      return value ? Buffer.from(value) : null;
    },
    async deleteKey(service, account) {
      const existing = stored.get(`${service}:${account}`);
      existing?.fill(0);
      stored.delete(`${service}:${account}`);
    },
  };
  return { adapter, stored };
}

function makeWorkspace(osAvailable = true) {
  const directory = mkdtempSync(join(tmpdir(), "pluma-vault-envelope-"));
  directories.push(directory);
  const vaultPath = join(directory, "clinic.plumavault");
  const keyring = createMemoryOsKeyring(osAvailable);
  const manager = new VaultManager(vaultPath, { osKeyring: keyring.adapter });
  managers.push(manager);
  return { directory, vaultPath, metaPath: vaultMetaPath(vaultPath), manager, keyring };
}

function assertNoBakOrTmpFiles(directory: string) {
  const entries = readdirSync(directory);
  expect(entries.some((name) => name.includes(".bak") || name.includes(".tmp"))).toBe(false);
}

test("vault creation uses 3 VMK envelopes, writes meta atomically without plaintext and fails closed on corrupt or missing meta", async () => {
  const { directory, vaultPath, metaPath, manager } = makeWorkspace(true);
  const masterPassword = "SYNTHETIC_MASTER_VAULT_PASSWORD_91a4";
  const userPassword = "SYNTHETIC_CLINICIAN_PASSWORD_3b7c";
  const userPin = "4829";
  const patientName = "PACIENTE_SENTINEL_ENVELOPE_83fe";
  const patientCpf = "52998224725";
  const doctorCrm = "CRM/SP 987654-SENTINEL";
  const doctorSpecialty = "Cardiologia Sintética 7c2a";

  expect((await manager.getVaultStatus()).state).toBe("uninitialized");

  const created = await manager.createVault({
    masterPassword,
    enableOsUnlock: true,
    inactivityTimeoutMinutes: 15,
  });
  expect(created.status.state).toBe("unlocked");
  expect(created.recoveryKey.split("-")).toHaveLength(13);
  assertNoBakOrTmpFiles(directory);

  const initialMeta = readVaultMeta(metaPath)!;
  expect(Object.keys(initialMeta.envelopes).toSorted()).toEqual([
    "masterPassword",
    "osKeyring",
    "recoveryKey",
  ]);
  expect(initialMeta.exposeProfilesOnLan).toBe(false);

  await manager.setSecuritySettings({ inactivityTimeoutMinutes: 30, exposeProfilesOnLan: true });
  assertNoBakOrTmpFiles(directory);
  const updatedMeta = readVaultMeta(metaPath);
  expect(updatedMeta?.inactivityTimeoutMinutes).toBe(30);
  expect(updatedMeta?.exposeProfilesOnLan).toBe(true);

  const admin = await createInitialLocalAdmin(created.vault, {
    name: "Dra. Envelope Sintética",
    email: "dra-envelope@example.invalid",
    crm: doctorCrm,
    specialty: doctorSpecialty,
    password: userPassword,
    pin: userPin,
  });
  const signed = await signInWithPin(created.vault, { userId: admin.id, pin: userPin });

  const patientResult = created.vault.append(
    preparePatientRegistration(
      { id: admin.id, name: admin.name, role: "admin" },
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: patientName,
          documentId: patientCpf,
          dateOfBirth: "1988-03-14",
          sexGender: "female",
          phone: "11999998888",
          email: "",
          address: "",
          notes: "NOTA_CLINICA_SENSIVEL_SENTINEL_11ab",
        },
      },
    ),
    nativeVaultReducer,
  );
  expect(readNativePatient(created.vault, patientResult.scopeId)?.fullName).toBe(patientName);

  manager.lock();
  assertNoBakOrTmpFiles(directory);

  const rawDb = readFileSync(vaultPath);
  const rawMeta = readFileSync(metaPath, "utf8");
  for (const secret of [
    masterPassword,
    userPassword,
    created.recoveryKey,
    signed.token,
    patientName,
    patientCpf,
    "NOTA_CLINICA_SENSIVEL_SENTINEL_11ab",
    doctorCrm,
    doctorSpecialty,
    "dra-envelope@example.invalid",
  ]) {
    expect(rawDb.includes(Buffer.from(secret))).toBe(false);
    expect(rawDb.includes(Buffer.from(secret, "utf16le"))).toBe(false);
    expect(rawMeta).not.toContain(secret);
  }

  using rawSqlite = new Database(vaultPath, { readonly: true });
  const factRows = rawSqlite
    .query<{ record: Uint8Array }, []>("SELECT record FROM clinical_facts")
    .all();
  expect(factRows.length).toBeGreaterThan(0);
  for (const row of factRows) {
    expect(Buffer.from(row.record).includes(Buffer.from(patientName))).toBe(false);
  }
  const systemRows = rawSqlite
    .query<{ record: Uint8Array }, []>("SELECT record FROM system_chunks")
    .all();
  expect(systemRows.length).toBeGreaterThan(0);
  for (const row of systemRows) {
    expect(Buffer.from(row.record).includes(Buffer.from(doctorCrm))).toBe(false);
  }

  writeFileSync(metaPath, "{corrupted-json");
  await expect(manager.unlockWithMasterPassword(masterPassword)).rejects.toThrow();

  rmSync(metaPath);
  const missingStatus = await manager.getVaultStatus();
  expect(missingStatus.state).toBe("locked");
  if (missingStatus.state === "locked") expect(missingStatus.metaMissing).toBe(true);
  await expect(manager.unlockWithMasterPassword(masterPassword)).rejects.toThrow();
}, 15000);

test("rotations keep VMK, erase old envelopes and exported backup restores cleanly only with new credentials", async () => {
  const { directory, metaPath, manager, keyring } = makeWorkspace(true);
  const masterPassword = "SYNTHETIC_MASTER_PASSWORD_1111";
  const rotatedMaster = "SYNTHETIC_ROTATED_MASTER_2222";
  const recoveredMaster = "SYNTHETIC_RECOVERED_MASTER_3333";
  const postRecoveryMaster = "SYNTHETIC_POST_RECOVERY_MASTER_4444";

  const created = await manager.createVault({
    masterPassword,
    enableOsUnlock: true,
    inactivityTimeoutMinutes: 30,
  });
  const initialAuthSecret = created.vault.authSecret();
  const initialMeta = readVaultMeta(metaPath)!;
  const oldMasterCiphertext = initialMeta.envelopes.masterPassword.envelope.ciphertext;
  const oldMasterSalt = initialMeta.envelopes.masterPassword.kdf.salt;
  const oldRecoveryCiphertext = initialMeta.envelopes.recoveryKey.envelope.ciphertext;
  const oldRecoverySalt = initialMeta.envelopes.recoveryKey.kdf.salt;

  const admin = await createInitialLocalAdmin(created.vault, {
    name: "Dra. Backup Sincronizado",
    email: "backup-sync@example.invalid",
    password: "SYNTHETIC_DOCTOR_BACKUP_PASS",
    pin: "1234",
  });
  const patient = created.vault.append(
    preparePatientRegistration(
      { id: admin.id, name: admin.name, role: "admin" },
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Persistente 99fa",
          documentId: "52998224725",
          dateOfBirth: "1991-06-10",
          sexGender: "male",
          phone: "11977776666",
          email: "",
          address: "",
          notes: "Dado clínico preservado após rotação e restore",
        },
      },
    ),
    nativeVaultReducer,
  );
  expect(keyring.stored.size).toBe(1);

  manager.lock();
  expect(await manager.tryAutoUnlockOnStartup()).toBe(false);

  const byOs = await manager.unlockWithOsKeyring();
  expect(byOs.vault.authSecret()).toBe(initialAuthSecret);
  expect(readNativePatient(byOs.vault, patient.scopeId)?.fullName).toBe(
    "Paciente Persistente 99fa",
  );

  await manager.rotateMasterPassword(masterPassword, rotatedMaster);
  const regenerated = await manager.regenerateRecoveryKey(rotatedMaster);
  expect(regenerated.recoveryKey).not.toBe(created.recoveryKey);
  assertNoBakOrTmpFiles(directory);

  const updatedMetaRaw = readFileSync(metaPath, "utf8");
  for (const staleArtifact of [
    oldMasterCiphertext,
    oldMasterSalt,
    oldRecoveryCiphertext,
    oldRecoverySalt,
  ]) {
    expect(updatedMetaRaw).not.toContain(staleArtifact);
  }
  for (const file of readdirSync(directory)) {
    if (file.endsWith(".meta.json")) {
      const content = readFileSync(join(directory, file), "utf8");
      expect(content).not.toContain(oldMasterCiphertext);
      expect(content).not.toContain(oldRecoveryCiphertext);
    }
  }

  const workDir = mkdtempSync(join(tmpdir(), "pluma-backup-work-"));
  const backupDir = mkdtempSync(join(tmpdir(), "pluma-backup-out-"));
  const cleanRestoreDir = mkdtempSync(join(tmpdir(), "pluma-backup-clean-restore-"));
  directories.push(workDir, backupDir, cleanRestoreDir);

  const snapshot = await publishSnapshot(byOs.vault, workDir, backupDir);
  manager.lock();

  await expect(manager.unlockWithMasterPassword(masterPassword)).rejects.toThrow();
  await expect(
    manager.unlockWithRecoveryKey(created.recoveryKey, recoveredMaster),
  ).rejects.toThrow();

  const byNewMaster = await manager.unlockWithMasterPassword(rotatedMaster);
  expect(byNewMaster.vault.authSecret()).toBe(initialAuthSecret);
  manager.lock();

  const byFreshRecovery = await manager.unlockWithRecoveryKey(
    regenerated.recoveryKey,
    recoveredMaster,
  );
  expect(byFreshRecovery.vault.authSecret()).toBe(initialAuthSecret);
  expect(readNativePatient(byFreshRecovery.vault, patient.scopeId)?.fullName).toBe(
    "Paciente Persistente 99fa",
  );
  assertNoBakOrTmpFiles(directory);
  manager.lock();

  const restoredVaultPath = join(cleanRestoreDir, "clinic.plumavault");
  const restoredMetaPath = vaultMetaPath(restoredVaultPath);
  expect(existsSync(restoredMetaPath)).toBe(false);

  await expect(restoreSnapshot(snapshot.path, masterPassword, restoredVaultPath)).rejects.toThrow();
  await restoreSnapshot(snapshot.path, rotatedMaster, restoredVaultPath);

  const restoredManager = new VaultManager(restoredVaultPath, {
    osKeyring: createMemoryOsKeyring(false).adapter,
  });
  managers.push(restoredManager);

  const openedForMeta = await openVault(restoredVaultPath, rotatedMaster);
  try {
    const rebuilt = await restoredManager.prepareRestoredMeta(
      openedForMeta,
      rotatedMaster,
      toVaultPublicProfiles(openedForMeta),
    );
    writeVaultMetaAtomic(restoredMetaPath, rebuilt.meta);
    expect(rebuilt.recoveryKey).toBeNull();
  } finally {
    openedForMeta.close();
  }

  expect(existsSync(restoredMetaPath)).toBe(true);
  assertNoBakOrTmpFiles(cleanRestoreDir);

  await expect(restoredManager.unlockWithMasterPassword(masterPassword)).rejects.toThrow();
  await expect(
    restoredManager.unlockWithRecoveryKey(created.recoveryKey, postRecoveryMaster),
  ).rejects.toThrow();

  const unlockedByNewMaster = await restoredManager.unlockWithMasterPassword(rotatedMaster);
  expect(readNativePatient(unlockedByNewMaster.vault, patient.scopeId)?.fullName).toBe(
    "Paciente Persistente 99fa",
  );
  if (unlockedByNewMaster.status.state === "unlocked") {
    expect(unlockedByNewMaster.status.inactivityTimeoutMinutes).toBe(30);
    expect(unlockedByNewMaster.status.exposeProfilesOnLan).toBe(false);
  }
  restoredManager.lock();

  const unlockedByNewRecovery = await restoredManager.unlockWithRecoveryKey(
    regenerated.recoveryKey,
    postRecoveryMaster,
  );
  expect(readNativePatient(unlockedByNewRecovery.vault, patient.scopeId)?.fullName).toBe(
    "Paciente Persistente 99fa",
  );
  restoredManager.lock();

  await expect(restoredManager.unlockWithMasterPassword(rotatedMaster)).rejects.toThrow();
  const unlockedByPostRecovery = await restoredManager.unlockWithMasterPassword(postRecoveryMaster);
  expect(readNativePatient(unlockedByPostRecovery.vault, patient.scopeId)?.fullName).toBe(
    "Paciente Persistente 99fa",
  );
  assertNoBakOrTmpFiles(cleanRestoreDir);
}, 30000);

test("OS keyring unavailability fails closed and Layer-2 user PIN lockout preserves password and admin access", async () => {
  const { manager } = makeWorkspace(false);
  const masterPassword = "SYNTHETIC_OS_UNAVAILABLE_MASTER_51c2";

  await expect(manager.createVault({ masterPassword, enableOsUnlock: true })).rejects.toMatchObject(
    { code: "os-keyring-unavailable" },
  );

  const created = await manager.createVault({ masterPassword, enableOsUnlock: false });
  expect(created.status.state).toBe("unlocked");
  if (created.status.state === "unlocked") {
    expect(created.status.methods.osKeyring).toBe(false);
    expect(created.status.methods.osKeyringAvailable).toBe(false);
  }
  await expect(manager.setOsUnlock(masterPassword, true)).rejects.toMatchObject({
    code: "os-keyring-unavailable",
  });

  const userPassword = "SYNTHETIC_DOCTOR_PASSWORD_62e1";
  const admin = await createInitialLocalAdmin(created.vault, {
    name: "Dra. PIN Teste",
    crm: "CRM/RJ 112233",
    specialty: "Pediatria",
    password: userPassword,
    pin: "7410",
  });

  for (let attempt = 1; attempt <= 5; attempt++) {
    await expect(signInWithPin(created.vault, { userId: admin.id, pin: "0000" })).rejects.toThrow();
  }
  await expect(signInWithPin(created.vault, { userId: admin.id, pin: "7410" })).rejects.toThrow(
    "PIN bloqueado",
  );

  const byPassword = await signInWithPassword(created.vault, {
    userId: admin.id,
    password: userPassword,
  });
  expect(byPassword.user.id).toBe(admin.id);
  expect(byPassword.user.pinLocked).toBe(true);
  expect(byPassword.user.hasPin).toBe(false);

  const headers = new Headers({ cookie: `pluma-health.session=${byPassword.token}` });
  expect(readVaultSession(created.vault, headers)?.user.id).toBe(admin.id);

  manager.lock();
  expect(() => readVaultSession(created.vault, headers)).toThrow("closed");
}, 15000);

test("onboarding secrets stay separate: profile password signs in, master password unlocks, neither crosses over", async () => {
  const { manager } = makeWorkspace(false);
  const masterPassword = "SYNTHETIC_MASTER_DISTINCT_5d21";
  const profilePassword = "SYNTHETIC_PROFILE_DISTINCT_8e04";

  const created = await manager.createVault({ masterPassword });
  const admin = await createInitialLocalAdmin(created.vault, {
    name: "Dra. Senhas Distintas",
    email: "senhas-distintas@example.invalid",
    password: profilePassword,
  });

  const signed = await signInWithPassword(created.vault, {
    userId: admin.id,
    password: profilePassword,
  });
  expect(signed.user.id).toBe(admin.id);
  // The master password is not a profile credential.
  await expect(
    signInWithPassword(created.vault, { userId: admin.id, password: masterPassword }),
  ).rejects.toThrow();

  manager.lock();
  // The profile password does not unlock the vault.
  await expect(manager.unlockWithMasterPassword(profilePassword)).rejects.toThrow();
  const unlocked = await manager.unlockWithMasterPassword(masterPassword);
  expect(unlocked.status.state).toBe("unlocked");
  // And the profile still signs in with its own password after relock.
  const again = await signInWithPassword(unlocked.vault, {
    userId: admin.id,
    password: profilePassword,
  });
  expect(again.user.id).toBe(admin.id);
}, 15000);
