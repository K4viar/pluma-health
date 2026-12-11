import { Schema, Result } from "effect";
import {
  ClinicalFactError,
  decodePatientFact,
  decodeRecordAccessFact,
  reducePatientFact,
  reduceRecordAccess,
} from "@pluma/clinical-facts/patient";
import type { PatientFact, RecordAccessFact } from "@pluma/clinical-facts/patient";
import {
  NativePatientSchema,
  NativeRecordAccessSchema,
  NativePatientSearchInputSchema,
} from "@pluma/contracts/native-patient";
import type {
  NativePatient,
  NativeRecordAccess,
  NativePatientSearchInput,
  NativePatientSearchResult,
} from "@pluma/contracts/native-patient";
import { normalizeCpf } from "@pluma/contracts/patient";
import type { DecodedFact, Projection, ProjectionReducer, Vault } from "@pluma/vault-store";
import { VaultError } from "@pluma/vault-store";
import { listClinicalRecords } from "./record";

export const patientCpfNamespace = "patient-cpf/v1";
export const projectionKindNamespace = "projection-kind/v1";
export const patientAccessNamespace = "patient-access/v1";

export function patientFactFromRecord(record: DecodedFact): PatientFact {
  const fact = decodePatientFact(logicalInput(record));
  if (fact.actor.id !== record.content.actorId) throw new ClinicalFactError("invalid-fact");
  return fact;
}

export function recordAccessFromRecord(record: DecodedFact): RecordAccessFact {
  const fact = decodeRecordAccessFact(logicalInput(record));
  if (fact.actor.id !== record.content.actorId) throw new ClinicalFactError("invalid-fact");
  return fact;
}

export const nativePatientReducer: ProjectionReducer = {
  version: 1,
  reduce(previous, record) {
    if (record.header.scopeId === record.header.vaultId)
      throw new ClinicalFactError("invalid-fact");
    if (
      record.content.type === "PatientRegistered.v1" ||
      record.content.type === "PatientDemographicsCorrected.v1"
    ) {
      const fact = patientFactFromRecord(record);
      const patient = reducePatientFact(value(NativePatientSchema, previous), fact);
      return {
        value: patient,
        lookups: [
          { namespace: patientCpfNamespace, value: patient.documentId, unique: true },
          { namespace: projectionKindNamespace, value: "patient", unique: false },
        ],
      };
    }
    if (record.content.type === "RecordAccessed.v1") {
      const fact = recordAccessFromRecord(record);
      const access = reduceRecordAccess(value(NativeRecordAccessSchema, previous), fact);
      return {
        value: access,
        lookups: [
          { namespace: projectionKindNamespace, value: "record-access", unique: false },
          { namespace: patientAccessNamespace, value: access.patientId, unique: false },
        ],
      };
    }
    throw new ClinicalFactError("invalid-fact");
  },
};

export function readNativePatient(vault: Vault, patientId: string): NativePatient | null {
  const patient = value(NativePatientSchema, vault.readProjection(patientId));
  if (patient && patient.id !== patientId) throw new ClinicalFactError("patient-link");
  return patient;
}
export function readNativeRecordAccess(vault: Vault, streamId: string): NativeRecordAccess | null {
  return value(NativeRecordAccessSchema, vault.readProjection(streamId));
}
export function patientIdsByCpf(vault: Vault, cpf: string): string[] {
  return vault.findExact(patientCpfNamespace, normalizeCpf(cpf));
}

function logicalInput(record: DecodedFact) {
  const payload = record.content.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new ClinicalFactError("invalid-fact");
  const { actor, ...data } = payload;
  return {
    type: record.content.type,
    schemaVersion: record.header.schemaVersion,
    factId: record.header.factId,
    streamId: record.header.streamId,
    streamVersion: record.header.streamSeq,
    patientId: record.header.scopeId,
    encounterId: null,
    requestId: record.content.requestId,
    actor,
    recordedAt: record.content.recordedAt,
    contentHash: record.contentHash,
    data,
  };
}
function value<A, I>(schema: Schema.Codec<A, I>, projection: Projection | null): A | null {
  if (projection === null) return null;
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(projection.value);
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
}
export function searchNativePatients(
  vault: Vault,
  input: NativePatientSearchInput,
): NativePatientSearchResult {
  const decoded = Schema.decodeUnknownResult(NativePatientSearchInputSchema, {
    onExcessProperty: "error",
  })(input);
  if (Result.isFailure(decoded)) throw new VaultError("input");
  const { search, limit, offset } = decoded.success;
  const query = search.trim();
  const text = query
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR");
  const digits = /^[\d\s()+.-]+$/u.test(query) ? normalizeCpf(query) : "";
  const archivedIds = new Set(
    listClinicalRecords(vault, "patientExtended")
      .filter((record) => record.entity.archivedAt !== null)
      .map((record) => record.entity.patientId),
  );
  const patients = vault
    .readProjections(projectionKindNamespace, "patient")
    .map(({ streamId, projection }) => {
      const patient = value(NativePatientSchema, projection);
      if (!patient || patient.id !== streamId) throw new ClinicalFactError("patient-link");
      return patient;
    })
    .filter((patient) => !archivedIds.has(patient.id))
    .filter(
      (patient) =>
        !query ||
        patient.fullName
          .normalize("NFD")
          .replace(/\p{Diacritic}/gu, "")
          .toLocaleLowerCase("pt-BR")
          .includes(text) ||
        (digits.length > 0 &&
          (patient.documentId.includes(digits) || normalizeCpf(patient.phone).includes(digits))),
    );
  patients.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return { patients: patients.slice(offset, offset + limit), total: patients.length };
}
