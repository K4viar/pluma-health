import { expect, test } from "bun:test";
import { Result, Schema } from "effect";
import { updateAppointmentInputSchema } from "../src/clinical/appointment";
import { EncounterTranscript } from "../src/realtime/encounter-api";
import {
  AcceptedScoreFact,
  AiRoleRegistryConfig,
  AudioStreamConfig,
  AudioStreamId,
  AudioStreamSequenceError,
  BlobId,
  CalculatorDescriptor,
  CalculatorDomainError,
  CalculatorId,
  ClinicalMeasurement,
  ClinicianId,
  CloudZdrProvider,
  DeidentificationMap,
  DeidentifiedPayload,
  DocumentId,
  EncounterId,
  EngineStamp,
  EvidenceRef,
  FactId,
  Funnel1Config,
  LiveTranscriptEvent,
  OrganizationId,
  PatientId,
  PendingReviewItem,
  PrescriptionId,
  PrescriptionProposal,
  PrescriptionSafetyBlockedError,
  ProposalId,
  ProtocolId,
  RealtimeEnvelope,
  RefinedSegment,
  RevisionId,
  RxProtocol,
  ScoreProposalCard,
  ScribeDraftProposal,
  SourceConflict,
  TranscriptTurnId,
  TriStateField,
  YjsSnapshotCommit,
  ZdrPolicyViolationError,
  auditEventSchema,
  consultationSchema,
  createPatientDocumentInputSchema,
  createPatientInputSchema,
  createPatientSafetyEntryInputSchema,
  createPrescriptionInputSchema,
  idSchema,
  isoDateTimeSchema,
  paginationQuerySchema,
  protocolVersion,
  toJsonSchema,
  toStandardSchema,
  updatePatientInputSchema,
} from "@pluma/contracts";

const patientId = "00000000-0000-4000-8000-000000000001";
const encounterId = "00000000-0000-4000-8000-000000000002";
const recordedAt = "2026-07-10T12:00:00.000Z";
const evidence = { sourceKind: "manual_note", sourceId: "nota-1" } as const;
const missing = {
  state: "Missing",
  evidence: {
    sourceKind: "lab_result",
    sourceId: null,
    checkedSources: ["Resultados da consulta"],
  },
} as const;
const engineStamp = {
  engine: "medcalc-lean",
  engineVersion: "1",
  calculatorVersion: "1",
  computedAt: recordedAt,
} as const;
const cloud = {
  kind: "cloud_zdr",
  providerId: "sandbox",
  baseUrl: "https://example.test",
  model: "modelo",
  apiKeyRef: "TEST_API_KEY",
  requireDeidentification: true,
  zdrAllowlistId: "sandbox",
} as const;
const conflict = {
  field: "assessment",
  manualValue: "Valor manual",
  competingValue: "Valor concorrente",
  competingSource: "audio_transcript",
  resolution: "kept_manual",
  evidence,
} as const;
const score = {
  patientId,
  encounterId,
  calculatorId: "instrumento-de-teste",
  calculatorName: "Instrumento de teste",
  calculatorVersion: "1",
  scoreDisplay: "0",
  numericScore: 0,
  category: "categoria de teste",
  severity: "teste",
  interpretation: "Interpretação de teste",
  engineStamp,
};
const rx = {
  proposalId: "proposta-1",
  patientId,
  encounterId,
  protocolId: "protocolo-de-teste",
  medications: [],
  alerts: [{ code: "TEST_BLOCK", severity: "blocking", message: "Bloqueio de teste" }],
  blocked: true,
  approvalRequired: true,
  engineStamp: { ...engineStamp, engine: "rx-protocols" },
  createdAt: recordedAt,
} as const;

function roundTrip<S extends Schema.ConstraintDecoder<unknown> & Schema.ConstraintEncoder<unknown>>(
  schema: S,
  wire: NoInfer<S["Encoded"]>,
  canonical: NoInfer<S["Encoded"]> = wire,
): void {
  const decoded = Schema.decodeUnknownSync(schema)(wire);
  expect(Schema.encodeSync(schema)(decoded)).toEqual(canonical);
}

function rejects(schema: Schema.ConstraintDecoder<unknown>, wire: unknown): void {
  expect(Result.isFailure(Schema.decodeUnknownResult(schema)(wire))).toBe(true);
}

test("branded IDs, clinical measurements, provenance and tagged errors roundtrip", () => {
  for (const id of [
    PatientId,
    EncounterId,
    ClinicianId,
    OrganizationId,
    FactId,
    BlobId,
    CalculatorId,
    ProtocolId,
    ProposalId,
    AudioStreamId,
    TranscriptTurnId,
    PrescriptionId,
    DocumentId,
    RevisionId,
  ]) {
    roundTrip(id, "identificador");
    rejects(id, "");
  }
  roundTrip(ClinicalMeasurement, { unit: "kg", value: 72 });
  roundTrip(ClinicalMeasurement, { unit: "%", value: 100 });
  rejects(ClinicalMeasurement, { unit: "%", value: 101 });
  rejects(ClinicalMeasurement, { unit: "kg", value: -1 });
  roundTrip(EvidenceRef, evidence);
  roundTrip(EngineStamp, engineStamp);
  roundTrip(ZdrPolicyViolationError, { _tag: "ZdrPolicyViolationError", message: "Política" });
  roundTrip(CalculatorDomainError, {
    _tag: "CalculatorDomainError",
    calculatorId: score.calculatorId,
    message: "Entrada",
  });
  roundTrip(PrescriptionSafetyBlockedError, {
    _tag: "PrescriptionSafetyBlockedError",
    proposalId: rx.proposalId,
    message: "Bloqueio",
  });
  roundTrip(AudioStreamSequenceError, {
    _tag: "AudioStreamSequenceError",
    streamId: "fluxo-1",
    expectedSequence: 1,
    receivedSequence: 3,
    message: "Sequência inválida",
  });
  const error = new ZdrPolicyViolationError({ message: "Política" });
  expect(error instanceof Error).toBe(true);
  expect(error.message).toBe("Política");
});

test("clinical entities, query coercion, dates and appointment updates roundtrip compatibly", () => {
  const patient = {
    fullName: "Paciente Teste",
    dateOfBirth: "1988-01-02",
    sexGender: "female",
    documentId: "935.411.347-80",
  } as const;
  roundTrip(createPatientInputSchema, patient, {
    ...patient,
    documentId: "93541134780",
    phone: "",
    email: "",
    address: "",
    notes: "",
  });
  roundTrip(consultationSchema, {
    id: encounterId,
    patientId,
    appointmentId: null,
    status: "in_progress",
    title: "Consulta",
    consultationDate: "2026-07-10",
    reasonForEncounter: "",
    assessment: "",
    plan: "",
    richTextContentJson: { type: "doc", attrs: { extra: 1 }, content: [] },
    renderedHtml: "",
    createdByUserId: "clinico",
    startedAt: recordedAt,
    completedAt: null,
    createdAt: recordedAt,
    updatedAt: recordedAt,
  });
  const safety = { patientId, category: "alert", label: "Alerta de teste" } as const;
  roundTrip(createPatientSafetyEntryInputSchema, safety, {
    ...safety,
    details: "",
    status: "active",
  });
  const medication = {
    medicationName: " Item de teste ",
    dosage: " Teste ",
    route: "teste",
    frequency: "teste",
    duration: "teste",
    quantity: "teste",
  };
  roundTrip(
    createPrescriptionInputSchema,
    { patientId, medications: [medication] },
    {
      patientId,
      medications: [
        { ...medication, medicationName: "Item de teste", dosage: "Teste", instructions: "" },
      ],
      notes: "",
      outsideEncounterReason: null,
      warningOverride: null,
    },
  );
  const document = {
    patientId,
    title: "Anexo de teste",
    fileName: "teste.pdf",
    mimeType: "application/pdf",
    contentBase64: "dGVzdGU=",
    sizeBytes: 5,
  };
  roundTrip(createPatientDocumentInputSchema, document, {
    ...document,
    documentType: "other",
    resultText: "",
    notes: "",
  });
  roundTrip(auditEventSchema, {
    id: patientId,
    type: "AcceptedScoreFact.v1",
    actorUserId: "clinico",
    patientId,
    consultationId: encounterId,
    entityType: "acceptedScore",
    entityId: "escore-1",
    createdAt: recordedAt,
    metadata: { origin: { verified: true } },
    previousHash: "h1",
    hash: "h2",
  });
  roundTrip(paginationQuerySchema, { limit: "12", offset: "2" }, { limit: 12, offset: 2 });
  expect(Schema.decodeUnknownSync(paginationQuerySchema)({ limit: true, offset: null })).toEqual({
    limit: 1,
    offset: 0,
  });
  expect(
    Schema.decodeUnknownSync(updatePatientInputSchema)({ expectedUpdatedAt: recordedAt }),
  ).toEqual({
    expectedUpdatedAt: recordedAt,
    phone: "",
    email: "",
    address: "",
    notes: "",
  });
  rejects(isoDateTimeSchema, "2025-02-29T10:30:00Z");
  roundTrip(isoDateTimeSchema, "2024-02-29T10:30:00-03:00");
  rejects(idSchema, "12345678-1234-0000-0000-123456789abc");
  rejects(updateAppointmentInputSchema, { notes: undefined });
  expect(Schema.decodeUnknownSync(updateAppointmentInputSchema)({ notes: "" })).toEqual({
    notes: "",
  });
});

test("realtime audio, transcript variants, Yjs commits, presence and proposal envelopes roundtrip", () => {
  const config = {
    sampleRateHz: 16000,
    channels: 1,
    encoding: "pcm_s16le",
    frameDurationMs: 250,
    ttlSeconds: 60,
  } as const;
  roundTrip(AudioStreamConfig, config);
  roundTrip(AudioStreamConfig, { ...config, frameDurationMs: 500 });
  rejects(AudioStreamConfig, { ...config, frameDurationMs: 249 });
  rejects(AudioStreamConfig, { ...config, frameDurationMs: 501 });
  const transcript = {
    patientId,
    encounterId,
    streamId: "fluxo-1",
    sequence: 3,
    text: "Texto de teste",
    speaker: "clinician",
    startedAtMs: 1000,
  } as const;
  roundTrip(LiveTranscriptEvent, { ...transcript, kind: "interim", updatedAtMs: 1200 });
  roundTrip(LiveTranscriptEvent, {
    ...transcript,
    kind: "final",
    turnId: "trecho-1",
    endedAtMs: 1300,
    confidence: 1,
    diarizationReconciled: true,
    audioBlobId: "audio-1",
    recordedAt,
  });
  rejects(LiveTranscriptEvent, { ...transcript, kind: "interim", updatedAtMs: 999 });

  const room = { roomId: "sala-1", patientId, encounterId };
  roundTrip(YjsSnapshotCommit, {
    room,
    revisionId: "rev-1",
    previousRevisionId: null,
    snapshotBlobId: "arquivo-1",
    committedByClinicianId: "clinico",
    committedAt: recordedAt,
  });
  roundTrip(RealtimeEnvelope, {
    version: protocolVersion,
    type: "audio",
    payload: { streamId: "fluxo-1", sequence: 1, pcm: new Uint8Array([0, 1]) },
  });
  roundTrip(RealtimeEnvelope, {
    version: protocolVersion,
    type: "yjs",
    payload: { roomId: room.roomId, kind: "update", payload: new Uint8Array([1, 2, 3]) },
  });
  roundTrip(RealtimeEnvelope, {
    version: protocolVersion,
    type: "presence",
    payload: {
      roomId: room.roomId,
      clinicianId: "clinico",
      clientId: 1,
      status: "active",
      updatedAt: recordedAt,
    },
  });
  roundTrip(RealtimeEnvelope, {
    version: protocolVersion,
    type: "proposal",
    payload: { kind: "rx", proposal: rx },
  });
  rejects(RealtimeEnvelope, {
    version: protocolVersion + 1,
    type: "error",
    payload: { code: "x", message: "x" },
  });
});

test("a refined segment preserves alternatives, omissions and their position in the recorded turn", () => {
  const segment = {
    kind: "refined",
    speakerId: "2",
    segmentId: "2-1",
    revision: 5,
    text: "🗣 em segura",
    startedAtMs: 100,
    endedAtMs: 1900,
    uncertainties: [],
  } as const;
  const turn = {
    ...segment,
    streamId: "fluxo-1",
    turnId: "trecho-1",
    encounterId,
    patientId,
    speaker: "unknown",
    sequence: 1,
    diarizationReconciled: false,
    recordedAt,
    refinementMeta: { beamSize: 4, latencyMs: 36.5 },
  } as const;
  const alternative = { text: "insegura", supportCount: 1, beamSize: 4, deltaScore: 0.025 };
  const substitution = {
    id: "u_2-1_0",
    kind: "substitution",
    surfaceText: "em segura",
    alternatives: [alternative],
    wordConfidence: 0.93,
    triggerReasons: ["tight_beam_tie"],
    startMs: 600,
    endMs: 1700,
    startChar: 2,
    endChar: 11,
  } as const;
  const omission = {
    ...substitution,
    id: "u_2-1_1",
    kind: "deletion",
    surfaceText: "",
    alternatives: [{ ...alternative, text: "consigo" }],
    triggerReasons: ["gap_candidate"],
    wordConfidence: null,
    neighborConfidence: 0.93,
    startChar: 1,
    endChar: 1,
    startMs: 420,
    endMs: 420,
  } as const;
  roundTrip(RefinedSegment, segment);
  roundTrip(LiveTranscriptEvent, turn);
  const stored = {
    factType: "transcript_final",
    turnId: "00000000-0000-4000-8000-000000000003",
    streamId: turn.streamId,
    sequence: turn.sequence,
    encounterId,
    patientId,
    startedAtMs: segment.startedAtMs,
    endedAtMs: segment.endedAtMs,
    speaker: turn.speaker,
    segment: { id: segment.segmentId, speakerId: segment.speakerId, revision: segment.revision },
    text: "",
    diarizationReconciled: false,
    recordedAt,
  } as const;
  rejects(EncounterTranscript, stored);
  roundTrip(EncounterTranscript, { ...stored, uncertainties: [] });
  roundTrip(RealtimeEnvelope, {
    version: protocolVersion,
    type: "transcript",
    payload: { ...turn, uncertainties: [substitution, omission] },
  });
  rejects(RefinedSegment, { ...segment, uncertainties: [substitution, substitution] });
  for (const invalid of [
    { ...substitution, startMs: 99 },
    { ...substitution, startChar: 1, endChar: 10 },
    { ...omission, wordConfidence: 0.99 },
    { ...substitution, alternatives: [{ ...alternative, deltaScore: -0.01 }] },
    { ...substitution, alternatives: [{ ...alternative, supportCount: 5 }] },
  ]) {
    rejects(RefinedSegment, { ...segment, uncertainties: [invalid] });
  }
});

test("the acoustic funnel accepts partial settings and targets review to a clinical field", () => {
  const defaults = {
    beamSize: 4,
    dTie: 0.08,
    dWide: 0.3,
    dGap: 0.15,
    confThreshold: 0.94,
    collapseConfThreshold: 0.85,
  };
  roundTrip(Funnel1Config, {}, defaults);
  roundTrip(Funnel1Config, { dGap: 0.12 }, { ...defaults, dGap: 0.12 });
  rejects(Funnel1Config, { beamSize: 0 });
  rejects(Funnel1Config, { dTie: -0.01 });
  rejects(Funnel1Config, { confThreshold: 1.01 });
  const item = {
    uncertaintyId: "u_2-1_0",
    targetDomain: "medcalc",
    targetPath: "respiratoryRate",
    clinicalImpact: "high",
    reason: "O valor ouvido muda a entrada do escore.",
  } as const;
  roundTrip(PendingReviewItem, item);
  rejects(PendingReviewItem, { ...item, targetPath: "" });
  rejects(PendingReviewItem, { ...item, clinicalImpact: "low" });
});

test("AI roles, cloud de-identification, scribe conflicts, tri-state scores and blocked Rx invariants hold", () => {
  const local = { kind: "local", baseUrl: "http://localhost:8000", model: "local" } as const;
  const roles = {
    stt: local,
    deidentifier: local,
    scribe: cloud,
    score_router: local,
    rx_selector: local,
  };
  roundTrip(AiRoleRegistryConfig, roles);
  const { deidentifier: _, ...withoutDeidentifier } = roles;
  roundTrip(AiRoleRegistryConfig, { ...withoutDeidentifier, scribe: local });
  roundTrip(CloudZdrProvider, { ...cloud, requireDeidentification: false });
  for (const value of [undefined, "true", 1, null]) {
    rejects(CloudZdrProvider, { ...cloud, requireDeidentification: value });
  }
  roundTrip(ScribeDraftProposal, {
    generation: "model",
    patientId,
    encounterId,
    proposalId: "proposta-1",
    sections: { assessment: "Valor manual" },
    conflicts: [conflict],
    evidence: [evidence],
    createdAt: recordedAt,
  });
  rejects(SourceConflict, { ...conflict, resolution: "kept_audio" });
  const tokens = [
    { token: "[NOME_1]", category: "name", originalValue: "Paciente Teste" },
  ] as const;
  roundTrip(DeidentificationMap, tokens);
  roundTrip(DeidentifiedPayload, { content: { note: "[NOME_1]" } });
  expect(Schema.decodeUnknownSync(DeidentifiedPayload)({ content: "[NOME_1]", tokens })).toEqual({
    content: "[NOME_1]",
  });

  const references = [{ citation: "Referência sintética", url: "https://example.test/reference" }];
  roundTrip(CalculatorDescriptor, {
    calculatorId: score.calculatorId,
    name: score.calculatorName,
    version: score.calculatorVersion,
    description: "Instrumento de teste",
    clinicalTriggers: [{ description: "Teste", keywords: ["teste"] }],
    references,
  });
  const confirmed = { state: "Confirmed", value: false, evidence } as const;
  const denied = { state: "ExplicitlyDenied", evidence } as const;
  const fields = { confirmed, denied, absent: missing };
  roundTrip(ScoreProposalCard, {
    kind: "partial",
    patientId,
    encounterId,
    proposalId: "proposta-1",
    calculatorId: score.calculatorId,
    calculatorName: score.calculatorName,
    calculatorVersion: score.calculatorVersion,
    fields,
    missingFields: ["absent"],
  });
  roundTrip(ScoreProposalCard, {
    ...score,
    kind: "computable",
    proposalId: "proposta-1",
    fields: { confirmed, denied },
  });
  roundTrip(AcceptedScoreFact, {
    ...score,
    factType: "accepted_score",
    scoreId: "escore-1",
    inputs: { confirmed, denied },
    references,
    acceptedByClinicianId: "clinico",
    acceptedAt: recordedAt,
  });
  for (const state of ["Confirmed", "ExplicitlyDenied", "Missing"]) {
    rejects(TriStateField, { state, value: true });
  }
  rejects(TriStateField, { state: "Missing", evidence });
  rejects(TriStateField, { state: "Confirmed", value: 0, evidence: missing.evidence });

  roundTrip(RxProtocol, {
    protocolId: rx.protocolId,
    name: "Protocolo de teste",
    protocolKind: "outpatient_prescription",
    careSetting: "outpatient",
    specialties: ["Teste"],
    keywords: ["teste"],
    indications: "Test",
    auditStatus: "legacy_review",
    issuanceEligible: true,
    version: "1",
    drugs: [
      {
        dcb: "item sintético",
        renameSus: false,
        dose: { value: 1, unit: "mg" },
        route: "teste",
        frequency: "teste",
        duration: "teste",
        renalAdjustments: [
          {
            metric: "indexedEgfr",
            minInclusive: 10,
            maximum: 20,
            unit: "mL/min/1.73m2",
            instruction: "Teste",
          },
        ],
      },
    ],
    references: ["Referência sintética"],
  });
  roundTrip(PrescriptionProposal, rx);
  roundTrip(PrescriptionProposal, {
    ...rx,
    blocked: false,
    alerts: [{ code: "TEST_INFO", severity: "info", message: "Teste" }],
  });
  rejects(PrescriptionProposal, { ...rx, blocked: false });
  rejects(PrescriptionProposal, { ...rx, approvalRequired: false });
  const decoded = Schema.decodeUnknownSync(PrescriptionProposal)(rx);
  expect(
    Result.isFailure(Schema.encodeResult(PrescriptionProposal)({ ...decoded, blocked: false })),
  ).toBe(true);
});

test("JSON Schema exports object inputs and Standard Schema enforces the original validation", async () => {
  const optionalNotes = toJsonSchema(
    Schema.Struct({ notes: Schema.optional(Schema.NullOr(Schema.String)) }),
  );
  expect(optionalNotes).toMatchObject({
    properties: { notes: { anyOf: [{ type: "string" }, { type: "null" }] } },
  });
  expect(toJsonSchema(CloudZdrProvider)).toMatchObject({
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    additionalProperties: false,
    required: expect.arrayContaining(["requireDeidentification"]),
    properties: { requireDeidentification: { type: "boolean" } },
  });
  expect(toJsonSchema(ScribeDraftProposal, { target: "jsonSchema2020-12" })).toMatchObject({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    $defs: { JsonValue: { anyOf: expect.any(Array) } },
    properties: { proposalId: { type: "string", minLength: 1 } },
  });
  const standard = toStandardSchema(PrescriptionProposal)["~standard"];
  expect(standard.version).toBe(1);
  expect(await standard.validate(rx)).toMatchObject({ value: rx });
  expect(await standard.validate({ ...rx, blocked: false })).toMatchObject({
    issues: [{ message: "Alertas bloqueantes exigem uma proposta bloqueada." }],
  });
});

test("toJsonSchema caches by identity without sharing mutable documents", () => {
  const schema = Schema.Struct({ nome: Schema.String });
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Narrowing the generated document for mutation checks.
  const first = toJsonSchema(schema) as unknown as { properties: Record<string, unknown> };
  first.properties.injected = { type: "string" };
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Narrowing the generated document for mutation checks.
  const second = toJsonSchema(schema) as unknown as { properties: Record<string, unknown> };
  expect(second.properties).not.toHaveProperty("injected");
  expect(second).toEqual(
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Comparing generated documents structurally.
    toJsonSchema(schema) as unknown as typeof second,
  );
});
