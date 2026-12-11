import { Schema } from "effect";
import { decodeSystemEvent, prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import { NativeSystemAuditSchema } from "@pluma/contracts/native-audit";
import type { NativeSystemAudit } from "@pluma/contracts/native-audit";
import type { ProjectionReducer, Vault } from "@pluma/vault-store";
import { nativePatientReducer, projectionKindNamespace, searchNativePatients } from "./patient";
import { NativeActorSchema, NativePatientSchema } from "@pluma/contracts/native-patient";
import { DeltaResolutionFactSchema } from "@pluma/contracts/vault-delta";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { NativePatientSearchInput } from "@pluma/contracts/native-patient";
import { newId } from "@pluma/shared/ids";
import {
  clinicalRecordDefinitions,
  clinicalRecordJson,
  isClinicalRecordType,
  parseClinicalEntity,
} from "@pluma/clinical-facts/record";
import { StreamResolutionType } from "@pluma/vault-store";
import { decodeClinicalRecord, nativeClinicalRecordReducer } from "./record";
import { isNativeJobType } from "@pluma/clinical-facts/jobs";
import { nativeJobReducer } from "./jobs";
import { isNativePairingType } from "@pluma/clinical-facts/pairing";
import { nativePairingReducer } from "./pairing";

export const nativeSystemAuditReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, record) {
    if (
      previous !== null ||
      record.header.scopeId !== record.header.vaultId ||
      record.header.streamId === record.header.vaultId ||
      record.header.streamSeq !== 1 ||
      record.header.schemaVersion !== 1
    )
      throw new ClinicalFactError("invalid-fact");
    const payload = record.content.payload;
    if (
      !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      Object.keys(payload).some((key) => key !== "actor" && key !== "data")
    )
      throw new ClinicalFactError("invalid-fact");
    const event = decodeSystemEvent({
      type: record.content.type,
      actor: payload.actor,
      data: payload.data,
    });
    if ((event.actor?.id ?? "system:vault") !== record.content.actorId)
      throw new ClinicalFactError("invalid-fact");
    const value = Schema.decodeUnknownSync(NativeSystemAuditSchema, { onExcessProperty: "error" })({
      id: record.header.streamId,
      event,
      recordedAt: record.content.recordedAt,
      revision: {
        factId: record.header.factId,
        head: record.contentHash,
        version: record.header.streamSeq,
      },
    });
    return {
      value,
      lookups: [{ namespace: projectionKindNamespace, value: "system-audit", unique: false }],
    };
  },
};
export const nativeVaultReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, record) {
    if (record.content.type === StreamResolutionType) {
      const { actor, reason } = Schema.decodeUnknownSync(DeltaResolutionFactSchema, {
        onExcessProperty: "error",
      })(record.content.payload);
      if (
        !previous ||
        !record.header.mergeParents ||
        record.header.schemaVersion !== 1 ||
        actor.id !== record.content.actorId
      )
        throw new ClinicalFactError("invalid-fact");
      const revision = {
        factId: record.header.factId,
        head: record.contentHash,
        version: record.header.streamSeq,
      };
      const recordedAt = record.content.recordedAt;
      if (
        previous.lookups.some(
          ({ namespace, value }) => namespace === projectionKindNamespace && value === "patient",
        )
      ) {
        if (!roleHasPermission(actor.role, "patients:write"))
          throw new ClinicalFactError("invalid-fact");
        const patient = Schema.decodeUnknownSync(NativePatientSchema)(previous.value);
        return { ...previous, value: { ...patient, revision, updatedAt: recordedAt } };
      }
      const prior = decodeClinicalRecord(previous.value);
      if (!roleHasPermission(actor.role, clinicalRecordDefinitions[prior.kind].permission))
        throw new ClinicalFactError("invalid-fact");
      const entity = parseClinicalEntity(prior.kind, {
        ...prior.entity,
        ...("updatedAt" in prior.entity && { updatedAt: recordedAt }),
        ...((prior.kind === "encounterDraft" || prior.kind === "clinicalFormDraft") && {
          revision: record.header.streamSeq,
        }),
      });
      return {
        ...previous,
        value: clinicalRecordJson({
          ...prior,
          entity,
          actor,
          recordedAt,
          reason,
          revision,
          lastType: StreamResolutionType,
        }),
      };
    }
    if (isNativePairingType(record.content.type))
      return nativePairingReducer.reduce(previous, record);
    if (isNativeJobType(record.content.type)) return nativeJobReducer.reduce(previous, record);
    if (isClinicalRecordType(record.content.type))
      return nativeClinicalRecordReducer.reduce(previous, record);
    return record.header.scopeId === record.header.vaultId
      ? nativeSystemAuditReducer.reduce(previous, record)
      : nativePatientReducer.reduce(previous, record);
  },
};
export function readNativeSystemAudit(vault: Vault): NativeSystemAudit[] {
  return vault
    .readProjections(projectionKindNamespace, "system-audit")
    .map(({ streamId, projection }) => {
      try {
        const entry = Schema.decodeUnknownSync(NativeSystemAuditSchema, {
          onExcessProperty: "error",
        })(projection.value);
        if (entry.id !== streamId) throw new ClinicalFactError("invalid-fact");
        return entry;
      } catch {
        throw new ClinicalFactError("invalid-fact");
      }
    })
    .toSorted((a, b) => b.recordedAt.localeCompare(a.recordedAt) || a.id.localeCompare(b.id));
}
export function searchNativePatientsWithAudit(
  vault: Vault,
  actorInput: unknown,
  input: NativePatientSearchInput,
) {
  const actor = Schema.decodeUnknownSync(NativeActorSchema, { onExcessProperty: "error" })(
    actorInput,
  );
  const result = searchNativePatients(vault, input);
  const command = prepareSystemAudit(
    {
      type: "PatientSearchPerformed.v1",
      actor,
      data: { resultCount: result.total, limit: input.limit ?? 50, offset: input.offset ?? 0 },
    },
    newId(),
  );
  vault.appendSystem(command, nativeSystemAuditReducer);
  return result;
}
