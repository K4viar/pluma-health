import { expect, test } from "bun:test";
import { Schema } from "effect";
import { clinicalRevisionSchema } from "@pluma/contracts/revision";
import { documentRevisionIdentity } from "../src/document-revision";

test("history never derives a medical issuer from legacy free text or current account", () => {
  const id = crypto.randomUUID(),
    head = "A".repeat(43),
    date = "2026-10-01T12:00:00.000Z";
  const base = {
    id: crypto.randomUUID(),
    sourceHead: head,
    entityType: "encounterDocument",
    entityId: id,
    patientId: id,
    consultationId: id,
    actorUserId: "actual-synthetic-actor",
    reason: "Registro sintético",
    previousSnapshot: null,
    auditEventId: null,
    createdAt: date,
  };
  const legacy = Schema.decodeUnknownSync(clinicalRevisionSchema)({
    ...base,
    nextSnapshot: {
      title: "Documento legado",
      signatureDigital: "Assinado por pessoa não verificável",
    },
  });
  expect(documentRevisionIdentity(legacy)).toEqual({
    kind: "unconfirmed",
    actorUserId: "actual-synthetic-actor",
    sourceHead: head,
  });
  const issue = {
    schemaVersion: 1,
    kind: "encounterDocument",
    operation: "certify",
    mode: "clinical_record",
    purpose: { kind: "internal_record" },
    provenance: { kind: "manual" },
    identity: {
      kind: "internal_only",
      issuer: {
        userId: "original-synthetic-issuer",
        name: "Autora sintética original",
        profileRevision: id,
        registrationVerification: "self_declared",
        signingIdentityDigest: null,
        professionalProfile: null,
      },
      subject: {
        kind: "patient",
        patientId: id,
        patientDemographicsHead: head,
        person: { name: "Paciente sintético", cpf: null },
      },
      missing: ["CPF"],
    },
    preparedAt: date,
    documentDate: "2026-10-01",
    issuedAt: date,
    reviewId: id,
    reviewDigest: "B".repeat(43),
    contentDigest: "C".repeat(43),
    reviewedByUserId: "original-synthetic-issuer",
    previousSourceHead: "D".repeat(43),
    amendmentReason: "Revisão sintética",
    issues: [],
    renderModelVersion: 1,
  };
  const reviewed = Schema.decodeUnknownSync(clinicalRevisionSchema)({
    ...base,
    nextSnapshot: { title: "Registro sintético", issue },
  });
  expect(documentRevisionIdentity(reviewed)).toMatchObject({
    kind: "reviewed",
    issuer: "Autora sintética original",
    identityComplete: false,
    origin: "Registro manual",
    sourceHead: head,
    actorUserId: "actual-synthetic-actor",
  });
});
