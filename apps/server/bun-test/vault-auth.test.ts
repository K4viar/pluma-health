import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SESSION_TTL_MS,
  buildClearSessionCookie,
  buildSessionCookie,
  changeOwnPassword,
  createInitialLocalAdmin,
  createLocalUser,
  listAuthProfiles,
  listLocalUsers,
  readVaultSession,
  removeOwnPin,
  setOwnPin,
  signInWithPassword,
  signInWithPin,
  signOutSession,
  updateOwnLocalProfile,
} from "@pluma/server-runtime/native-auth";
import { createVault, openVault } from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";

const handles: Vault[] = [];
const directories: string[] = [];
const passphrase = "SYNTHETIC_AUTH_RECOVERY_b47c";
const email = "sentinel_auth_87f1@example.invalid";
const password = "SYNTHETIC_PASSWORD_8f313d!";
const name = "Pessoa Sintética AUTH_SENTINEL_52af";
const pin = "824691";

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-auth-"));
  directories.push(directory);
  const path = join(directory, "clinic.plumavault");
  const vault = await createVault(path, passphrase);
  handles.push(vault);
  return { vault, path, directory };
}

test("local encrypted auth creates profiles, issues cookies, supports PIN, survives reopen and leaves no plaintext", async () => {
  const { vault, path, directory } = await fixture();
  const admin = await createInitialLocalAdmin(vault, {
    name,
    email,
    crm: "CRM/SP 445566",
    specialty: "Clínica Médica",
    password,
    pin,
  });
  expect(admin.role).toBe("admin");
  expect(admin.hasPin).toBe(true);
  expect(listAuthProfiles(vault)).toHaveLength(1);

  await expect(
    signInWithPassword(vault, { userId: admin.id, password: "WRONG_SYNTHETIC_PASSWORD" }),
  ).rejects.toThrow();

  const signed = await signInWithPin(vault, { userId: admin.id, pin });
  const cookieHeader = buildSessionCookie(signed.token, { secure: false });
  expect(cookieHeader).toContain("HttpOnly");
  expect(cookieHeader).toContain("SameSite=Lax");
  expect(cookieHeader).toContain(`Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`);
  const clearedCookie = buildClearSessionCookie({ secure: false });
  expect(clearedCookie).toContain("Max-Age=0");
  expect(clearedCookie).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  const cookieOnly = cookieHeader.split(";")[0]!;
  const headers = new Headers({ cookie: cookieOnly });
  const active = readVaultSession(vault, headers);
  expect(active?.user.id).toBe(admin.id);
  expect(active?.user.crm).toBe("CRM/SP 445566");
  expect(active?.user.specialty).toBe("Clínica Médica");

  expect(signOutSession(vault, headers)?.sessionId).toBe(signed.sessionId);
  expect(readVaultSession(vault, headers)).toBeNull();

  const byIdentifierName = await signInWithPassword(vault, { identifier: name, password });
  expect(byIdentifierName.user.id).toBe(admin.id);
  const byIdentifierEmail = await signInWithPassword(vault, {
    identifier: email.toUpperCase(),
    password,
  });
  expect(byIdentifierEmail.user.id).toBe(admin.id);
  await expect(
    signInWithPassword(vault, { identifier: "desconhecido@example.invalid", password }),
  ).rejects.toThrow("Credenciais inválidas.");

  for (const file of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, file));
    for (const [field, value] of Object.entries({
      email,
      password,
      name,
      token: signed.token,
      crm: "CRM/SP 445566",
      pin,
    })) {
      expect(bytes.includes(Buffer.from(value)), `${file}: ${field} in UTF-8`).toBe(false);
      expect(bytes.includes(Buffer.from(value, "utf16le")), `${file}: ${field} in UTF-16LE`).toBe(
        false,
      );
    }
  }

  const persistentHeaders = new Headers({
    cookie: `pluma-health.session=${byIdentifierEmail.token}`,
  });
  expect(readVaultSession(vault, persistentHeaders)?.user.email).toBe(email);
  vault.close();
  expect(() => readVaultSession(vault, persistentHeaders)).toThrow("closed");
  expect(() => listLocalUsers(vault)).toThrow("closed");
  const reopened = await openVault(path, passphrase);
  handles.push(reopened);
  expect(readVaultSession(reopened, persistentHeaders)?.user.email).toBe(email);
});

test("profile updates, PIN rotation, duplicate refusal and password change session revocation preserve integrity", async () => {
  const { vault } = await fixture();
  const admin = await createInitialLocalAdmin(vault, { name, email, password });
  const actor = { id: admin.id, name: admin.name, role: "admin" as const };

  await expect(createInitialLocalAdmin(vault, { name: "Outro", password })).rejects.toThrow(
    "conflict",
  );
  await expect(
    createLocalUser(vault, actor, {
      name: "Duplicado",
      email,
      password,
      role: "clinician",
    }),
  ).rejects.toThrow("E-mail já cadastrado");

  const updated = updateOwnLocalProfile(vault, actor, {
    name: "Dra. Atualizada",
    crm: "CRM/MG 778899",
    specialty: "Neurologia",
  });
  expect(updated.name).toBe("Dra. Atualizada");
  expect(updated.crm).toBe("CRM/MG 778899");

  const withPin = await setOwnPin(
    vault,
    { ...actor, name: updated.name },
    { currentPassword: password, pin: "3690" },
  );
  expect(withPin.hasPin).toBe(true);
  expect((await signInWithPin(vault, { userId: admin.id, pin: "3690" })).user.id).toBe(admin.id);

  const removed = await removeOwnPin(
    vault,
    { ...actor, name: updated.name },
    { currentPassword: password },
  );
  expect(removed.hasPin).toBe(false);
  await expect(signInWithPin(vault, { userId: admin.id, pin: "3690" })).rejects.toThrow();

  const first = await signInWithPassword(vault, { userId: admin.id, password });
  const second = await signInWithPassword(vault, { userId: admin.id, password });
  const { revokedSessionIds } = await changeOwnPassword(
    vault,
    { id: admin.id, name: updated.name, role: "admin" },
    first.sessionId,
    { currentPassword: password, newPassword: password + "NEW", revokeOtherSessions: true },
  );
  expect(revokedSessionIds).toContain(second.sessionId);
  expect(
    readVaultSession(vault, new Headers({ cookie: `pluma-health.session=${first.token}` }))?.user
      .id,
  ).toBe(admin.id);
  expect(
    readVaultSession(vault, new Headers({ cookie: `pluma-health.session=${second.token}` })),
  ).toBeNull();

  await expect(signInWithPassword(vault, { userId: admin.id, password })).rejects.toThrow();
  const next = await signInWithPassword(vault, { userId: admin.id, password: password + "NEW" });
  expect(next.user.id).toBe(admin.id);
});
