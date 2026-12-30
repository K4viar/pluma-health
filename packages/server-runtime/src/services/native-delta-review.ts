import {
  assistantHistoryMessages,
  publicAssistantThread,
} from "@pluma/projections/assistant-history";
import { clinicalRecordDefinitions } from "@pluma/clinical-facts/record";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { NativePatientSchema, type NativeActor } from "@pluma/contracts/native-patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { DateTimeString } from "@pluma/contracts/schema";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { projectionKindNamespace } from "@pluma/projections/patient";
import { decodeClinicalRecord } from "@pluma/projections/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import type { DecodedFact, Projection, Vault } from "@pluma/vault-store";
import { Schema } from "effect";
import { publicSettings } from "./ai-settings";
import { stableId } from "./encounter-identity";

export function missingConflict() {
  return new AppError("Nenhuma revisão pendente encontrada para este registro.", 404);
}

export function pendingReview(vault: Vault, streamId: string) {
  const review = vault.readConflictProjections(streamId, nativeVaultReducer);
  if (!review) throw missingConflict();
  return review;
}

export function privateClinicalOwner(record: ClinicalRecord): string | null | undefined {
  const { kind, entity } = record;
  switch (kind) {
    case "aiSettings":
      return record.entityId === stableId("ai-settings", record.actor.id)
        ? record.actor.id
        : undefined;
    case "assistantThread":
      return "ownerUserId" in entity ? (entity.ownerUserId ?? undefined) : undefined;
    case "googleCalendarBinding":
    case "notificationPreferences":
      return "userId" in entity ? entity.userId : undefined;
    case "notificationAlert":
      return "targetUserId" in entity ? (entity.targetUserId ?? undefined) : undefined;
    case "encounterDraft":
    case "clinicalFormDraft":
      return "authorUserId" in entity ? entity.authorUserId : undefined;
    case "letterhead":
      return "sharedWithClinic" in entity && entity.sharedWithClinic
        ? null
        : "ownerUserId" in entity
          ? (entity.ownerUserId ?? undefined)
          : undefined;
    case "documentTemplate":
    case "savedPrompt":
    case "assistantMemory":
    case "knowledgeDocument":
      return "scope" in entity && entity.scope === "organization"
        ? null
        : "ownerUserId" in entity
          ? (entity.ownerUserId ?? undefined)
          : undefined;
    default:
      return null;
  }
}

export function reviewProjection(
  projection: Projection,
  actor: NativeActor,
  write: boolean,
  vault?: Vault,
) {
  const denied = new AppError("Permissão insuficiente.", 403);
  if (
    projection.lookups.some(
      ({ namespace, value }) => namespace === projectionKindNamespace && value === "patient",
    )
  ) {
    if (write && !roleHasPermission(actor.role, "patients:write")) throw denied;
    return {
      value: Schema.decodeUnknownSync(NativePatientSchema)(projection.value),
      deleted: false,
    };
  }
  if (!projection.lookups.some(({ namespace }) => namespace === "clinical-record-kind/v1"))
    throw missingConflict();
  const record = decodeClinicalRecord(projection.value);
  const { kind, entity } = record;
  const permission = clinicalRecordDefinitions[kind].permission;
  if (
    (write ||
      permission === "settings:manage" ||
      kind === "aiSettings" ||
      kind === "assistantThread") &&
    !roleHasPermission(actor.role, permission)
  )
    throw denied;
  const owner = privateClinicalOwner(record);
  if (owner !== null && owner !== actor.id) throw denied;
  if (
    write &&
    actor.role !== "admin" &&
    "ownerUserId" in entity &&
    entity.ownerUserId !== actor.id &&
    (("scope" in entity && entity.scope === "organization") || kind === "letterhead")
  )
    throw denied;
  let value: unknown = entity;
  if (kind === "assistantThread" && "messages" in entity) {
    if (!write && !vault) throw missingConflict();
    // Resolve-only callers check authorization, not content. Never expose internal blob references.
    value = publicAssistantThread(
      entity,
      vault ? assistantHistoryMessages(vault, record.scopeId, entity) : [],
    );
  } else if (kind === "aiSettings") {
    const settings = Schema.decodeUnknownSync(clinicalRecordDefinitions.aiSettings.schema)(entity);
    value = {
      ...publicSettings(settings),
      ...(settings.calculatorDiscovery && { calculatorDiscovery: settings.calculatorDiscovery }),
    };
  } else if (kind === "apiKey" && "tokenHash" in entity) {
    const { tokenHash: _tokenHash, ...redacted } = entity;
    value = redacted;
  } else if (kind === "mcpServer" && "authHeaderSecret" in entity) {
    const { authHeaderSecret, ...redacted } = entity;
    value = { ...redacted, hasSecret: Boolean(authHeaderSecret) };
  }
  return { value, deleted: record.deleted };
}

export function reviewRevision(
  branch: { fact: DecodedFact; projection: Projection },
  actor: NativeActor,
  vault: Vault,
) {
  const { fact, projection } = branch;
  const { value, deleted } = reviewProjection(projection, actor, false, vault);
  return {
    revision: {
      factId: fact.header.factId,
      head: fact.contentHash,
      version: fact.header.streamSeq,
    },
    actorId: fact.content.actorId,
    recordedAt: DateTimeString.make(fact.content.recordedAt),
    deleted,
    value: Schema.decodeUnknownSync(jsonValueSchema)(value),
  };
}
