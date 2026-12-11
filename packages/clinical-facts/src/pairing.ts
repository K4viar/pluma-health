import { Schema } from "effect";
import {
  NativePairingEventSchema,
  NativePairingEventTypeSchema,
  NativePairingStateSchema,
} from "@pluma/contracts/native-pairing";
import type {
  NativePairingEventType,
  NativePairingState,
} from "@pluma/contracts/native-pairing";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { PairingToken } from "@pluma/contracts/pairing-token";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { ClinicalFactError } from "./patient";
export function isNativePairingType(type: string): boolean {
  return Schema.is(NativePairingEventTypeSchema)(type);
}
export function prepareNativePairing(
  actor: NativeActor | null,
  type: NativePairingEventType,
  token: PairingToken,
  tokenHash: string | undefined,
  expired: boolean,
  previous: NativePairingState | null,
  requestId: string,
) {
  const event = Schema.decodeUnknownSync(NativePairingEventSchema, { onExcessProperty: "error" })({
    type,
    actor,
    data: { token, expired, ...(tokenHash !== undefined && { tokenHash }) },
  });
  return {
    type,
    schemaVersion: 1,
    scopeId: previous?.scopeId ?? null,
    streamId: previous?.streamId ?? null,
    expectedHead: previous?.revision.head ?? null,
    actorId: actor?.id ?? "system:vault",
    requestId,
    payload: Schema.decodeUnknownSync(jsonValueSchema)({ actor: event.actor, data: event.data }),
  };
}
export function reduceNativePairing(
  previous: NativePairingState | null,
  record: {
    header: {
      vaultId: string;
      scopeId: string;
      streamId: string;
      streamSeq: number;
      schemaVersion: number;
      factId: string;
    };
    content: { type: string; actorId: string; payload: unknown; recordedAt: string };
    contentHash: string;
  },
): NativePairingState {
  try {
    const payload = record.content.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      throw new ClinicalFactError("invalid-fact");
    const event = Schema.decodeUnknownSync(NativePairingEventSchema, { onExcessProperty: "error" })(
      { type: record.content.type, ...payload },
    );
    const { token, tokenHash, expired } = event.data;
    if (
      record.header.schemaVersion !== 1 ||
      record.header.scopeId !== record.header.vaultId ||
      record.content.actorId !== (event.actor?.id ?? "system:vault")
    )
      throw new ClinicalFactError("invalid-fact");
    if (
      (event.type === "PairingTokenCreated.v1" || event.type === "PairingTokenRevoked.v1") &&
      (!event.actor || !roleHasPermission(event.actor.role, "settings:manage"))
    )
      throw new ClinicalFactError("forbidden");
    if (!previous) {
      if (
        event.type !== "PairingTokenCreated.v1" ||
        record.header.streamSeq !== 1 ||
        token.consumedAt ||
        token.revokedAt ||
        expired ||
        token.createdByUserId !== event.actor?.id
      )
        throw new ClinicalFactError("invalid-fact");
    } else {
      const before = previous.token;
      if (
        event.type === "PairingTokenCreated.v1" ||
        token.id !== before.id ||
        tokenHash !== previous.tokenHash ||
        token.createdAt !== before.createdAt ||
        token.expiresAt !== before.expiresAt ||
        token.label !== before.label ||
        token.tokenLastFour !== before.tokenLastFour ||
        token.createdByUserId !== before.createdByUserId ||
        record.header.streamId !== previous.streamId ||
        record.header.streamSeq !== previous.revision.version + 1
      )
        throw new ClinicalFactError("conflict");
      if (
        event.type === "PairingTokenConsumed.v1" &&
        (before.consumedAt ||
          before.revokedAt ||
          previous.expired ||
          Date.parse(token.expiresAt) <= Date.parse(record.content.recordedAt) ||
          !token.consumedAt ||
          token.revokedAt)
      )
        throw new ClinicalFactError("conflict");
      if (
        (event.type === "PairingTokenRevoked.v1" || event.type === "PairingTokenInvalidated.v1") &&
        (before.consumedAt || !token.revokedAt || token.consumedAt)
      )
        throw new ClinicalFactError("conflict");
      if (
        event.type === "PairingTokenExpired.v1" &&
        (!expired ||
          Date.parse(token.expiresAt) > Date.parse(record.content.recordedAt) ||
          before.consumedAt ||
          before.revokedAt)
      )
        throw new ClinicalFactError("invalid-fact");
    }
    return Schema.decodeUnknownSync(NativePairingStateSchema)({
      token,
      ...(tokenHash !== undefined && { tokenHash }),
      expired,
      streamId: record.header.streamId,
      scopeId: record.header.scopeId,
      revision: {
        factId: record.header.factId,
        head: record.contentHash,
        version: record.header.streamSeq,
      },
    });
  } catch (error) {
    if (error instanceof ClinicalFactError) throw error;
    throw new ClinicalFactError("invalid-fact");
  }
}
