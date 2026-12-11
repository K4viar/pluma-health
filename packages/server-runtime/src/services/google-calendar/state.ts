import { Schema } from "effect";
import type { GoogleCalendarBinding } from "@pluma/contracts/clinical/workspace-ops";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { Vault } from "@pluma/vault-store";
import { readLocalAuthState, readVaultSession } from "../../auth/local-auth";
import { ClinicalContext } from "../../native-clinical/context";
import { getClinicalRecord } from "@pluma/projections/record";

const secret = Schema.NonEmptyString.check(Schema.isMaxLength(8192));
const googleCalendarGrantSchema = Schema.Struct({
  id: Schema.String,
  accessToken: secret,
  refreshToken: secret,
  expiresAt: Schema.Finite,
  calendarTimeZone: Schema.NullOr(Schema.String),
  syncToken: Schema.NullOr(secret),
  mirrors: Schema.Record(
    Schema.String,
    Schema.Struct({
      id: Schema.String,
      startsAt: Schema.NullOr(Schema.String),
      endsAt: Schema.NullOr(Schema.String),
    }),
  ),
  attempts: Schema.Finite,
  retryAt: Schema.Finite,
  nextSyncAt: Schema.Finite,
});
export type GoogleCalendarGrant = typeof googleCalendarGrantSchema.Type;

export interface GoogleCalendarLease {
  readonly vault: Vault;
  readonly signal: AbortSignal;
  readonly actor: NativeActor;
  readonly sessionId?: string;
}

export function requireCalendarActor(
  vault: Vault,
  userId: string,
  sessionId?: string,
): NativeActor {
  const { state } = readLocalAuthState(vault);
  const user = state.users.find((item) => item.id === userId);
  if (
    !user ||
    (sessionId !== undefined &&
      !state.sessions.some(
        (item) =>
          item.userId === userId &&
          item.id === sessionId &&
          Date.parse(item.expiresAt) > Date.now(),
      ))
  )
    throw new AppError("Autenticação necessária.", 401);
  if (!roleHasPermission(user.role, "clinical:write"))
    throw new AppError("Permissão insuficiente.", 403);
  return { id: user.id, name: user.name, role: user.role };
}

export function calendarSession(vault: Vault, headers: Headers) {
  const session = readVaultSession(vault, headers);
  if (!session) throw new AppError("Autenticação necessária.", 401);
  return session;
}

export function requireLease(vault: Vault, lease: GoogleCalendarLease) {
  if (vault !== lease.vault || lease.signal.aborted)
    throw new AppError("O cofre ativo mudou.", 409);
  return requireCalendarActor(vault, lease.actor.id, lease.sessionId);
}

function ownerKey(vault: Vault, owner: string) {
  return vault.googleCalendarIdentifier(JSON.stringify(["grant", vault.deviceId, owner]));
}

export function linkedCalendarOwners(vault: Vault) {
  const { state } = readLocalAuthState(vault);
  return new Set(
    state.users
      .filter(
        ({ id, role }) =>
          roleHasPermission(role, "clinical:write") && state.googleCalendar?.[ownerKey(vault, id)],
      )
      .map(({ id }) => id),
  );
}

export function readGrant(vault: Vault, owner: string) {
  const key = ownerKey(vault, owner);
  const saved = readLocalAuthState(vault).state.googleCalendar?.[key];
  return saved ? vault.openGoogleCalendar(key, saved, googleCalendarGrantSchema) : null;
}

export function writeGrant(vault: Vault, owner: string, grant: GoogleCalendarGrant | null) {
  vault.transaction(() => {
    const key = ownerKey(vault, owner);
    const { state, revision } = readLocalAuthState(vault);
    const googleCalendar = { ...state.googleCalendar };
    if (grant) googleCalendar[key] = vault.sealGoogleCalendar(key, grant);
    else delete googleCalendar[key];
    vault.replaceSystemState(revision, { ...state, googleCalendar });
  });
}

function stableId(vault: Vault, parts: readonly string[]) {
  const hash = vault.googleCalendarIdentifier(JSON.stringify(parts));
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function importedBlockId(vault: Vault, owner: string, calendarId: string, eventId: string) {
  return deviceRecordId(vault, "scheduleBlock", ["import", owner, calendarId, eventId]);
}

function deviceRecordId(
  vault: Vault,
  kind: "googleCalendarBinding" | "scheduleBlock",
  parts: readonly string[],
) {
  const previousId = stableId(vault, parts);
  const previous = getClinicalRecord(vault, kind, previousId);
  if (previous && vault.factDeviceId(previous.revision.factId) === vault.deviceId)
    return previousId;
  return stableId(vault, [...parts, vault.deviceId]);
}

export function managedEventKey(vault: Vault, owner: string, calendarId: string, id: string) {
  return vault.googleCalendarIdentifier(JSON.stringify(["mirror", owner, calendarId, id]));
}

export function readBinding(vault: Vault, owner: string) {
  const id = deviceRecordId(vault, "googleCalendarBinding", ["binding", owner]);
  const record = getClinicalRecord(vault, "googleCalendarBinding", id);
  return record && !record.deleted && "status" in record.entity ? record.entity : null;
}

export function saveBinding(
  context: ClinicalContext,
  patch: Partial<GoogleCalendarBinding>,
  reason: string,
) {
  const previous = readBinding(context.vault, context.actor.id);
  const id =
    previous?.id ??
    deviceRecordId(context.vault, "googleCalendarBinding", ["binding", context.actor.id]);
  return context.save(
    "googleCalendarBinding",
    id,
    {
      status: "connected",
      calendarId: null,
      direction: "pull_busy_blocks",
      lastSyncedAt: null,
      lastError: null,
      ...previous,
      ...patch,
      id,
      userId: context.actor.id,
      syncBusyBlocksOnly: true,
      updatedAt: context.now(previous?.updatedAt),
    },
    {},
    { reason },
  );
}

export function removeImportedBlock(context: ClinicalContext, block: ScheduleBlock) {
  context.save(
    "scheduleBlock",
    block.id,
    { ...block, updatedAt: context.now(block.updatedAt) },
    {},
    {
      reason: "Bloqueio do Google Agenda removido",
      type: "ScheduleBlockDeleted.v1",
      tombstone: true,
    },
  );
}

export function importedBlocks(context: ClinicalContext) {
  return context
    .list("scheduleBlock")
    .filter(
      ({ entity, revision }) =>
        entity.external &&
        entity.clinicianUserId === context.actor.id &&
        context.vault.factDeviceId(revision.factId) === context.vault.deviceId,
    )
    .map(({ entity }) => entity);
}

export function assertGrant(grant: GoogleCalendarGrant | null, expected: string) {
  if (!grant || grant.id !== expected)
    throw new AppError("O vínculo com o Google Agenda mudou.", 409);
  return grant;
}

export function newGrant(
  accessToken: string,
  refreshToken: string,
  expiresAt: number,
): GoogleCalendarGrant {
  return {
    id: newId(),
    accessToken,
    refreshToken,
    expiresAt,
    calendarTimeZone: null,
    syncToken: null,
    mirrors: {},
    attempts: 0,
    retryAt: 0,
    nextSyncAt: 0,
  };
}
