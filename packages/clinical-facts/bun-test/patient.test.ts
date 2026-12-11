import { expect, test } from "bun:test";
import { Schema } from "effect";
import { NativePatientSchema, NativeRevisionSchema } from "@pluma/contracts/native-patient";
import {
  preparePatientRegistration,
  preparePatientCorrection,
  prepareRecordAccess,
  reducePatientFact,
  reduceRecordAccess,
  decodePatientFact,
  ClinicalFactError,
} from "../src/patient";
import { DateTimeString, LocalDateString } from "@pluma/contracts/schema";

const patientId = "f2d4347f-23a8-4c21-ae37-8a37b2679abc";
const requestId = "17439548-a66a-4db0-9c02-950dafc6f2e1";
const firstId = "764fd6df-76a8-4eac-8171-a5fca0223cbc";
const secondId = "00dfda55-152c-4c89-91ad-9f9bdf1fe1be";
const actor = {
  id: "local_auth_opaque_user_8U6bT",
  name: "Médica Sintética",
  role: "clinician",
} as const;
const demographics = {
  fullName: "Paciente Sintético",
  dateOfBirth: LocalDateString.make("1990-02-01"),
  sexGender: "female",
  documentId: "93541134780",
  phone: "+55 11 555-0100",
  email: "synthetic@example.invalid",
  address: "Endereço sintético",
  notes: "Anotação sintética",
} as const;
const firstTime = DateTimeString.make("2026-01-02T10:00:00.000Z");
const secondTime = DateTimeString.make("2026-01-02T10:01:00.000Z");
const hashA = "A".repeat(43);
const hashB = "B".repeat(42) + "A";
function registered(overrides: Record<string, unknown> = {}) {
  return {
    type: "PatientRegistered.v1",
    schemaVersion: 1,
    factId: firstId,
    streamId: patientId,
    streamVersion: 1,
    patientId,
    encounterId: null,
    requestId,
    actor,
    recordedAt: firstTime,
    contentHash: hashA,
    data: { demographics },
    ...overrides,
  };
}
function corrected(overrides: Record<string, unknown> = {}) {
  return {
    ...registered(),
    type: "PatientDemographicsCorrected.v1",
    factId: secondId,
    streamVersion: 2,
    requestId: "506343bc-3cf4-4222-b57e-a9919e12aa11",
    recordedAt: secondTime,
    contentHash: hashB,
    data: {
      patientId,
      demographics: { ...demographics, phone: "+55 11 555-9999" },
      supersedes: { factId: firstId, head: hashA, version: 1 },
      reason: "Telefone confirmado pelo paciente",
    },
    ...overrides,
  };
}
function audit(overrides: Record<string, unknown> = {}) {
  return {
    ...registered(),
    type: "RecordAccessed.v1",
    streamId: "f5db19aa-5650-4b75-9acb-d3533e16fea1",
    actor: { ...actor, role: "viewer" },
    data: { patientId, purpose: "chart" },
    ...overrides,
  };
}

function expectCode(work: () => unknown, code: string) {
  try {
    work();
    throw new Error("Expected refusal");
  } catch (error) {
    expect(error).toBeInstanceOf(ClinicalFactError);
    expect(error).toMatchObject({ code });
  }
}

test("native patient contracts canonicalize CPF, apply defaults at boundary, reject invalid input and bind revision tokens", () => {
  const prepared = preparePatientRegistration(actor, {
    requestId,
    demographics: { ...demographics, documentId: "935.411.347-80" },
  });
  expect(prepared.type).toBe("PatientRegistered.v1");
  expect(prepared.requestId).toBe(requestId);
  expect(prepared.actorId).toBe(actor.id);
  expect(prepared.scopeId).toBe(null);
  expect(prepared.streamId).toBe(null);
  expect(prepared.expectedHead).toBe(null);
  expect(prepared.payload.demographics).toEqual(demographics);
  expect(prepared.payload.actor).toEqual(actor);

  const defaulted = preparePatientRegistration(actor, {
    requestId,
    demographics: {
      fullName: demographics.fullName,
      dateOfBirth: demographics.dateOfBirth,
      sexGender: demographics.sexGender,
      documentId: demographics.documentId,
    },
  });
  expect(defaulted.payload.demographics.phone).toBe("");
  expectCode(
    () =>
      reducePatientFact(
        null,
        registered({
          data: {
            demographics: {
              fullName: demographics.fullName,
              dateOfBirth: demographics.dateOfBirth,
              sexGender: demographics.sexGender,
              documentId: demographics.documentId,
            },
          },
        }),
      ),
    "invalid-fact",
  );

  for (const value of [
    { ...demographics, documentId: "11111111111" },
    { ...demographics, secret: "UNEXPECTED_PATIENT_SENTINEL" },
    { ...demographics, fullName: "  " },
  ]) {
    expectCode(
      () => preparePatientRegistration(actor, { requestId, demographics: value }),
      "invalid-fact",
    );
  }
  expectCode(
    () =>
      preparePatientRegistration(actor, {
        requestId,
        demographics,
        actor: { ...actor, role: "admin" },
      }),
    "invalid-fact",
  );
  expectCode(
    () =>
      reducePatientFact(
        null,
        registered({ data: { demographics: { ...demographics, documentId: "935.411.347-80" } } }),
      ),
    "invalid-fact",
  );

  expect(
    Schema.decodeUnknownSync(NativeRevisionSchema)({ factId: firstId, head: hashA, version: 1 }),
  ).toEqual({ factId: firstId, head: hashA, version: 1 });
  expect(() =>
    Schema.decodeUnknownSync(NativeRevisionSchema)({ expectedUpdatedAt: firstTime }),
  ).toThrow();
});

test("patient fact reducers enforce deterministic replay, roles, reasons, linkage, conflicts and no-op refusal", () => {
  const original = reducePatientFact(null, registered());
  expect(original).toEqual({
    ...demographics,
    id: patientId,
    createdAt: firstTime,
    updatedAt: firstTime,
    revision: { factId: firstId, head: hashA, version: 1 },
  });
  expect(Schema.decodeUnknownSync(NativePatientSchema)(original)).toEqual(original);
  expectCode(() => reducePatientFact(original, registered()), "conflict");

  const before = structuredClone(original);
  const fact = corrected();
  const next = reducePatientFact(original, fact);
  expect(original).toEqual(before);
  expect(next.id).toBe(original.id);
  expect(next.createdAt).toBe(firstTime);
  expect(next.updatedAt).toBe(secondTime);
  expect(next.phone).toBe("+55 11 555-9999");
  expect(next.revision).toEqual({ factId: secondId, head: hashB, version: 2 });
  expect(decodePatientFact(fact).data).toMatchObject({
    reason: "Telefone confirmado pelo paciente",
    supersedes: original.revision,
  });
  expect(reducePatientFact(reducePatientFact(null, registered()), fact)).toEqual(next);

  const viewer = { ...actor, role: "viewer" };
  expectCode(() => preparePatientRegistration(viewer, { requestId, demographics }), "forbidden");
  expectCode(
    () =>
      preparePatientCorrection(viewer, patientId, {
        requestId,
        demographics,
        expectedRevision: { factId: firstId, head: hashA, version: 1 },
        reason: "Correção",
      }),
    "forbidden",
  );
  expectCode(() => reducePatientFact(null, registered({ actor: viewer })), "forbidden");
  expectCode(
    () =>
      preparePatientRegistration({ ...actor, role: "unrecognized" }, { requestId, demographics }),
    "invalid-fact",
  );

  const request = {
    requestId,
    demographics,
    expectedRevision: { factId: firstId, head: hashA, version: 1 },
    reason: "  Confirmado pelo paciente  ",
  };
  const prepared = preparePatientCorrection(actor, patientId, request);
  expect(prepared.expectedHead).toBe(hashA);
  expect(prepared.payload.reason).toBe("Confirmado pelo paciente");
  expect(prepared.payload.supersedes).toEqual(request.expectedRevision);
  for (const reason of ["", "  ", "ab"])
    expectCode(
      () => preparePatientCorrection(actor, patientId, { ...request, reason }),
      "invalid-fact",
    );

  for (const changed of [
    { patientId: secondId },
    { streamId: secondId },
    { encounterId: secondId },
  ])
    expect(() => reducePatientFact(original, corrected(changed))).toThrow();
  expectCode(
    () =>
      reducePatientFact(
        original,
        corrected({ data: { ...corrected().data, patientId: secondId } }),
      ),
    "patient-link",
  );

  for (const supersedes of [
    { factId: secondId, head: hashA, version: 1 },
    { factId: firstId, head: hashB, version: 1 },
    { factId: firstId, head: hashA, version: 2 },
  ])
    expectCode(
      () => reducePatientFact(original, corrected({ data: { ...corrected().data, supersedes } })),
      "conflict",
    );
  expectCode(() => reducePatientFact(original, corrected({ streamVersion: 3 })), "conflict");
  expectCode(() => reducePatientFact(original, corrected({ factId: firstId })), "conflict");
  expectCode(() => reducePatientFact(null, corrected()), "not-found");
  expectCode(
    () => reducePatientFact(original, corrected({ data: { ...corrected().data, demographics } })),
    "no-op",
  );

  for (const changed of [
    { type: "RecordChanged.v1" },
    { schemaVersion: 2 },
    { unknown: true },
    { streamVersion: 0 },
    { contentHash: "invalid" },
  ])
    expectCode(() => reducePatientFact(null, registered(changed)), "invalid-fact");
});

test("record-access facts allow viewer audit evidence without cross-stream overwrite or clinical payloads", () => {
  const prepared = prepareRecordAccess(
    { ...actor, role: "viewer" },
    { patientId, purpose: "chart", requestId },
  );
  expect(prepared.type).toBe("RecordAccessed.v1");
  expect(prepared.scopeId).toBe(patientId);
  expect(prepared.streamId).toBe(null);
  const access = reduceRecordAccess(null, audit());
  expect(access.patientId).toBe(patientId);
  expect(access.actor.role).toBe("viewer");
  expect(access.purpose).toBe("chart");
  expect(access.accessedAt).toBe(firstTime);

  const state = reducePatientFact(null, registered());
  expect(() => reducePatientFact(state, audit())).toThrow();
  expectCode(() => reduceRecordAccess(access, audit()), "conflict");
  expect(() => reduceRecordAccess(null, audit({ streamId: patientId }))).toThrow();
  expect(() =>
    reduceRecordAccess(
      null,
      audit({ data: { patientId, purpose: "chart", diagnosis: "not allowed" } }),
    ),
  ).toThrow();
});
