import { Schema } from "effect";
import {
  NativeActorSchema,
  NativeCorrectPatientInputSchema,
  NativePatientDemographicsSchema,
  NativePatientSchema,
  NativeRecordAccessInputSchema,
  NativeRecordAccessSchema,
  NativeRegisterPatientInputSchema,
  NativeRevisionSchema,
} from "@pluma/contracts/native-patient";
import type {
  NativeActor,
  NativePatient,
  NativePatientDemographics,
  NativeRecordAccess,
} from "@pluma/contracts/native-patient";
import { normalizeCpf } from "@pluma/contracts/patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { Permission } from "@pluma/contracts/permissions";
import { DateTimeString, UuidString } from "@pluma/contracts/schema";

const messages = {
  "invalid-fact": "Fato clínico inválido ou versão não suportada.",
  forbidden: "Permissão insuficiente para esta operação.",
  conflict: "O registro foi alterado em outra sessão.",
  "not-found": "Paciente não encontrado.",
  "patient-link": "Vínculo do paciente inválido.",
  "no-op": "Nenhuma alteração cadastral foi informada.",
} as const;
export class ClinicalFactError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
    this.name = "ClinicalFactError";
  }
}

const metadata = {
  schemaVersion: Schema.Literal(1),
  factId: UuidString,
  streamId: UuidString,
  streamVersion: NativeRevisionSchema.fields.version,
  patientId: UuidString,
  encounterId: Schema.Null,
  requestId: UuidString,
  actor: NativeActorSchema,
  recordedAt: DateTimeString,
  contentHash: NativeRevisionSchema.fields.head,
};
const RegistrationFactSchema = Schema.Struct({
  ...metadata,
  type: Schema.Literal("PatientRegistered.v1"),
  data: Schema.Struct({ demographics: NativePatientDemographicsSchema }),
});
const CorrectionFactSchema = Schema.Struct({
  ...metadata,
  type: Schema.Literal("PatientDemographicsCorrected.v1"),
  data: Schema.Struct({
    patientId: UuidString,
    demographics: NativePatientDemographicsSchema,
    supersedes: NativeRevisionSchema,
    reason: Schema.String.check(
      Schema.isMinLength(3),
      Schema.isMaxLength(500),
      Schema.makeFilter((value) => value.trim() === value),
    ),
  }),
});
export const PatientFactSchema = Schema.Union([RegistrationFactSchema, CorrectionFactSchema]);
export type PatientFact = (typeof PatientFactSchema)["Type"];
export const RecordAccessFactSchema = Schema.Struct({
  ...metadata,
  type: Schema.Literal("RecordAccessed.v1"),
  data: Schema.Struct({
    patientId: UuidString,
    purpose: NativeRecordAccessInputSchema.fields.purpose,
  }),
});
export type RecordAccessFact = (typeof RecordAccessFactSchema)["Type"];
const equivalentDemographics = Schema.toEquivalence(NativePatientDemographicsSchema);
const equivalentRevision = Schema.toEquivalence(NativeRevisionSchema);

export function decodePatientFact(value: unknown): PatientFact {
  return decode(PatientFactSchema, value);
}
export function decodeRecordAccessFact(value: unknown): RecordAccessFact {
  return decode(RecordAccessFactSchema, value);
}

export function preparePatientRegistration(actorInput: unknown, input: unknown) {
  const actor = authorizedActor(actorInput, "patients:write");
  const request = decode(NativeRegisterPatientInputSchema, input);
  return {
    type: "PatientRegistered.v1" as const,
    schemaVersion: 1,
    requestId: request.requestId,
    actorId: actor.id,
    scopeId: null,
    streamId: null,
    expectedHead: null,
    payload: { actor, demographics: canonicalDemographics(request.demographics) },
  };
}

export function preparePatientCorrection(actorInput: unknown, patientId: string, input: unknown) {
  const actor = authorizedActor(actorInput, "patients:write");
  decode(UuidString, patientId);
  const request = decode(NativeCorrectPatientInputSchema, input);
  return {
    type: "PatientDemographicsCorrected.v1" as const,
    schemaVersion: 1,
    requestId: request.requestId,
    actorId: actor.id,
    scopeId: patientId,
    streamId: patientId,
    expectedHead: request.expectedRevision.head,
    payload: {
      actor,
      patientId,
      demographics: canonicalDemographics(request.demographics),
      supersedes: request.expectedRevision,
      reason: request.reason,
    },
  };
}

export function prepareRecordAccess(actorInput: unknown, input: unknown) {
  const actor = authorizedActor(actorInput, "patients:read");
  const request = decode(NativeRecordAccessInputSchema, input);
  return {
    type: "RecordAccessed.v1" as const,
    schemaVersion: 1,
    requestId: request.requestId,
    actorId: actor.id,
    scopeId: request.patientId,
    streamId: null,
    expectedHead: null,
    payload: { actor, patientId: request.patientId, purpose: request.purpose },
  };
}

export function reducePatientFact(previous: NativePatient | null, input: unknown): NativePatient {
  const fact = decodePatientFact(input);
  requirePermission(fact.actor, "patients:write");
  if (fact.streamId !== fact.patientId || (previous && fact.patientId !== previous.id))
    throw new ClinicalFactError("patient-link");
  if (fact.type === "PatientRegistered.v1") {
    if (previous !== null || fact.streamVersion !== 1) throw new ClinicalFactError("conflict");
    return decode(NativePatientSchema, {
      ...fact.data.demographics,
      id: fact.patientId,
      createdAt: fact.recordedAt,
      updatedAt: fact.recordedAt,
      revision: revision(fact),
    });
  }
  if (previous === null) throw new ClinicalFactError("not-found");
  if (fact.data.patientId !== previous.id) throw new ClinicalFactError("patient-link");
  if (
    fact.streamVersion !== previous.revision.version + 1 ||
    fact.factId === previous.revision.factId ||
    !equivalentRevision(fact.data.supersedes, previous.revision)
  )
    throw new ClinicalFactError("conflict");
  if (equivalentDemographics(fact.data.demographics, previous))
    throw new ClinicalFactError("no-op");
  return decode(NativePatientSchema, {
    ...fact.data.demographics,
    id: previous.id,
    createdAt: previous.createdAt,
    updatedAt: fact.recordedAt,
    revision: revision(fact),
  });
}

export function reduceRecordAccess(
  previous: NativeRecordAccess | null,
  input: unknown,
): NativeRecordAccess {
  const fact = decodeRecordAccessFact(input);
  requirePermission(fact.actor, "patients:read");
  if (previous !== null || fact.streamVersion !== 1) throw new ClinicalFactError("conflict");
  if (fact.streamId === fact.patientId || fact.data.patientId !== fact.patientId)
    throw new ClinicalFactError("patient-link");
  return decode(NativeRecordAccessSchema, {
    id: fact.factId,
    type: fact.type,
    patientId: fact.patientId,
    actor: fact.actor,
    purpose: fact.data.purpose,
    accessedAt: fact.recordedAt,
    revision: revision(fact),
  });
}

function decode<A, I>(schema: Schema.Codec<A, I>, value: unknown): A {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })(value);
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
}
function canonicalDemographics(value: NativePatientDemographics): NativePatientDemographics {
  return decode(NativePatientDemographicsSchema, {
    ...value,
    documentId: normalizeCpf(value.documentId),
  });
}
function authorizedActor(value: unknown, permission: Permission): NativeActor {
  const actor = decode(NativeActorSchema, value);
  requirePermission(actor, permission);
  return actor;
}
function requirePermission(actor: NativeActor, permission: Permission): void {
  if (!roleHasPermission(actor.role, permission)) throw new ClinicalFactError("forbidden");
}
function revision(fact: { factId: string; contentHash: string; streamVersion: number }) {
  return { factId: fact.factId, head: fact.contentHash, version: fact.streamVersion };
}
