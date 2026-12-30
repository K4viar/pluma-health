import { createHash } from "node:crypto";
import { canonicalBytes } from "@pluma/vault-crypto";
import { parseClinicalEntity, prepareClinicalRecord } from "@pluma/clinical-facts/record";
import type {
  ClinicalRecord,
  ClinicalRecordKind,
  ClinicalEntity,
} from "@pluma/clinical-facts/record";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { PlumaServerEvent } from "@pluma/contracts/server-event";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  getClinicalRecord,
  listClinicalRecords,
  listClinicalRecordsIncludingDeleted,
} from "@pluma/projections/record";
import { readNativePatient } from "@pluma/projections/patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import { newId } from "@pluma/shared/ids";
import type { Vault } from "@pluma/vault-store";
import { currentVaultActor } from "../services/native-authority";

type Change = Extract<PlumaServerEvent, { type: "record.changed" }>;
const deliveryEventTypes = new Set([
  "PrescriptionDeliveryUpdated.v1",
  "ExamRequestDeliveryUpdated.v1",
  "MedicalCertificateDeliveryUpdated.v1",
  "EncounterDocumentDeliveryUpdated.v1",
]);
export class ClinicalContext {
  readonly changes: Change[] = [];
  // The audit view lists committed facts by factId. One notification after the
  // transaction is enough even when completion discards several private drafts.
  lastDraftFactId: string | undefined;
  constructor(
    readonly vault: Vault,
    readonly actor: NativeActor,
  ) {
    this.actor = currentVaultActor(vault, actor);
    if (
      !roleHasPermission(this.actor.role, "records:read") &&
      !roleHasPermission(this.actor.role, "patients:read") &&
      !roleHasPermission(this.actor.role, "schedule:read")
    )
      throw new AppError("Permissão insuficiente.", 403);
  }
  writePermission(kind: ClinicalRecordKind = "consultation"): void {
    const adminKinds: readonly ClinicalRecordKind[] = [
      "settings",
      "backupPolicy",
      "clinicLocation",
      "clinicService",
      "holidayPreference",
      "apiKey",
      "mcpServer",
    ];
    const scheduleKinds: readonly ClinicalRecordKind[] = ["appointment", "waitlistEntry"];
    if (
      !roleHasPermission(
        this.actor.role,
        adminKinds.includes(kind)
          ? "settings:manage"
          : scheduleKinds.includes(kind)
            ? "schedule:write"
            : "clinical:write",
      )
    )
      throw new AppError("Permissão insuficiente.", 403);
  }
  now(previous?: string): string {
    return new Date(Math.max(Date.now(), previous ? Date.parse(previous) + 1 : 0)).toISOString();
  }
  patient(id: string) {
    const patient = readNativePatient(this.vault, id);
    if (!patient) throw new AppError("Paciente não encontrado.", 404);
    return patient;
  }
  find<K extends ClinicalRecordKind>(kind: K, id: string): ClinicalRecord<K> | null {
    return getClinicalRecord(this.vault, kind, id);
  }
  clinicalSourceFact(record: ClinicalRecord): { head: string; factId: string } {
    if (record.revision.version <= 1) {
      return { head: record.revision.head, factId: record.revision.factId };
    }
    const facts = this.vault.readStream(record.streamId);
    for (let i = facts.length - 1; i >= 0; i--) {
      const fact = facts[i]!;
      if (!deliveryEventTypes.has(fact.content.type)) {
        return { head: fact.contentHash, factId: fact.header.factId };
      }
    }
    return { head: record.revision.head, factId: record.revision.factId };
  }
  clinicalSourceHead(record: ClinicalRecord): string {
    return this.clinicalSourceFact(record).head;
  }
  require<K extends ClinicalRecordKind>(kind: K, id: string): ClinicalRecord<K> {
    const record = this.find(kind, id);
    if (!record || record.deleted) throw new AppError("Registro clínico não encontrado.", 404);
    return record;
  }
  list<K extends ClinicalRecordKind>(kind: K, patientId?: string): ClinicalRecord<K>[] {
    if (patientId) this.patient(patientId);
    return listClinicalRecords(this.vault, kind, patientId);
  }
  listIncludingDeleted<K extends ClinicalRecordKind>(
    kind: K,
    patientId?: string,
  ): ClinicalRecord<K>[] {
    if (patientId) this.patient(patientId);
    return listClinicalRecordsIncludingDeleted(this.vault, kind, patientId);
  }
  listDeleted<K extends ClinicalRecordKind>(kind: K): ClinicalRecord<K>[] {
    return listClinicalRecordsIncludingDeleted(this.vault, kind).filter((record) => record.deleted);
  }
  link(patientId: string, consultationId: string | null | undefined): void {
    this.patient(patientId);
    if (
      consultationId &&
      this.require("consultation", consultationId).entity.patientId !== patientId
    )
      throw new AppError("O atendimento não pertence ao paciente informado.", 409);
  }
  intent(input: unknown): string {
    const bytes = canonicalBytes(input, 20 * 1024 * 1024);
    try {
      return createHash("sha256").update(bytes).digest("base64url");
    } finally {
      bytes.fill(0);
    }
  }
  replay<K extends ClinicalRecordKind>(
    kind: K,
    requestId: string | undefined,
    intent: unknown,
  ): { entity: ClinicalEntity<K>; version: number; sourceHead: string } | null {
    this.writePermission(kind);
    if (!requestId) return null;
    const saved = this.vault.readRequest(requestId);
    if (!saved) return null;
    const value = saved.fact.content.payload;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value.kind !== kind ||
      value.intent !== this.intent(intent) ||
      !value.actor ||
      typeof value.actor !== "object" ||
      Array.isArray(value.actor) ||
      value.actor.id !== this.actor.id ||
      typeof value.entityId !== "string"
    )
      throw new AppError("Chave de idempotência já utilizada para outra operação.", 409);
    this.require(kind, value.entityId);
    return {
      entity: parseClinicalEntity(kind, value.entity),
      version: saved.fact.header.streamSeq,
      sourceHead: saved.fact.contentHash,
    };
  }
  replayLab(requestId: string | undefined, intent: unknown) {
    const replay = this.replay("labResult", requestId, intent);
    return replay
      ? { ...replay.entity, revision: replay.version, sourceHead: replay.sourceHead }
      : null;
  }
  save<K extends ClinicalRecordKind>(
    kind: K,
    id: string,
    entity: ClinicalEntity<K>,
    intent: unknown,
    options: { reason: string; requestId?: string; type?: string; tombstone?: boolean },
  ): ClinicalEntity<K> {
    this.writePermission(kind);
    const replay = this.replay(kind, options.requestId, intent);
    if (replay) return replay.entity;
    const previous = this.find(kind, id);
    const command = prepareClinicalRecord(this.actor, {
      kind,
      entityId: id,
      entity,
      intent: this.intent(intent),
      requestId: options.requestId ?? newId(),
      previous,
      reason: options.reason,
      ...(options.type ? { type: options.type } : {}),
      ...(options.tombstone === undefined ? {} : { tombstone: options.tombstone }),
    });
    this.vault.append(command, nativeVaultReducer);
    const result = this.find(kind, id);
    if (!result) throw new AppError("Não foi possível salvar o registro.", 500);
    const change = clinicalRecordChange(result);
    if (change) this.changes.push(change);
    if (change?.draft) this.lastDraftFactId = result.revision.factId;
    return result.entity;
  }
  expected(actual: string | number | null, expected: string | number | null): void {
    if (actual !== expected)
      throw new AppError(
        "Este registro foi alterado em outra sessão. Recarregue antes de continuar.",
        409,
      );
  }
}

export function clinicalRecordChange(record: ClinicalRecord): Change | null {
  if (record.kind === "transcriptFinal" && "encounterId" in record.entity)
    return {
      type: "record.changed",
      entityType: "transcriptFinal",
      entityId: record.entity.encounterId,
      patientId: record.entity.patientId,
    };
  if (
    record.kind === "settings" ||
    record.kind === "aiSettings" ||
    record.kind === "backupPolicy" ||
    record.kind === "transcriptFinal" ||
    record.kind === "acceptedScore" ||
    record.kind === "scribeDecision" ||
    record.kind === "scribeGeneration"
  )
    return null;
  if (record.kind === "encounterDraft" || record.kind === "clinicalFormDraft") {
    const { entity } = record;
    if (!("authorUserId" in entity) || !("consultationId" in entity) || !entity.consultationId)
      throw new Error("Rascunho sem autor ou atendimento.");
    const identity = {
      authorUserId: entity.authorUserId,
      revision: record.deleted ? null : record.revision.factId,
    };
    const draft =
      record.kind === "encounterDraft"
        ? { kind: "encounterDraft" as const, ...identity }
        : "formType" in entity
          ? { kind: "clinicalFormDraft" as const, formType: entity.formType, ...identity }
          : null;
    if (!draft) throw new Error("Rascunho sem tipo de formulário.");
    return {
      type: "record.changed",
      entityType: "consultation",
      entityId: entity.consultationId,
      patientId: entity.patientId,
      draft,
    };
  }
  const entityType = record.kind === "patientSafety" ? "patientSafetyEntry" : record.kind;
  const patientId =
    record.kind !== "assistantThread" && "patientId" in record.entity
      ? record.entity.patientId
      : null;
  return {
    type: "record.changed",
    entityType,
    entityId: record.entityId,
    patientId,
  };
}
