import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { preparePatientRegistration } from "@medsuite/clinical-facts/patient";
import { prepareSystemAudit } from "@medsuite/clinical-facts/system-audit";
import { NativeSystemEventSchema } from "@medsuite/contracts/native-audit";
import { readNativePatient } from "@medsuite/projections/patient";
import {
  nativeSystemAuditReducer,
  nativeVaultReducer,
  readNativeSystemAudit,
  searchNativePatientsWithAudit,
} from "@medsuite/projections/system-audit";
import {
  changeOwnPassword,
  createInitialLocalAdmin,
  createLocalUser,
  deleteLocalUser,
  listLocalUsers,
  signInWithPassword,
  signOutSession,
  updateLocalUserRole,
  updateOwnLocalProfile,
} from "@medsuite/server-runtime/native-auth";
import { createVault, openVault } from "@medsuite/vault-store";
import type { Vault } from "@medsuite/vault-store";

const handles: Vault[] = [];
const directories: string[] = [];
const passphrase = "SYNTHETIC_AUDIT_RECOVERY_b47c";
const email = "audit-sentinel-174f@example.invalid";
const password = "SYNTHETIC_AUDIT_PASSWORD_8f313d!";
const name = "Pessoa Sintética AUDIT_SENTINEL_52af";
const actor = { id: "opaque_admin_17", name: "Administrador sintético", role: "admin" } as const;

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-system-audit-"));
  directories.push(directory);
  const path = join(directory, "clinic.pepvault");
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  return { vault, path, directory };
}

function auditEntry(type: "VaultUnlocked.v1" | "VaultRecoveryChanged.v1") {
  return {
    command: prepareSystemAudit({ type, actor: null, data: {} }, crypto.randomUUID()),
    reducer: nativeSystemAuditReducer,
  };
}

test("auth front door, privileged writes, clinical records and projection rebuild preserve semantic audit without plaintext", async () => {
  const { vault, directory } = await fixture();
  const created = await createInitialLocalAdmin(vault, { name, email, password });
  await expect(
    signInWithPassword(vault, { userId: created.id, password: "WRONG_SYNTHETIC_PASSWORD" }),
  ).rejects.toThrow();
  const signed = await signInWithPassword(vault, { userId: created.id, password });
  await changeOwnPassword(
    vault,
    { id: created.id, name: created.name, role: "admin" },
    signed.sessionId,
    { currentPassword: password, newPassword: password + "NEW", revokeOtherSessions: true },
  );
  signOutSession(vault, new Headers({ cookie: `pep-local.session=${signed.token}` }));
  const audit = readNativeSystemAudit(vault);
  const types = audit.map(({ event }) => event.type);
  for (const type of [
    "UserCreated.v1",
    "CredentialCreated.v1",
    "AuthenticationFailed.v1",
    "SessionStarted.v1",
    "PasswordCredentialChanged.v1",
    "SessionRevoked.v1",
  ] as const)
    expect(types).toContain(type);
  const user = audit.find(({ event }) => event.type === "UserCreated.v1")!;
  expect(user.event.data).toEqual({ userId: created.id, role: "admin" });
  const serialized = JSON.stringify(audit);
  const serializedData = JSON.stringify(audit.map(({ event }) => event.data));
  expect(serializedData).not.toContain(name);
  for (const value of [email, password, signed.token, passphrase]) {
    expect(serialized).not.toContain(value);
  }
  expect(vault.verify().facts).toBe(audit.length);

  const privilegedActor = { id: created.id, name: created.name, role: "admin" as const };
  const baseline = new Set(audit.map((entry) => entry.id));
  const secondaryEmail = "secondary-privileged-audit@example.invalid";
  const secondary = await createLocalUser(vault, privilegedActor, {
    name: "Membro Secundário",
    email: secondaryEmail,
    password,
    role: "viewer",
  });
  updateLocalUserRole(vault, privilegedActor, secondary.id, "clinician");
  updateOwnLocalProfile(vault, privilegedActor, { name: "Administrador atualizado" });
  deleteLocalUser(vault, { ...privilegedActor, name: "Administrador atualizado" }, secondary.id);
  const privilegedEvents = readNativeSystemAudit(vault)
    .filter((entry) => !baseline.has(entry.id))
    .map(({ event }) => event);
  const privilegedTypes: string[] = privilegedEvents.map((event) => event.type);
  for (const type of [
    "UserCreated.v1",
    "CredentialCreated.v1",
    "UserRoleChanged.v1",
    "UserProfileChanged.v1",
    "UserRemoved.v1",
    "CredentialRemoved.v1",
  ])
    expect(privilegedTypes).toContain(type);
  expect(privilegedEvents.every((event) => event.actor?.id === privilegedActor.id)).toBe(true);
  expect(JSON.stringify(privilegedEvents)).not.toContain(secondaryEmail);
  expect(listLocalUsers(vault)).toHaveLength(1);

  const result = vault.append(
    preparePatientRegistration(actor, {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético",
        documentId: "52998224725",
        dateOfBirth: "1990-01-01",
        sexGender: "female",
        phone: "11999999999",
        email: "",
        address: "",
        notes: "",
      },
    }),
    nativeVaultReducer,
  );
  const patient = readNativePatient(vault, result.scopeId);
  const state = vault.readSystemState();
  const beforeRebuild = readNativeSystemAudit(vault);
  vault.rebuildProjections(nativeVaultReducer);
  expect(readNativeSystemAudit(vault)).toEqual(beforeRebuild);
  expect(readNativePatient(vault, result.scopeId)).toEqual(patient);
  expect(vault.readSystemState()).toEqual(state);

  for (const value of [email, secondaryEmail, password, name, signed.token, passphrase]) {
    for (const file of readdirSync(directory)) {
      const bytes = readFileSync(join(directory, file));
      expect(bytes.includes(Buffer.from(value))).toBe(false);
      expect(bytes.includes(Buffer.from(value, "utf16le"))).toBe(false);
    }
  }
}, 30000);

test("system facts refuse forgery, CAS rolls back atomically and patient search audits without query strings", async () => {
  const { vault } = await fixture();
  const before = vault.verify();
  const { command } = auditEntry("VaultUnlocked.v1");
  expect(() => vault.append(command, nativeSystemAuditReducer)).toThrow();
  expect(() =>
    prepareSystemAudit({ type: "VaultUnlocked.v2", actor: null, data: {} }, crypto.randomUUID()),
  ).toThrow();
  expect(() =>
    prepareSystemAudit(
      { type: "VaultUnlocked.v1", actor: null, data: { password } },
      crypto.randomUUID(),
    ),
  ).toThrow();
  expect(() =>
    vault.appendSystem({ ...command, actorId: actor.id }, nativeSystemAuditReducer),
  ).toThrow();
  expect(vault.verify()).toEqual(before);
  for (const data of [{ status: 200 }, { status: 401, email }])
    expect(() =>
      Schema.decodeUnknownSync(NativeSystemEventSchema, { onExcessProperty: "error" })({
        type: "AuthenticationFailed.v1",
        actor: null,
        data,
      }),
    ).toThrow();

  const initialState = vault.readSystemState();
  const audit = auditEntry("VaultUnlocked.v1");
  expect(() =>
    vault.replaceSystemState(initialState.revision, { changed: true }, [
      { ...audit, command: { ...audit.command, type: "UnknownEvent.v1" } },
    ]),
  ).toThrow();
  expect(vault.readSystemState()).toEqual(initialState);
  expect(readNativeSystemAudit(vault)).toEqual([]);
  vault.replaceSystemState(initialState.revision, { accepted: true }, [audit]);
  const accepted = vault.readSystemState();
  expect(readNativeSystemAudit(vault)).toHaveLength(1);
  expect(() =>
    vault.replaceSystemState(initialState.revision, {}, [auditEntry("VaultUnlocked.v1")]),
  ).toThrow();
  expect(vault.readSystemState()).toEqual(accepted);
  expect(readNativeSystemAudit(vault)).toHaveLength(1);

  const searchResult = searchNativePatientsWithAudit(vault, actor, {
    search: "SYNTHETIC_SEARCH_SENTINEL_5ca3",
    limit: 7,
    offset: 2,
  });
  expect(searchResult).toEqual({ patients: [], total: 0 });
  const searchEvents = readNativeSystemAudit(vault)
    .map(({ event }) => event)
    .filter((event) => event.type === "PatientSearchPerformed.v1");
  expect(searchEvents).toEqual([
    { type: "PatientSearchPerformed.v1", actor, data: { resultCount: 0, limit: 7, offset: 2 } },
  ]);
  expect(JSON.stringify(readNativeSystemAudit(vault))).not.toContain(
    "SYNTHETIC_SEARCH_SENTINEL_5ca3",
  );
  expect(() => searchNativePatientsWithAudit(vault, { ...actor, role: "intruder" }, {})).toThrow();
  expect(readNativeSystemAudit(vault)).toHaveLength(2);
});

test("recovery audit and rewrap commit atomically without changing signing or auth keys", async () => {
  const { vault, path } = await fixture();
  const secret = vault.authSecret();
  const state = vault.readSystemState();
  const audit = auditEntry("VaultRecoveryChanged.v1");
  await expect(
    vault.changeRecoveryPassphrase(passphrase, password, [
      { ...audit, command: { ...audit.command, type: "UnknownEvent.v1" } },
    ]),
  ).rejects.toThrow();
  expect(readNativeSystemAudit(vault)).toEqual([]);
  const original = await openVault(path, passphrase);
  handles.push(original);
  original.close();
  await vault.changeRecoveryPassphrase(passphrase, password, [audit]);
  expect(vault.authSecret()).toBe(secret);
  expect(vault.readSystemState()).toEqual(state);
  expect(readNativeSystemAudit(vault).map(({ event }) => event.type)).toEqual([
    "VaultRecoveryChanged.v1",
  ]);
  vault.close();
  await expect(openVault(path, passphrase)).rejects.toThrow();
  const reopened = await openVault(path, password);
  handles.push(reopened);
  expect(reopened.authSecret()).toBe(secret);
  expect(readNativeSystemAudit(reopened)).toHaveLength(1);
}, 15000);
