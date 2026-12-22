import { Schema } from "effect";
import { ClinicalFactError } from "@pluma/clinical-facts/patient";
import {
  ClinicalRecordKindSchema,
  clinicalRecordJson,
  parseClinicalEntity,
  reduceClinicalRecord,
} from "@pluma/clinical-facts/record";
import type { ClinicalRecord, ClinicalRecordKind } from "@pluma/clinical-facts/record";
import { NativeActorSchema, NativeRevisionSchema } from "@pluma/contracts/native-patient";
import { DateTimeString, UuidString } from "@pluma/contracts/schema";
import type { ProjectionReducer, Vault } from "@pluma/vault-store";
const RecordSchema = Schema.Struct({
  kind: ClinicalRecordKindSchema,
  entityId: UuidString,
  streamId: UuidString,
  scopeId: UuidString,
  entity: Schema.Unknown,
  actor: NativeActorSchema,
  revision: NativeRevisionSchema,
  recordedAt: DateTimeString,
  reason: Schema.String,
  deleted: Schema.Boolean,
  lastType: Schema.String,
});
const decodeRecord = Schema.decodeUnknownSync(RecordSchema, { onExcessProperty: "error" });

export function decodeClinicalRecord(value: unknown): ClinicalRecord {
  try {
    const record = decodeRecord(value);
    return { ...record, entity: parseClinicalEntity(record.kind, record.entity) };
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
}
export const nativeClinicalRecordReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, fact) {
    const record = reduceClinicalRecord(
      previous ? decodeClinicalRecord(previous.value) : null,
      fact,
    );
    const lookups = [
      { namespace: "clinical-record-kind/v1", value: record.kind, unique: false },
      {
        namespace: "clinical-record-id/v1",
        value: record.kind + ":" + record.entityId,
        unique: true,
      },
    ];
    if ("patientId" in record.entity && record.entity.patientId)
      lookups.push({
        namespace: "clinical-record-patient/v1",
        value: record.kind + ":" + record.entity.patientId,
        unique: false,
      });
    return { value: clinicalRecordJson(record), lookups };
  },
};
export function getClinicalRecord<K extends ClinicalRecordKind>(
  vault: Vault,
  kind: K,
  id: string,
): ClinicalRecord<K> | null {
  const rows = vault.readProjections("clinical-record-id/v1", kind + ":" + id);
  if (rows.length > 1) throw new ClinicalFactError("invalid-fact");
  const row = rows[0];
  if (!row) return null;
  const record = decodeClinicalRecord(row.projection.value);
  if (!hasRecordKind(record, kind) || record.entityId !== id || record.streamId !== row.streamId)
    throw new ClinicalFactError("invalid-fact");
  return record;
}

function hasRecordKind<K extends ClinicalRecordKind>(
  record: ClinicalRecord,
  kind: K,
): record is ClinicalRecord<K> {
  return record.kind === kind;
}
export function listClinicalRecordsIncludingDeleted<K extends ClinicalRecordKind>(
  vault: Vault,
  kind: K,
  patientId?: string,
): ClinicalRecord<K>[] {
  const rows = patientId
    ? vault.readProjections("clinical-record-patient/v1", kind + ":" + patientId)
    : vault.readProjections("clinical-record-kind/v1", kind);
  return rows.map(({ streamId, projection }) => {
    const record = decodeClinicalRecord(projection.value);
    if (
      !hasRecordKind(record, kind) ||
      record.streamId !== streamId ||
      (patientId && (!("patientId" in record.entity) || record.entity.patientId !== patientId))
    )
      throw new ClinicalFactError("invalid-fact");
    return record;
  });
}
export function listClinicalRecords<K extends ClinicalRecordKind>(
  vault: Vault,
  kind: K,
  patientId?: string,
): ClinicalRecord<K>[] {
  return listClinicalRecordsIncludingDeleted(vault, kind, patientId).filter(
    (record) => !record.deleted,
  );
}
