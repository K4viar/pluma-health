import {
  professionalDocumentProfileSchema,
  type ProfessionalDocumentProfile,
} from "@pluma/contracts/clinical/document-identity";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import type { PublicAuthProfile, UserSession } from "@pluma/contracts/auth";
import { pinCodeSchema, publicAuthProfileSchema, userSessionSchema } from "@pluma/contracts/auth";
import type { NativeSystemEvent } from "@pluma/contracts/native-audit";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { Role } from "@pluma/contracts/permissions";
import { roleSchema } from "@pluma/contracts/permissions";
import type { VaultInactivityTimeout, VaultPublicProfile } from "@pluma/contracts/vault";
import { VaultInactivityTimeoutSchema } from "@pluma/contracts/vault";
import { nativeSystemAuditReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import { hashPasswordOrPin, verifyPasswordOrPin } from "@pluma/vault-crypto";
import type { PasswordKeyEnvelope, StoredSecretHash } from "@pluma/vault-crypto";
import { VaultError } from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";
import { PasswordKeyEnvelopeSchema } from "../vault/meta-store";

export const SESSION_COOKIE_NAME = "pluma-health.session";
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const USER_PIN_MAX_ATTEMPTS = 5;

const Argon2KdfSchema = Schema.Struct({
  algorithm: Schema.Literal("argon2id"),
  version: Schema.Literal(19),
  memoryKiB: Schema.Int.check(Schema.isBetween({ minimum: 16384, maximum: 262144 })),
  passes: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 12 })),
  parallelism: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
  keylen: Schema.Literal(32),
  salt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

const StoredSecretHashSchema = Schema.Struct({
  version: Schema.Literal(1),
  kdf: Argon2KdfSchema,
  hash: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
});

const LocalPinRecordSchema = Schema.Struct({
  hash: StoredSecretHashSchema,
  failedAttempts: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: USER_PIN_MAX_ATTEMPTS }),
  ),
});

const LocalUserRecordSchema = Schema.Struct({
  professionalDocumentProfile: Schema.optionalKey(Schema.NullOr(professionalDocumentProfileSchema)),
  documentProfileRevision: Schema.optionalKey(Schema.NonEmptyString),
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  name: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(120)),
  email: Schema.String.check(Schema.isMaxLength(254)),
  crm: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  signingIdentity: Schema.optionalKey(
    Schema.Struct({
      cpf: Schema.String.check(Schema.isPattern(/^\d{11}$/u)),
      crm: Schema.String,
      boundAt: Schema.String,
    }),
  ),
  specialty: Schema.NullOr(Schema.String.check(Schema.isMaxLength(120))),
  role: roleSchema,
  passwordHash: StoredSecretHashSchema,
  pin: Schema.NullOr(LocalPinRecordSchema),
  pinLocked: Schema.Boolean,
  createdAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  updatedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

const LocalSessionRecordSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  userId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  tokenHash: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  expiresAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  ipAddress: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))),
  userAgent: Schema.NullOr(Schema.String.check(Schema.isMaxLength(512))),
  createdAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  updatedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});

const VaultSecurityStateSchema = Schema.Struct({
  inactivityTimeoutMinutes: VaultInactivityTimeoutSchema,
  exposeProfilesOnLan: Schema.Boolean,
});

const LocalAuthStateSchema = Schema.Struct({
  version: Schema.Literal(2),
  users: Schema.Array(LocalUserRecordSchema),
  sessions: Schema.Array(LocalSessionRecordSchema),
  vaultRecoveryKey: Schema.optional(Schema.NullOr(PasswordKeyEnvelopeSchema)),
  securitySettings: Schema.optional(VaultSecurityStateSchema),
  googleCalendar: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  aiProviderKeys: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Record(
        Schema.String,
        Schema.Struct({
          baseUrl: Schema.String,
          key: Schema.NonEmptyString,
        }),
      ),
    ),
  ),
});

export type LocalUserRecord = typeof LocalUserRecordSchema.Type;
export type LocalSessionRecord = typeof LocalSessionRecordSchema.Type;
export type LocalAuthState = typeof LocalAuthStateSchema.Type;

export interface VaultSyncedMeta {
  readonly recoveryKeyEnvelope: PasswordKeyEnvelope | null;
  readonly inactivityTimeoutMinutes: VaultInactivityTimeout;
  readonly exposeProfilesOnLan: boolean;
}

export interface VaultSessionInfo {
  readonly user: UserSession;
  readonly sessionId: string;
  readonly expiresAt: number;
}

export interface SessionMetadata {
  readonly ipAddress?: string | null;
  readonly userAgent?: string | null;
}

function emptyState(): LocalAuthState {
  return {
    version: 2,
    users: [],
    sessions: [],
    vaultRecoveryKey: null,
    securitySettings: { inactivityTimeoutMinutes: null, exposeProfilesOnLan: false },
  };
}

function isEmptyObject(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

function validateAuthState(state: LocalAuthState): void {
  const userIds = new Set<string>();
  const emails = new Set<string>();
  const signingCpfs = new Set<string>();
  const sessionIds = new Set<string>();
  const tokenHashes = new Set<string>();

  for (const user of state.users) {
    if (userIds.has(user.id)) throw new VaultError("conflict");
    userIds.add(user.id);
    if (user.signingIdentity) {
      if (signingCpfs.has(user.signingIdentity.cpf)) throw new VaultError("conflict");
      signingCpfs.add(user.signingIdentity.cpf);
    }
    if (user.email.length > 0) {
      const normalized = user.email.trim().toLowerCase();
      if (normalized !== user.email) throw new VaultError("integrity");
      if (emails.has(normalized)) throw new VaultError("conflict");
      emails.add(normalized);
    }
  }
  for (const session of state.sessions) {
    if (sessionIds.has(session.id) || tokenHashes.has(session.tokenHash))
      throw new VaultError("conflict");
    if (!userIds.has(session.userId)) throw new VaultError("integrity");
    sessionIds.add(session.id);
    tokenHashes.add(session.tokenHash);
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }
  }
  return value;
}

// Decoded auth state memoized per vault instance, keyed by the
// authenticated system-state revision + snapshot id. This is not a
// session-validity cache and has no TTL: every read still goes through
// vault.readSystemStateIdentity() (which throws on a locked/closed vault and
// reflects revocation writes immediately as a new revision), and the
// expiry/revocation decision is made per request on the returned state.
// Cleared explicitly on VaultManager.lock() and collected with the vault
// object via WeakMap on close/GC.
const decodedAuthStates = new WeakMap<
  Vault,
  { revision: number; snapshotId: string; state: Readonly<LocalAuthState> }
>();

export function clearDecodedAuthState(vault: Vault): void {
  decodedAuthStates.delete(vault);
}

function readLocalAuthStateView(vault: Vault): {
  revision: number;
  state: Readonly<LocalAuthState>;
} {
  const identity = vault.readSystemStateIdentity();
  const cached = decodedAuthStates.get(vault);
  if (cached && cached.revision === identity.revision && cached.snapshotId === identity.snapshotId)
    return { revision: identity.revision, state: cached.state };
  const snapshot = vault.readSystemState();
  const decoded = deepFreeze(decodeLocalAuthState(snapshot.value));
  decodedAuthStates.set(vault, {
    revision: snapshot.revision,
    snapshotId: snapshot.snapshotId,
    state: decoded,
  });
  return { revision: snapshot.revision, state: decoded };
}

export function readLocalAuthStateReadonly(vault: Vault): {
  revision: number;
  state: Readonly<LocalAuthState>;
} {
  return readLocalAuthStateView(vault);
}

export function readLocalAuthState(vault: Vault): { revision: number; state: LocalAuthState } {
  const view = readLocalAuthStateView(vault);
  return { revision: view.revision, state: structuredClone(view.state) };
}

function decodeLocalAuthState(value: unknown): LocalAuthState {
  if (isEmptyObject(value)) return emptyState();
  let parsed: LocalAuthState;
  try {
    const authState =
      value && typeof value === "object" && Object.hasOwn(value, "audioReviewTelemetry")
        ? Object.fromEntries(
            Object.entries(value).filter(([key]) => key !== "audioReviewTelemetry"),
          )
        : value;
    parsed = Schema.decodeUnknownSync(LocalAuthStateSchema, { onExcessProperty: "error" })(
      authState,
    );
  } catch {
    throw new VaultError("integrity");
  }
  validateAuthState(parsed);
  return {
    ...parsed,
    users: parsed.users.map((user) => ({ ...user, pin: user.pin ? { ...user.pin } : null })),
    sessions: parsed.sessions.map((session) => ({ ...session })),
    vaultRecoveryKey: parsed.vaultRecoveryKey ?? null,
    securitySettings: parsed.securitySettings ?? {
      inactivityTimeoutMinutes: null,
      exposeProfilesOnLan: false,
    },
  };
}

export function readVaultSyncedMeta(vault: Vault): VaultSyncedMeta {
  const { state } = readLocalAuthState(vault);
  return {
    recoveryKeyEnvelope: state.vaultRecoveryKey ?? null,
    inactivityTimeoutMinutes: state.securitySettings?.inactivityTimeoutMinutes ?? null,
    exposeProfilesOnLan: state.securitySettings?.exposeProfilesOnLan ?? false,
  };
}

export function syncVaultMetaIntoSystemState(
  vault: Vault,
  update: {
    recoveryKeyEnvelope?: PasswordKeyEnvelope | null | undefined;
    inactivityTimeoutMinutes?: VaultInactivityTimeout | undefined;
    exposeProfilesOnLan?: boolean | undefined;
  },
  events: readonly NativeSystemEvent[] = [],
): void {
  const { revision, state } = readLocalAuthState(vault);
  const currentSecurity = state.securitySettings ?? {
    inactivityTimeoutMinutes: null,
    exposeProfilesOnLan: false,
  };
  const next: LocalAuthState = {
    ...state,
    vaultRecoveryKey:
      update.recoveryKeyEnvelope !== undefined
        ? update.recoveryKeyEnvelope
        : (state.vaultRecoveryKey ?? null),
    securitySettings: {
      inactivityTimeoutMinutes:
        update.inactivityTimeoutMinutes !== undefined
          ? update.inactivityTimeoutMinutes
          : currentSecurity.inactivityTimeoutMinutes,
      exposeProfilesOnLan:
        update.exposeProfilesOnLan !== undefined
          ? update.exposeProfilesOnLan
          : currentSecurity.exposeProfilesOnLan,
    },
  };
  const serialized: unknown = JSON.parse(JSON.stringify(next));
  vault.replaceSystemState(revision, serialized, auditEntries(events));
}

function auditEntries(events: readonly NativeSystemEvent[]) {
  return events.map((event) => ({
    command: prepareSystemAudit(event, newId()),
    reducer: nativeSystemAuditReducer,
  }));
}

function persistAuthState(
  vault: Vault,
  expectedRevision: number,
  previous: LocalAuthState,
  next: LocalAuthState,
  actor: NativeActor | null,
  events: readonly NativeSystemEvent[],
): number {
  if (actor && previous.users.length > 0) {
    const current = previous.users.find((user) => user.id === actor.id);
    if (!current || current.role !== actor.role) throw new VaultError("conflict");
  }
  if (
    previous.users.some((user) => user.role === "admin") &&
    !next.users.some((user) => user.role === "admin")
  ) {
    throw new VaultError("conflict");
  }
  const merged: LocalAuthState = {
    ...previous,
    users: next.users,
    sessions: next.sessions,
    vaultRecoveryKey:
      next.vaultRecoveryKey !== undefined
        ? next.vaultRecoveryKey
        : (previous.vaultRecoveryKey ?? null),
    securitySettings:
      next.securitySettings !== undefined
        ? next.securitySettings
        : (previous.securitySettings ?? {
            inactivityTimeoutMinutes: null,
            exposeProfilesOnLan: false,
          }),
  };
  validateAuthState(merged);
  const serialized: unknown = JSON.parse(JSON.stringify(merged));
  return vault.replaceSystemState(expectedRevision, serialized, auditEntries(events));
}

function hashSessionToken(vault: Vault, token: string): string {
  return createHmac("sha256", vault.authSecret()).update(token, "utf8").digest("base64url");
}

const profileHonorifics = new Set(["dr", "dra", "prof", "profa", "enf", "sr", "sra"]);

function initialsOf(name: string): string {
  const rawParts = name
    .trim()
    .split(/\s+/u)
    .filter((part) => part.length > 0);
  const firstToken = (rawParts[0] ?? "").replace(/\.$/u, "").toLowerCase();
  const parts =
    rawParts.length > 1 && profileHonorifics.has(firstToken) ? rawParts.slice(1) : rawParts;
  if (parts.length === 0) return "PL";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toLocaleUpperCase("pt-BR");
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toLocaleUpperCase("pt-BR");
}

export function toPublicUser(user: LocalUserRecord): UserSession {
  const hasPin = user.pin !== null && !user.pinLocked;
  const attemptsRemaining = hasPin
    ? Math.max(0, USER_PIN_MAX_ATTEMPTS - (user.pin?.failedAttempts ?? 0))
    : 0;
  return Schema.decodeUnknownSync(userSessionSchema)({
    professionalDocumentProfile: user.professionalDocumentProfile ?? null,
    documentProfileRevision: user.documentProfileRevision ?? user.updatedAt,
    id: user.id,
    name: user.name,
    email: user.email,
    crm: user.crm,
    specialty: user.specialty,
    role: user.role,
    hasPin,
    pinLocked: user.pinLocked,
    pinAttemptsRemaining: attemptsRemaining,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  });
}

export function toPublicProfile(user: LocalUserRecord): PublicAuthProfile {
  const hasPin = user.pin !== null && !user.pinLocked;
  const attemptsRemaining = hasPin
    ? Math.max(0, USER_PIN_MAX_ATTEMPTS - (user.pin?.failedAttempts ?? 0))
    : 0;
  return Schema.decodeUnknownSync(publicAuthProfileSchema)({
    id: user.id,
    name: user.name,
    crm: user.crm,
    specialty: user.specialty,
    role: user.role,
    hasPin,
    pinLocked: user.pinLocked,
    pinAttemptsRemaining: attemptsRemaining,
  });
}

export function toVaultPublicProfiles(vault: Vault): VaultPublicProfile[] {
  const { state } = readLocalAuthState(vault);
  return state.users.map((user) => {
    const hasPin = user.pin !== null && !user.pinLocked;
    return {
      id: user.id,
      displayName: user.name,
      initials: initialsOf(user.name),
      role: user.role,
      hasPin,
      pinLocked: user.pinLocked,
      pinAttemptsRemaining: hasPin
        ? Math.max(0, USER_PIN_MAX_ATTEMPTS - (user.pin?.failedAttempts ?? 0))
        : 0,
    };
  });
}

export function parseSessionCookie(headers: Headers): string | null {
  const header = headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const value = part.slice(separator + 1).trim();
    if (value.length >= 32 && value.length <= 128 && /^[A-Za-z0-9_-]+$/u.test(value)) {
      return value;
    }
  }
  return null;
}

export function buildSessionCookie(
  token: string,
  options: { secure: boolean; maxAgeSeconds?: number },
): string {
  const maxAge = options.maxAgeSeconds ?? Math.floor(SESSION_TTL_MS / 1000);
  const segments = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (options.secure) segments.push("Secure");
  return segments.join("; ");
}

export function buildClearSessionCookie(options: { secure: boolean }): string {
  const segments = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (options.secure) segments.push("Secure");
  return segments.join("; ");
}

function normalizeEmail(email?: string): string {
  return email ? email.trim().toLowerCase() : "";
}

function normalizeOptionalText(value?: string | null): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function pruneExpiredSessions(sessions: readonly LocalSessionRecord[]): LocalSessionRecord[] {
  const now = Date.now();
  return sessions.filter((session) => Date.parse(session.expiresAt) > now);
}

export function needsInitialSetup(vault: Vault): boolean {
  return readLocalAuthState(vault).state.users.length === 0;
}

export function listAuthProfiles(vault: Vault): PublicAuthProfile[] {
  const { state } = readLocalAuthState(vault);
  return state.users
    .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(toPublicProfile);
}

export function listLocalUsers(vault: Vault): UserSession[] {
  const { state } = readLocalAuthState(vault);
  return state.users.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(toPublicUser);
}

export async function createInitialLocalAdmin(
  vault: Vault,
  input: {
    name: string;
    email?: string | undefined;
    crm?: string | null | undefined;
    specialty?: string | null | undefined;
    password: string;
    pin?: string | undefined;
  },
): Promise<UserSession> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new AppError("Nome inválido.", 400);
  if (input.pin !== undefined && !Schema.is(pinCodeSchema)(input.pin)) {
    throw new AppError("O PIN deve conter entre 4 e 6 dígitos numéricos.", 400);
  }
  const initial = readLocalAuthState(vault);
  if (initial.state.users.length > 0) throw new VaultError("conflict");

  const passwordHash = await hashPasswordOrPin(input.password, { minLength: 8, maxLength: 128 });
  const pinHash: StoredSecretHash | null =
    input.pin !== undefined
      ? await hashPasswordOrPin(input.pin, { minLength: 4, maxLength: 6 })
      : null;

  const { revision, state } = readLocalAuthState(vault);
  if (state.users.length > 0) throw new VaultError("conflict");

  const now = new Date().toISOString();
  const userId = newId();
  const user: LocalUserRecord = {
    id: userId,
    name,
    email: normalizeEmail(input.email),
    crm: normalizeOptionalText(input.crm),
    specialty: normalizeOptionalText(input.specialty),
    role: "admin",
    passwordHash,
    pin: pinHash ? { hash: pinHash, failedAttempts: 0 } : null,
    pinLocked: false,
    createdAt: now,
    updatedAt: now,
  };
  const next: LocalAuthState = {
    version: 2,
    users: [user],
    sessions: [],
  };
  const events: NativeSystemEvent[] = [
    { type: "UserCreated.v1", actor: null, data: { userId, role: "admin" } },
    { type: "CredentialCreated.v1", actor: null, data: { userId, accountId: userId } },
  ];
  if (pinHash) events.push({ type: "UserPinChanged.v1", actor: null, data: { userId } });

  persistAuthState(vault, revision, state, next, null, events);
  return toPublicUser(user);
}

export async function createLocalUser(
  vault: Vault,
  actor: NativeActor,
  input: {
    name: string;
    email?: string | undefined;
    crm?: string | null | undefined;
    specialty?: string | null | undefined;
    password: string;
    pin?: string | undefined;
    role: Role;
  },
): Promise<UserSession> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new AppError("Nome inválido.", 400);
  if (input.pin !== undefined && !Schema.is(pinCodeSchema)(input.pin)) {
    throw new AppError("O PIN deve conter entre 4 e 6 dígitos numéricos.", 400);
  }
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPasswordOrPin(input.password, { minLength: 8, maxLength: 128 });
  const pinHash: StoredSecretHash | null =
    input.pin !== undefined
      ? await hashPasswordOrPin(input.pin, { minLength: 4, maxLength: 6 })
      : null;

  const { revision, state } = readLocalAuthState(vault);
  if (email.length > 0 && state.users.some((existing) => existing.email === email)) {
    throw new AppError("E-mail já cadastrado.", 409);
  }
  const now = new Date().toISOString();
  const userId = newId();
  const user: LocalUserRecord = {
    id: userId,
    name,
    email,
    crm: normalizeOptionalText(input.crm),
    specialty: normalizeOptionalText(input.specialty),
    role: input.role,
    passwordHash,
    pin: pinHash ? { hash: pinHash, failedAttempts: 0 } : null,
    pinLocked: false,
    createdAt: now,
    updatedAt: now,
  };
  const next: LocalAuthState = {
    version: 2,
    users: [...state.users, user],
    sessions: pruneExpiredSessions(state.sessions),
  };
  const events: NativeSystemEvent[] = [
    { type: "UserCreated.v1", actor, data: { userId, role: input.role } },
    { type: "CredentialCreated.v1", actor, data: { userId, accountId: userId } },
  ];
  if (pinHash) events.push({ type: "UserPinChanged.v1", actor, data: { userId } });

  persistAuthState(vault, revision, state, next, actor, events);
  return toPublicUser(user);
}

export function updateLocalUserRole(
  vault: Vault,
  actor: NativeActor,
  userId: string,
  role: Role,
): UserSession {
  if (actor.id === userId && role !== "admin") {
    throw new AppError("Não é possível remover o próprio perfil de administrador.", 400);
  }
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === userId);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const existing = state.users[index]!;
  if (
    existing.role === "admin" &&
    role !== "admin" &&
    state.users.filter((user) => user.role === "admin").length <= 1
  ) {
    throw new AppError("A clínica precisa manter um administrador.", 409);
  }
  const updated: LocalUserRecord = {
    ...existing,
    role,
    updatedAt: new Date().toISOString(),
  };
  const users = [...state.users];
  users[index] = updated;
  const events: NativeSystemEvent[] =
    existing.role !== role
      ? [
          {
            type: "UserRoleChanged.v1",
            actor,
            data: { userId, previousRole: existing.role, role },
          },
        ]
      : [];
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users, sessions: pruneExpiredSessions(state.sessions) },
    actor,
    events,
  );
  return toPublicUser(updated);
}

/** Called only after a certificate signature and its CPF have been independently verified. */
export function bindVerifiedSigningIdentity(
  vault: Vault,
  actor: NativeActor,
  cpf: string,
  crm: string,
): void {
  const { revision, state } = readLocalAuthState(vault);
  const user = state.users.find((item) => item.id === actor.id);
  if (
    !user ||
    !user.crm ||
    user.crm !== crm ||
    !/^\d{11}$/u.test(cpf) ||
    state.users.some((item) => item.id !== actor.id && item.signingIdentity?.cpf === cpf)
  )
    throw new AppError("Identidade profissional incompatível com o cadastro.", 409);
  if (user.signingIdentity) {
    if (user.signingIdentity.cpf !== cpf || user.signingIdentity.crm !== crm)
      throw new AppError("Identidade de assinatura já vinculada a outro cadastro.", 409);
    return;
  }
  const users = state.users.map((item) =>
    item.id === actor.id
      ? { ...item, signingIdentity: { cpf, crm, boundAt: new Date().toISOString() } }
      : item,
  );
  persistAuthState(vault, revision, state, { ...state, users }, actor, [
    { type: "UserProfileChanged.v1", actor, data: { userId: actor.id } },
  ]);
}

export function updateOwnLocalProfile(
  vault: Vault,
  actor: NativeActor,
  input: {
    name?: string | undefined;
    crm?: string | null | undefined;
    specialty?: string | null | undefined;
    professionalDocumentProfile?: ProfessionalDocumentProfile | null;
  },
): UserSession {
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === actor.id);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const existing = state.users[index]!;
  const requestedCrm = input.crm !== undefined ? normalizeOptionalText(input.crm) : existing.crm;
  const profile =
    input.professionalDocumentProfile !== undefined
      ? input.professionalDocumentProfile
      : requestedCrm !== existing.crm
        ? null
        : (existing.professionalDocumentProfile ?? null);
  const crm = profile ? `CRM/${profile.crmUf} ${profile.crmNumber}` : requestedCrm;
  const updated: LocalUserRecord = {
    ...existing,
    professionalDocumentProfile: profile,
    documentProfileRevision: newId(),
    name: input.name !== undefined ? input.name.trim() : existing.name,
    crm,
    specialty:
      input.specialty !== undefined ? normalizeOptionalText(input.specialty) : existing.specialty,
    updatedAt: new Date().toISOString(),
  };
  const users = [...state.users];
  users[index] = updated;
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users, sessions: pruneExpiredSessions(state.sessions) },
    actor,
    [{ type: "UserProfileChanged.v1", actor, data: { userId: actor.id } }],
  );
  return toPublicUser(updated);
}

export function createSessionForUser(
  vault: Vault,
  userId: string,
  meta: SessionMetadata = {},
): { user: UserSession; sessionId: string; token: string; expiresAt: number } {
  const { revision, state } = readLocalAuthState(vault);
  const user = state.users.find((entry) => entry.id === userId);
  if (!user) throw new AppError("Usuário não encontrado.", 404);

  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const sessionId = newId();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(vault, token);
  const record: LocalSessionRecord = {
    id: sessionId,
    userId: user.id,
    tokenHash,
    expiresAt: new Date(expiresAt).toISOString(),
    ipAddress: meta.ipAddress?.slice(0, 128) ?? null,
    userAgent: meta.userAgent?.slice(0, 512) ?? null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  const next: LocalAuthState = {
    version: 2,
    users: state.users,
    sessions: [...pruneExpiredSessions(state.sessions), record],
  };
  persistAuthState(vault, revision, state, next, null, [
    { type: "SessionStarted.v1", actor: null, data: { userId: user.id, sessionId } },
  ]);
  return { user: toPublicUser(user), sessionId, token, expiresAt };
}

function resolvePasswordTarget(
  users: readonly LocalUserRecord[],
  input: {
    userId?: string | undefined;
    email?: string | undefined;
    identifier?: string | undefined;
  },
): LocalUserRecord | undefined {
  if (input.userId) {
    return users.find((user) => user.id === input.userId);
  }
  const normalizedEmail = normalizeEmail(input.email);
  if (normalizedEmail.length > 0) {
    return users.find((user) => user.email === normalizedEmail);
  }
  const normalizedIdentifier = input.identifier?.trim().toLowerCase() ?? "";
  if (normalizedIdentifier.length > 0) {
    const byEmail = users.find((user) => user.email === normalizedIdentifier);
    if (byEmail) return byEmail;
    const byName = users.filter((user) => user.name.trim().toLowerCase() === normalizedIdentifier);
    return byName.length === 1 ? byName[0] : undefined;
  }
  return users.length === 1 ? users[0] : undefined;
}

// Sign-in is split into prepare / verify / complete so the HTTP layer can
// run the Argon2 derivation outside the global vault semaphore while
// keeping rate-limit accounting atomic: the caller reserves an attempt
// slot inside the semaphore (prepare), derives outside it, and records
// the outcome inside it again (complete). Complete re-reads the auth
// state and refuses if the credential hash changed during derivation, so
// a password/PIN changed or locked mid-flight is never accepted.
export interface PreparedPasswordSignIn {
  readonly userId: string | null;
  readonly hash: StoredSecretHash | null;
}

export function preparePasswordSignIn(
  vault: Vault,
  input: {
    userId?: string | undefined;
    email?: string | undefined;
    identifier?: string | undefined;
  },
): PreparedPasswordSignIn {
  const { state } = readLocalAuthStateView(vault);
  const target = resolvePasswordTarget(state.users, input);
  return {
    userId: target?.id ?? null,
    hash: target?.passwordHash ?? state.users[0]?.passwordHash ?? null,
  };
}

export async function verifyPreparedPassword(
  prepared: PreparedPasswordSignIn,
  password: string,
): Promise<boolean> {
  if (!prepared.hash) return false;
  const valid = await verifyPasswordOrPin(password, prepared.hash, {
    minLength: 1,
    maxLength: 128,
  });
  return prepared.userId !== null && valid;
}

export function completePasswordSignIn(
  vault: Vault,
  prepared: PreparedPasswordSignIn,
  valid: boolean,
  meta: SessionMetadata = {},
): { user: UserSession; sessionId: string; token: string; expiresAt: number } {
  const { state } = readLocalAuthState(vault);
  const current = prepared.userId
    ? state.users.find((user) => user.id === prepared.userId)
    : undefined;
  if (
    !valid ||
    !current ||
    JSON.stringify(current.passwordHash) !== JSON.stringify(prepared.hash)
  ) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor: null, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Credenciais inválidas.", 401);
  }
  return createSessionForUser(vault, current.id, meta);
}

export async function signInWithPassword(
  vault: Vault,
  input: {
    userId?: string | undefined;
    email?: string | undefined;
    identifier?: string | undefined;
    password: string;
  },
  meta: SessionMetadata = {},
): Promise<{ user: UserSession; sessionId: string; token: string; expiresAt: number }> {
  const prepared = preparePasswordSignIn(vault, input);
  const valid = await verifyPreparedPassword(prepared, input.password);
  return completePasswordSignIn(vault, prepared, valid, meta);
}

export interface PreparedPinSignIn {
  readonly userId: string;
  readonly hash: StoredSecretHash;
  readonly failedAttempts: number;
}

export function preparePinSignIn(vault: Vault, userId: string): PreparedPinSignIn {
  const { state } = readLocalAuthStateView(vault);
  const target = state.users.find((user) => user.id === userId);
  if (!target) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor: null, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Perfil não encontrado.", 401);
  }
  if (!target.pin || target.pinLocked) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor: null, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError(
      target.pinLocked
        ? "PIN bloqueado após 5 tentativas inválidas. Entre com sua senha."
        : "Este perfil não possui PIN configurado. Entre com sua senha.",
      401,
    );
  }
  return { userId, hash: target.pin.hash, failedAttempts: target.pin.failedAttempts };
}

export async function verifyPreparedPin(
  prepared: PreparedPinSignIn,
  pin: string,
): Promise<boolean> {
  return Schema.is(pinCodeSchema)(pin)
    ? verifyPasswordOrPin(pin, prepared.hash, { minLength: 4, maxLength: 6 })
    : false;
}

export function completePinSignIn(
  vault: Vault,
  prepared: PreparedPinSignIn,
  valid: boolean,
  meta: SessionMetadata = {},
): { user: UserSession; sessionId: string; token: string; expiresAt: number } {
  const { revision, state } = readLocalAuthState(vault);
  const currentIndex = state.users.findIndex((user) => user.id === prepared.userId);
  if (currentIndex < 0) throw new AppError("Perfil não encontrado.", 401);
  const current = state.users[currentIndex]!;
  if (!current.pin || current.pinLocked) {
    throw new AppError("PIN bloqueado após 5 tentativas inválidas. Entre com sua senha.", 401);
  }
  if (JSON.stringify(current.pin.hash) !== JSON.stringify(prepared.hash)) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor: null, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Credenciais inválidas.", 401);
  }

  if (!valid) {
    const nextFailures = Math.min(USER_PIN_MAX_ATTEMPTS, current.pin.failedAttempts + 1);
    const lockedOut = nextFailures >= USER_PIN_MAX_ATTEMPTS;
    const users = [...state.users];
    users[currentIndex] = {
      ...current,
      pin: lockedOut ? null : { ...current.pin, failedAttempts: nextFailures },
      pinLocked: lockedOut,
      updatedAt: new Date().toISOString(),
    };
    const events: NativeSystemEvent[] = [
      { type: "AuthenticationFailed.v1", actor: null, data: { status: 401 } },
    ];
    if (lockedOut) {
      events.push({ type: "UserPinLockedOut.v1", actor: null, data: { userId: current.id } });
    }
    persistAuthState(
      vault,
      revision,
      state,
      { version: 2, users, sessions: pruneExpiredSessions(state.sessions) },
      null,
      events,
    );
    if (lockedOut) {
      throw new AppError(
        "PIN removido após 5 tentativas incorretas. Entre com sua senha para continuar.",
        401,
      );
    }
    const remaining = USER_PIN_MAX_ATTEMPTS - nextFailures;
    throw new AppError(
      `PIN incorreto. Restam ${remaining} ${remaining === 1 ? "tentativa" : "tentativas"}.`,
      401,
    );
  }

  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const sessionId = newId();
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(vault, token);
  const users = [...state.users];
  const updatedUser: LocalUserRecord = {
    ...current,
    pin: { ...current.pin, failedAttempts: 0 },
    pinLocked: false,
    updatedAt: current.pin.failedAttempts > 0 ? new Date(now).toISOString() : current.updatedAt,
  };
  users[currentIndex] = updatedUser;
  const sessionRecord: LocalSessionRecord = {
    id: sessionId,
    userId: current.id,
    tokenHash,
    expiresAt: new Date(expiresAt).toISOString(),
    ipAddress: meta.ipAddress?.slice(0, 128) ?? null,
    userAgent: meta.userAgent?.slice(0, 512) ?? null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  persistAuthState(
    vault,
    revision,
    state,
    {
      version: 2,
      users,
      sessions: [...pruneExpiredSessions(state.sessions), sessionRecord],
    },
    null,
    [{ type: "SessionStarted.v1", actor: null, data: { userId: current.id, sessionId } }],
  );
  return { user: toPublicUser(updatedUser), sessionId, token, expiresAt };
}

export async function signInWithPin(
  vault: Vault,
  input: { userId: string; pin: string },
  meta: SessionMetadata = {},
): Promise<{ user: UserSession; sessionId: string; token: string; expiresAt: number }> {
  const prepared = preparePinSignIn(vault, input.userId);
  const valid = await verifyPreparedPin(prepared, input.pin);
  return completePinSignIn(vault, prepared, valid, meta);
}

export function readVaultSession(vault: Vault, headers: Headers): VaultSessionInfo | null {
  const token = parseSessionCookie(headers);
  if (!token) return null;
  const candidateHash = Buffer.from(hashSessionToken(vault, token), "utf8");
  const { state } = readLocalAuthStateView(vault);
  const now = Date.now();
  const matched = state.sessions.find((session) => {
    if (Date.parse(session.expiresAt) <= now) return false;
    const stored = Buffer.from(session.tokenHash, "utf8");
    return stored.length === candidateHash.length && timingSafeEqual(stored, candidateHash);
  });
  if (!matched) return null;
  const user = state.users.find((entry) => entry.id === matched.userId);
  if (!user) return null;
  return {
    user: toPublicUser(user),
    sessionId: matched.id,
    expiresAt: Date.parse(matched.expiresAt),
  };
}

export function hasVaultSession(vault: Vault, sessionId: string, userId: string): boolean {
  const { state } = readLocalAuthStateView(vault);
  const now = Date.now();
  return state.sessions.some(
    (session) =>
      session.id === sessionId && session.userId === userId && Date.parse(session.expiresAt) > now,
  );
}

export function signOutSession(
  vault: Vault,
  headers: Headers,
): { sessionId: string; userId: string } | null {
  const current = readVaultSession(vault, headers);
  if (!current) return null;
  const { revision, state } = readLocalAuthState(vault);
  const remaining = state.sessions.filter((session) => session.id !== current.sessionId);
  if (remaining.length === state.sessions.length) return null;
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users: state.users, sessions: pruneExpiredSessions(remaining) },
    null,
    [
      {
        type: "SessionRevoked.v1",
        actor: null,
        data: { userId: current.user.id, sessionId: current.sessionId },
      },
    ],
  );
  return { sessionId: current.sessionId, userId: current.user.id };
}

export async function changeOwnPassword(
  vault: Vault,
  actor: NativeActor,
  currentSessionId: string,
  input: {
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions?: boolean | undefined;
  },
): Promise<{ revokedSessionIds: string[] }> {
  const initial = readLocalAuthState(vault);
  const target = initial.state.users.find((user) => user.id === actor.id);
  if (!target) throw new AppError("Usuário não encontrado.", 404);
  const valid = await verifyPasswordOrPin(input.currentPassword, target.passwordHash, {
    minLength: 1,
    maxLength: 128,
  });
  if (!valid) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor, data: { status: 400 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Senha atual incorreta.", 400);
  }
  const newHash = await hashPasswordOrPin(input.newPassword, { minLength: 8, maxLength: 128 });
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === actor.id);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const users = [...state.users];
  users[index] = {
    ...state.users[index]!,
    passwordHash: newHash,
    updatedAt: new Date().toISOString(),
  };
  const revoked: LocalSessionRecord[] = [];
  const kept: LocalSessionRecord[] = [];
  for (const session of pruneExpiredSessions(state.sessions)) {
    if (
      input.revokeOtherSessions !== false &&
      session.userId === actor.id &&
      session.id !== currentSessionId
    ) {
      revoked.push(session);
    } else {
      kept.push(session);
    }
  }
  const events: NativeSystemEvent[] = [
    {
      type: "PasswordCredentialChanged.v1",
      actor,
      data: { userId: actor.id, accountId: actor.id },
    },
    ...revoked.map((session): NativeSystemEvent => ({
      type: "SessionRevoked.v1",
      actor,
      data: { userId: session.userId, sessionId: session.id },
    })),
  ];
  persistAuthState(vault, revision, state, { version: 2, users, sessions: kept }, actor, events);
  return { revokedSessionIds: revoked.map((session) => session.id) };
}

export async function setOwnPin(
  vault: Vault,
  actor: NativeActor,
  input: { currentPassword: string; pin: string },
): Promise<UserSession> {
  if (!Schema.is(pinCodeSchema)(input.pin)) {
    throw new AppError("O PIN deve conter entre 4 e 6 dígitos numéricos.", 400);
  }
  const initial = readLocalAuthState(vault);
  const target = initial.state.users.find((user) => user.id === actor.id);
  if (!target) throw new AppError("Usuário não encontrado.", 404);
  const valid = await verifyPasswordOrPin(input.currentPassword, target.passwordHash, {
    minLength: 1,
    maxLength: 128,
  });
  if (!valid) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Senha atual incorreta.", 401);
  }
  const pinHash = await hashPasswordOrPin(input.pin, { minLength: 4, maxLength: 6 });
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === actor.id);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const users = [...state.users];
  const updated: LocalUserRecord = {
    ...state.users[index]!,
    pin: { hash: pinHash, failedAttempts: 0 },
    pinLocked: false,
    updatedAt: new Date().toISOString(),
  };
  users[index] = updated;
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users, sessions: pruneExpiredSessions(state.sessions) },
    actor,
    [{ type: "UserPinChanged.v1", actor, data: { userId: actor.id } }],
  );
  return toPublicUser(updated);
}

export async function removeOwnPin(
  vault: Vault,
  actor: NativeActor,
  input: { currentPassword: string },
): Promise<UserSession> {
  const initial = readLocalAuthState(vault);
  const target = initial.state.users.find((user) => user.id === actor.id);
  if (!target) throw new AppError("Usuário não encontrado.", 404);
  const valid = await verifyPasswordOrPin(input.currentPassword, target.passwordHash, {
    minLength: 1,
    maxLength: 128,
  });
  if (!valid) {
    vault.appendSystem(
      prepareSystemAudit(
        { type: "AuthenticationFailed.v1", actor, data: { status: 401 } },
        newId(),
      ),
      nativeSystemAuditReducer,
    );
    throw new AppError("Senha atual incorreta.", 401);
  }
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === actor.id);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const users = [...state.users];
  const updated: LocalUserRecord = {
    ...state.users[index]!,
    pin: null,
    pinLocked: false,
    updatedAt: new Date().toISOString(),
  };
  users[index] = updated;
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users, sessions: pruneExpiredSessions(state.sessions) },
    actor,
    [{ type: "UserPinRemoved.v1", actor, data: { userId: actor.id } }],
  );
  return toPublicUser(updated);
}

export async function resetLocalUserPassword(
  vault: Vault,
  actor: NativeActor,
  userId: string,
  input: { newPassword: string; reason: string; clearPinLock?: boolean | undefined },
): Promise<{ revokedSessionIds: string[] }> {
  if (actor.id === userId) {
    throw new AppError("Use Alterar minha senha para atualizar a própria credencial.", 400);
  }
  const newHash = await hashPasswordOrPin(input.newPassword, { minLength: 8, maxLength: 128 });
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === userId);
  if (index < 0) throw new AppError("Usuário não encontrado.", 404);
  const existing = state.users[index]!;
  const users = [...state.users];
  users[index] = {
    ...existing,
    passwordHash: newHash,
    pinLocked: input.clearPinLock ? false : existing.pinLocked,
    updatedAt: new Date().toISOString(),
  };
  const revoked = state.sessions.filter((session) => session.userId === userId);
  const kept = pruneExpiredSessions(state.sessions.filter((session) => session.userId !== userId));
  const events: NativeSystemEvent[] = [
    {
      type: "PasswordCredentialChanged.v1",
      actor,
      data: { userId, accountId: userId },
    },
    ...revoked.map((session): NativeSystemEvent => ({
      type: "SessionRevoked.v1",
      actor,
      data: { userId: session.userId, sessionId: session.id },
    })),
    {
      type: "AdministrativePasswordReset.v1",
      actor,
      data: { userId, reason: input.reason, revokedSessions: revoked.length },
    },
  ];
  persistAuthState(vault, revision, state, { version: 2, users, sessions: kept }, actor, events);
  return { revokedSessionIds: revoked.map((session) => session.id) };
}

export function listLocalUserSessions(vault: Vault, userId: string) {
  const { state } = readLocalAuthState(vault);
  return pruneExpiredSessions(state.sessions)
    .filter((session) => session.userId === userId)
    .map((session) => ({
      id: session.id,
      userId: session.userId,
      expiresAt: session.expiresAt,
      ipAddress: session.ipAddress,
      userAgent: session.userAgent,
      createdAt: session.createdAt,
    }));
}

export function revokeLocalSessionById(
  vault: Vault,
  actor: NativeActor,
  sessionId: string,
): { sessionId: string; userId: string } {
  const { revision, state } = readLocalAuthState(vault);
  const target = state.sessions.find((session) => session.id === sessionId);
  if (!target) throw new AppError("Sessão não encontrada.", 404);
  const kept = pruneExpiredSessions(state.sessions.filter((session) => session.id !== sessionId));
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users: state.users, sessions: kept },
    actor,
    [
      {
        type: "SessionRevoked.v1",
        actor,
        data: { userId: target.userId, sessionId: target.id },
      },
    ],
  );
  return { sessionId: target.id, userId: target.userId };
}

export function deleteLocalUser(
  vault: Vault,
  actor: NativeActor,
  userId: string,
): { userId: string; revokedSessionIds: string[] } {
  const { revision, state } = readLocalAuthState(vault);
  const target = state.users.find((user) => user.id === userId);
  if (!target) throw new AppError("Usuário não encontrado.", 404);
  const users = state.users.filter((user) => user.id !== userId);
  const revoked = state.sessions.filter((session) => session.userId === userId);
  const sessions = pruneExpiredSessions(
    state.sessions.filter((session) => session.userId !== userId),
  );
  const events: NativeSystemEvent[] = [
    { type: "UserRemoved.v1", actor, data: { userId } },
    { type: "CredentialRemoved.v1", actor, data: { userId, accountId: userId } },
    ...revoked.map((session): NativeSystemEvent => ({
      type: "SessionRevoked.v1",
      actor,
      data: { userId: session.userId, sessionId: session.id },
    })),
  ];
  persistAuthState(vault, revision, state, { version: 2, users, sessions }, actor, events);
  return { userId, revokedSessionIds: revoked.map((session) => session.id) };
}

export async function recoverLocalAdminPassword(
  vault: Vault,
  input: {
    email?: string | undefined;
    userId?: string | undefined;
    newPassword: string;
    reason: string;
  },
): Promise<{ userId: string; revokedSessions: number }> {
  const normalizedEmail = normalizeEmail(input.email);
  const initial = readLocalAuthState(vault);
  const target = input.userId
    ? initial.state.users.find((user) => user.id === input.userId && user.role === "admin")
    : normalizedEmail.length > 0
      ? initial.state.users.find((user) => user.email === normalizedEmail && user.role === "admin")
      : initial.state.users.find((user) => user.role === "admin");
  if (!target) throw new Error("input");

  const newHash = await hashPasswordOrPin(input.newPassword, { minLength: 8, maxLength: 128 });
  const { revision, state } = readLocalAuthState(vault);
  const index = state.users.findIndex((user) => user.id === target.id && user.role === "admin");
  if (index < 0) throw new Error("input");

  const users = [...state.users];
  users[index] = {
    ...state.users[index]!,
    passwordHash: newHash,
    pinLocked: false,
    updatedAt: new Date().toISOString(),
  };
  const revoked = state.sessions.filter((session) => session.userId === target.id);
  const kept = pruneExpiredSessions(
    state.sessions.filter((session) => session.userId !== target.id),
  );
  const events: NativeSystemEvent[] = [
    {
      type: "PasswordCredentialChanged.v1",
      actor: null,
      data: { userId: target.id, accountId: target.id },
    },
    ...revoked.map((session): NativeSystemEvent => ({
      type: "SessionRevoked.v1",
      actor: null,
      data: { userId: session.userId, sessionId: session.id },
    })),
    {
      type: "MaintenanceAdministratorRecovered.v1",
      actor: null,
      data: { userId: target.id, reason: input.reason, revokedSessions: revoked.length },
    },
  ];
  persistAuthState(vault, revision, state, { version: 2, users, sessions: kept }, null, events);
  return { userId: target.id, revokedSessions: revoked.length };
}

export function clearAllLocalSessionsForImport(
  vault: Vault,
  additionalAudit: readonly NativeSystemEvent[] = [],
): void {
  const { revision, state } = readLocalAuthState(vault);
  if (!state.users.some((user) => user.role === "admin")) throw new VaultError("input");
  const events: NativeSystemEvent[] = [
    ...additionalAudit,
    ...state.sessions.map((session): NativeSystemEvent => ({
      type: "SessionRevoked.v1",
      actor: null,
      data: { userId: session.userId, sessionId: session.id },
    })),
  ];
  persistAuthState(
    vault,
    revision,
    state,
    { version: 2, users: state.users, sessions: [] },
    null,
    events,
  );
}
