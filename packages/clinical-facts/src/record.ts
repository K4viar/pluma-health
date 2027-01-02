import { ScribeDecisionReceipt, ScribeGeneration } from "@pluma/contracts/ai/scribe-decision";
import { UuidString } from "@pluma/contracts/schema";
import { StoredClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import { Effect, Record as EffectRecord, Schema } from "effect";
import { appointmentSchema } from "@pluma/contracts/appointment";
import {
  consultationSchema,
  encounterDraftRecordSchema,
  clinicalFormDraftRecordSchema,
} from "@pluma/contracts/consultation";
import { clinicalSummarySchema, vitalSignsSchema } from "@pluma/contracts/clinical-summary";
import { patientSafetyEntrySchema } from "@pluma/contracts/patient-safety";
import { prescriptionSchema } from "@pluma/contracts/prescription";
import { documentDeliveryRecordSchema } from "@pluma/contracts/clinical/document-delivery";
import { returnRequestSchema } from "@pluma/contracts/clinical/return-request";
import { examOrderItemSchema } from "@pluma/contracts/clinical/exam-order-tracking";
import { examRequestSchema } from "@pluma/contracts/exam-request";
import { AudioArchiveGovernance, patientDocumentSchema } from "@pluma/contracts/patient-document";
import { medicalCertificateSchema } from "@pluma/contracts/certificate";
import { appSettingsSchema } from "@pluma/contracts/settings";
import {
  encounterDocumentSchema,
  letterheadSchema,
} from "@pluma/contracts/clinical/encounter-documents";
import {
  assistantMemorySchema,
  clinicalLibraryReviewSchema,
  documentTemplateSchema,
  knowledgeDocumentSchema,
  savedPromptSchema,
} from "@pluma/contracts/clinical/library";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import {
  clinicLocationSchema,
  clinicServiceSchema,
  holidayPreferenceSchema,
  scheduleAvailabilitySchema,
  scheduleBlockSchema,
  waitlistEntrySchema,
} from "@pluma/contracts/clinical/schedule";
import {
  apiKeyRecordSchema,
  googleCalendarBindingSchema,
  mcpServerConfigSchema,
  notificationAlertSchema,
  notificationPreferencesSchema,
  patientExtendedProfileSchema,
  patientGroupSchema,
  pendingItemSchema,
} from "@pluma/contracts/clinical/workspace-ops";
import { NativeActorSchema, NativeRevisionSchema } from "@pluma/contracts/native-patient";
import type { NativeActor, NativeRevision } from "@pluma/contracts/native-patient";
import { jsonValueSchema } from "@pluma/contracts/shared";
import type { JsonValue } from "@pluma/contracts/shared";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { validateAcceptedScoreCoherence } from "@pluma/contracts/medcalc/score-trace";
import { ClinicalFactError } from "./patient";
import { NativeBackupPolicySchema } from "@pluma/contracts/vault-jobs";

import { AcceptedScoreFactSchema, LabResultSchema, TranscriptFinalSchema } from "./longitudinal";
import type { AcceptedScoreFact, TranscriptFinal } from "./longitudinal";
import {
  reviewedTranscript,
  validateNewTranscript,
  validateTranscriptReview,
  type TranscriptReviewChange,
} from "./transcript-review";
export { reviewedTranscript, type TranscriptReviewChange } from "./transcript-review";
export {
  AcceptedScoreFactSchema,
  EvidenceRefSchema,
  LabResultSchema,
  TranscriptFinalSchema,
  TriStateFieldSchema,
} from "./longitudinal";
export type { AcceptedScoreFact, LabResult, TranscriptFinal } from "./longitudinal";

const equivalentTurn = Schema.toEquivalence(TranscriptFinalSchema);

function recordDefinition<S extends Schema.Decoder<unknown>>(
  schema: S,
  events: readonly [string, ...string[]],
  {
    permission = "clinical:write",
    strict = false,
    allowsTombstone = false,
    patientLink = "fixed",
  }: {
    permission?: "clinical:write" | "schedule:write" | "settings:manage";
    strict?: boolean;
    allowsTombstone?: boolean;
    patientLink?: "fixed" | "reassignable";
  } = {},
) {
  return { schema, events, permission, allowsTombstone, patientLink, strict };
}

const historicalGoogleCalendarBinding = Schema.Struct({
  id: googleCalendarBindingSchema.fields.id,
  userId: googleCalendarBindingSchema.fields.userId,
  syncBusyBlocksOnly: googleCalendarBindingSchema.fields.syncBusyBlocksOnly,
  lastSyncedAt: googleCalendarBindingSchema.fields.lastSyncedAt,
  updatedAt: googleCalendarBindingSchema.fields.updatedAt,
  connected: Schema.Boolean,
  accountLabel: Schema.String.check(Schema.isMaxLength(200)),
  calendarId: Schema.String.check(Schema.isMaxLength(200)),
});

// Internal storage only: public thread contracts still carry the complete messages array.
export const assistantHistoryHead = Schema.Struct({
  blobId: UuidString,
  previousBlobId: Schema.NullOr(UuidString),
  count: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: Number.MAX_SAFE_INTEGER })),
});
const storedAssistantThread = Schema.Struct({
  ...assistantThreadSchema.fields,
  history: Schema.optionalKey(assistantHistoryHead),
});

const scribeNoteAnchor = Schema.Struct({
  count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  digest: Schema.String,
});
export const clinicalRecordDefinitions = {
  scribeGeneration: recordDefinition(
    Schema.Struct({
      ...ScribeGeneration.fields,
      decisionId: UuidString,
      claimOrigins: Schema.Array(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u))).check(
        Schema.isMaxLength(128),
      ),
    }),
    ["ScribeGenerated.v1"],
    { strict: true },
  ),
  scribeDecision: recordDefinition(
    Schema.Struct({
      ...ScribeDecisionReceipt.fields,
      sessionBinding: Schema.String,
      grantAt: Schema.String,
      clinicalStamp: Schema.String,
      recordingRoom: Schema.NullOr(Schema.String),
      draftBasis: Schema.Struct({
        head: Schema.NullOr(Schema.String),
        form: Schema.String,
        privateNote: scribeNoteAnchor,
        roomNote: scribeNoteAnchor,
      }),
      recordedSnapshotDigest: Schema.optionalKey(
        Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
      ),
      templateId: Schema.optionalKey(UuidString),
    }),
    ["ScribeDecisionReviewed.v1", "ScribeDecisionRecorded.v1"],
    { strict: true },
  ),
  appointment: recordDefinition(
    appointmentSchema,
    [
      "AppointmentScheduled.v1",
      "AppointmentUpdated.v1",
      "AppointmentStarted.v1",
      "AppointmentCompleted.v1",
      "AppointmentTrashed.v1",
      "AppointmentRestored.v1",
    ],
    { permission: "schedule:write", patientLink: "reassignable", allowsTombstone: true },
  ),
  consultation: recordDefinition(
    consultationSchema,
    [
      "ConsultationStarted.v1",
      "ConsultationUpdated.v1",
      "ConsultationCompleted.v1",
      "ConsultationReopened.v1",
      "ConsultationTrashed.v1",
      "ConsultationRestored.v1",
    ],
    { allowsTombstone: true },
  ),
  encounterDocument: recordDefinition(
    encounterDocumentSchema,
    [
      "EncounterDocumentCreated.v1",
      "EncounterDocumentUpdated.v1",
      "EncounterDocumentCertified.v1",
      "EncounterDocumentAmended.v1",
      "EncounterDocumentTrashed.v1",
      "EncounterDocumentRestored.v1",
    ],
    { allowsTombstone: true },
  ),
  letterhead: recordDefinition(
    letterheadSchema,
    ["LetterheadCreated.v1", "LetterheadUpdated.v1", "LetterheadDeleted.v1"],
    { allowsTombstone: true },
  ),
  documentTemplate: recordDefinition(
    documentTemplateSchema,
    [
      "DocumentTemplateCreated.v1",
      "DocumentTemplateUpdated.v1",
      "DocumentTemplateTrashed.v1",
      "DocumentTemplateRestored.v1",
    ],
    { allowsTombstone: true },
  ),
  savedPrompt: recordDefinition(
    savedPromptSchema,
    [
      "SavedPromptCreated.v1",
      "SavedPromptUpdated.v1",
      "SavedPromptTrashed.v1",
      "SavedPromptRestored.v1",
    ],
    { allowsTombstone: true },
  ),
  assistantMemory: recordDefinition(
    assistantMemorySchema,
    ["AssistantMemoryCreated.v1", "AssistantMemoryUpdated.v1", "AssistantMemoryDeleted.v1"],
    { allowsTombstone: true },
  ),
  knowledgeDocument: recordDefinition(
    knowledgeDocumentSchema,
    ["KnowledgeDocumentCreated.v1", "KnowledgeDocumentUpdated.v1", "KnowledgeDocumentDeleted.v1"],
    { allowsTombstone: true },
  ),
  clinicalLibraryReview: recordDefinition(
    clinicalLibraryReviewSchema,
    ["ClinicalLibraryReviewRecorded.v1", "ClinicalLibraryReviewUpdated.v1"],
    { permission: "clinical:write" },
  ),
  assistantThread: recordDefinition(
    storedAssistantThread,
    [
      "AssistantThreadCreated.v1",
      "AssistantThreadUpdated.v1",
      "AssistantThreadTrashed.v1",
      "AssistantThreadRestored.v1",
      "AssistantThreadTurnAppended.v1",
    ],
    { allowsTombstone: true, patientLink: "reassignable" },
  ),
  clinicLocation: recordDefinition(
    clinicLocationSchema,
    ["ClinicLocationCreated.v1", "ClinicLocationUpdated.v1", "ClinicLocationDeleted.v1"],
    { permission: "settings:manage", allowsTombstone: true },
  ),
  clinicService: recordDefinition(
    clinicServiceSchema,
    ["ClinicServiceCreated.v1", "ClinicServiceUpdated.v1", "ClinicServiceDeleted.v1"],
    { permission: "settings:manage", allowsTombstone: true },
  ),
  scheduleAvailability: recordDefinition(
    scheduleAvailabilitySchema,
    ["ScheduleAvailabilityUpdated.v1"],
    { allowsTombstone: true },
  ),
  scheduleBlock: recordDefinition(
    scheduleBlockSchema,
    ["ScheduleBlockCreated.v1", "ScheduleBlockUpdated.v1", "ScheduleBlockDeleted.v1"],
    { allowsTombstone: true },
  ),
  holidayPreference: recordDefinition(holidayPreferenceSchema, ["HolidayPreferenceUpdated.v1"], {
    permission: "settings:manage",
  }),
  waitlistEntry: recordDefinition(
    waitlistEntrySchema,
    ["WaitlistEntryCreated.v1", "WaitlistEntryUpdated.v1", "WaitlistEntryDeleted.v1"],
    { permission: "schedule:write", allowsTombstone: true },
  ),
  patientGroup: recordDefinition(
    patientGroupSchema,
    ["PatientGroupCreated.v1", "PatientGroupUpdated.v1", "PatientGroupDeleted.v1"],
    { allowsTombstone: true },
  ),
  patientExtended: recordDefinition(patientExtendedProfileSchema, [
    "PatientExtendedProfileUpdated.v1",
  ]),
  pendingItem: recordDefinition(
    pendingItemSchema,
    [
      "PendingItemCreated.v1",
      "PendingItemUpdated.v1",
      "PendingItemTrashed.v1",
      "PendingItemRestored.v1",
    ],
    { allowsTombstone: true, patientLink: "reassignable" },
  ),
  notificationAlert: recordDefinition(
    notificationAlertSchema,
    ["NotificationAlertCreated.v1", "NotificationAlertUpdated.v1"],
    { allowsTombstone: true },
  ),
  notificationPreferences: recordDefinition(notificationPreferencesSchema, [
    "NotificationPreferencesUpdated.v1",
  ]),
  apiKey: recordDefinition(apiKeyRecordSchema, ["ApiKeyCreated.v1", "ApiKeyRevoked.v1"], {
    permission: "settings:manage",
    allowsTombstone: true,
  }),
  mcpServer: recordDefinition(
    mcpServerConfigSchema,
    ["McpServerCreated.v1", "McpServerUpdated.v1", "McpServerDeleted.v1"],
    { permission: "settings:manage", allowsTombstone: true },
  ),
  googleCalendarBinding: recordDefinition(
    Schema.Union([googleCalendarBindingSchema, historicalGoogleCalendarBinding]),
    ["GoogleCalendarBindingUpdated.v1", "GoogleCalendarBindingDeleted.v1"],
    { allowsTombstone: true },
  ),
  encounterDraft: recordDefinition(
    encounterDraftRecordSchema,
    ["EncounterDraftSaved.v1", "EncounterDraftDiscarded.v1"],
    { allowsTombstone: true },
  ),
  clinicalFormDraft: recordDefinition(
    clinicalFormDraftRecordSchema,
    ["ClinicalFormDraftSaved.v1", "ClinicalFormDraftDiscarded.v1"],
    { allowsTombstone: true },
  ),
  clinicalSummary: recordDefinition(clinicalSummarySchema, ["ClinicalSummaryUpdated.v1"]),
  vitalSigns: recordDefinition(vitalSignsSchema, [
    "VitalSignsRecorded.v1",
    "VitalSignsCorrected.v1",
  ]),
  labResult: recordDefinition(LabResultSchema, ["LabResultRecorded.v1", "LabResultCorrected.v1"], {
    strict: true,
  }),
  acceptedScore: recordDefinition(AcceptedScoreFactSchema, ["AcceptedScoreFact.v1"], {
    strict: true,
  }),
  transcriptFinal: recordDefinition(
    TranscriptFinalSchema,
    [
      "TranscriptFinal.v1",
      "TranscriptDiarizationReconciled.v1",
      "TranscriptReviewed.v1",
      "TranscriptRefined.v1",
    ],
    { strict: true },
  ),
  patientSafety: recordDefinition(patientSafetyEntrySchema, [
    "PatientSafetyEntryAdded.v1",
    "PatientSafetyEntryUpdated.v1",
  ]),
  prescription: recordDefinition(prescriptionSchema, [
    "PrescriptionCreated.v1",
    "PrescriptionUpdated.v1",
    "PrescriptionReviewed.v1",
  ]),
  examOrderItem: recordDefinition(
    examOrderItemSchema,
    ["ExamOrderItemStarted.v1", "ExamOrderItemUpdated.v1"],
    { strict: true },
  ),
  documentDelivery: recordDefinition(
    documentDeliveryRecordSchema,
    ["DocumentDeliveryConfirmed.v1", "DocumentDeliveryWithdrawn.v1"],
    { strict: true },
  ),
  returnRequest: recordDefinition(
    returnRequestSchema,
    [
      "ReturnRequestCreated.v1",
      "ReturnRequestUpdated.v1",
      "ReturnRequestScheduled.v1",
      "ReturnRequestCancelled.v1",
    ],
    { strict: true },
  ),
  examRequest: recordDefinition(examRequestSchema, [
    "ExamRequestCreated.v1",
    "ExamRequestUpdated.v1",
    "ExamRequestReviewed.v1",
  ]),
  patientDocument: recordDefinition(patientDocumentSchema, [
    "PatientDocumentArchived.v1",
    "PatientDocumentHistoricalImported.v1",
    "PatientDocumentHistoricalReassociated.v1",
    "PatientDocumentRetentionReviewed.v1",
    "PatientDocumentLegalHoldPlaced.v1",
    "PatientDocumentLegalHoldReleased.v1",
  ]),
  medicalCertificate: recordDefinition(medicalCertificateSchema, [
    "MedicalCertificateCreated.v1",
    "MedicalCertificateUpdated.v1",
    "MedicalCertificateReviewed.v1",
  ]),
  settings: recordDefinition(appSettingsSchema, ["SettingsUpdated.v1"], {
    permission: "settings:manage",
  }),
  aiSettings: recordDefinition(StoredClinicianAiSettings, ["ClinicianAiSettingsUpdated.v1"], {
    strict: true,
  }),
  backupPolicy: recordDefinition(NativeBackupPolicySchema, ["BackupPolicyChanged.v1"], {
    permission: "settings:manage",
    strict: true,
  }),
};
export type ClinicalRecordKind = keyof typeof clinicalRecordDefinitions;
export const ClinicalRecordKindSchema = Schema.Literals(
  EffectRecord.keys(clinicalRecordDefinitions),
);
type ClinicalEntityMap = {
  [K in ClinicalRecordKind]: (typeof clinicalRecordDefinitions)[K]["schema"]["Type"];
};
const recordDefinitions: {
  [K in ClinicalRecordKind]: ReturnType<
    typeof recordDefinition<Schema.Decoder<ClinicalEntityMap[K]>>
  >;
} = clinicalRecordDefinitions;
export type ClinicalEntity<K extends ClinicalRecordKind = ClinicalRecordKind> =
  ClinicalEntityMap[K];
export const clinicalRecordEventTypes = Object.values(recordDefinitions).flatMap(
  ({ events }) => events,
);
const Payload = Schema.Struct({
  kind: ClinicalRecordKindSchema,
  entityId: UuidString,
  entity: Schema.Unknown,
  actor: NativeActorSchema,
  supersedes: Schema.NullOr(NativeRevisionSchema),
  reason: Schema.String.check(Schema.isMinLength(3), Schema.isMaxLength(1000)),
  tombstone: Schema.Boolean,
  intent: Schema.Unknown.pipe(Schema.withDecodingDefault(Effect.succeed(undefined))),
});
export interface ClinicalRecord<K extends ClinicalRecordKind = ClinicalRecordKind> {
  readonly kind: K;
  readonly entityId: string;
  readonly streamId: string;
  readonly scopeId: string;
  readonly entity: ClinicalEntity<K>;
  readonly actor: NativeActor;
  readonly revision: NativeRevision;
  readonly recordedAt: string;
  readonly reason: string;
  readonly deleted: boolean;
  readonly lastType: string;
}
export interface ClinicalRecordFact {
  readonly header: {
    readonly factId: string;
    readonly streamId: string;
    readonly scopeId: string;
    readonly schemaVersion: number;
    readonly streamSeq: number;
  };
  readonly content: {
    readonly type: string;
    readonly actorId: string;
    readonly recordedAt: string;
    readonly payload: unknown;
  };
  readonly contentHash: string;
}
export function isClinicalRecordType(type: string): boolean {
  return clinicalRecordEventTypes.includes(type);
}
export function parseClinicalEntity<K extends ClinicalRecordKind>(
  kind: K,
  value: unknown,
): ClinicalEntity<K> {
  const { schema, strict } = recordDefinitions[kind];
  try {
    return Schema.decodeUnknownSync<Schema.Decoder<ClinicalEntity<K>>>(
      schema,
      strict ? { onExcessProperty: "error" } : undefined,
    )(value);
  } catch {
    throw new ClinicalFactError("invalid-fact");
  }
}
export function prepareClinicalRecord<K extends ClinicalRecordKind>(
  actorInput: NativeActor,
  input: {
    kind: K;
    entityId: string;
    entity: ClinicalEntity<K>;
    requestId: string;
    previous: ClinicalRecord<K> | null;
    reason: string;
    intent: unknown;
    type?: string;
    tombstone?: boolean;
  },
) {
  const actor = Schema.decodeUnknownSync(NativeActorSchema, { onExcessProperty: "error" })(
    actorInput,
  );
  const { permission, events, allowsTombstone } = recordDefinitions[input.kind];
  if (!roleHasPermission(actor.role, permission)) throw new ClinicalFactError("forbidden");
  const entity = parseClinicalEntity(input.kind, input.entity);
  validateLongitudinalRecord(entity, input.entityId, actor, input.previous ?? null, input.type);
  const type = input.type ?? (input.previous ? (events[1] ?? events[0]) : events[0]);
  validateScribeRecord(input.kind, entity, input.previous, actor.id, type);
  validateExamTracking(entity, input.previous, actor.id, type);
  validateDocumentDelivery(
    input.kind,
    entity,
    input.previous,
    actor,
    type,
    input.tombstone ?? false,
  );
  validateReturnRequest(
    input.kind,
    entity,
    input.previous,
    actor.id,
    type,
    input.tombstone ?? false,
  );
  validateVitalsCorrection(entity, input.previous, type, input.reason);
  validateArchiveGovernance(entity, actor, input.previous, type);
  validateDocumentApproval(
    input.kind,
    entity,
    actor,
    input.previous,
    type,
    input.reason,
    input.tombstone ?? false,
  );
  if (!events.includes(type) || (input.tombstone && !allowsTombstone))
    throw new ClinicalFactError("invalid-fact");
  const payload = Schema.decodeUnknownSync(Payload, { onExcessProperty: "error" })({
    kind: input.kind,
    entityId: input.entityId,
    entity,
    actor,
    supersedes: input.previous?.revision ?? null,
    reason: input.reason,
    tombstone: input.tombstone ?? false,
    intent: input.intent,
  });
  const patientId = "patientId" in entity ? entity.patientId : null;
  return {
    scopeId: input.previous?.scopeId ?? patientId,
    streamId: input.previous?.streamId ?? null,
    expectedHead: input.previous?.revision.head ?? null,
    type,
    schemaVersion: 1,
    requestId: input.requestId,
    actorId: actor.id,
    payload: Schema.decodeUnknownSync(jsonValueSchema)(payload),
  };
}
export function reduceClinicalRecord(
  previous: ClinicalRecord | null,
  fact: ClinicalRecordFact,
): ClinicalRecord {
  try {
    const payload = Schema.decodeUnknownSync(Payload, { onExcessProperty: "error" })(
      fact.content.payload,
    );
    const entity = parseClinicalEntity(payload.kind, payload.entity);
    const { events, permission, allowsTombstone, patientLink } = recordDefinitions[payload.kind];
    if (
      fact.header.schemaVersion !== 1 ||
      fact.content.actorId !== payload.actor.id ||
      !events.includes(fact.content.type) ||
      !roleHasPermission(payload.actor.role, permission)
    )
      throw new ClinicalFactError("invalid-fact");
    validateLongitudinalRecord(
      entity,
      payload.entityId,
      payload.actor,
      previous,
      fact.content.type,
    );
    if (payload.kind === "assistantThread" && "messages" in entity)
      validateAssistantHistory(
        entity,
        payload.actor.id,
        previous,
        fact.content.type,
        payload.tombstone,
      );
    validateScribeRecord(payload.kind, entity, previous, payload.actor.id, fact.content.type);
    validateExamTracking(entity, previous, payload.actor.id, fact.content.type);
    validateDocumentDelivery(
      payload.kind,
      entity,
      previous,
      payload.actor,
      fact.content.type,
      payload.tombstone,
    );
    validateReturnRequest(
      payload.kind,
      entity,
      previous,
      payload.actor.id,
      fact.content.type,
      payload.tombstone,
    );
    validateVitalsCorrection(entity, previous, fact.content.type, payload.reason);
    validateArchiveGovernance(entity, payload.actor, previous, fact.content.type);
    validateDocumentApproval(
      payload.kind,
      entity,
      payload.actor,
      previous,
      fact.content.type,
      payload.reason,
      payload.tombstone,
    );
    if ("id" in entity && entity.id !== payload.entityId)
      throw new ClinicalFactError("invalid-fact");
    if (
      "patientId" in entity &&
      entity.patientId !== null &&
      patientLink === "fixed" &&
      entity.patientId !== fact.header.scopeId
    )
      throw new ClinicalFactError("patient-link");
    if (payload.tombstone && !allowsTombstone) throw new ClinicalFactError("invalid-fact");
    if (previous) {
      if (
        previous.kind !== payload.kind ||
        previous.entityId !== payload.entityId ||
        previous.streamId !== fact.header.streamId ||
        previous.scopeId !== fact.header.scopeId ||
        fact.header.streamSeq !== previous.revision.version + 1 ||
        payload.supersedes?.factId !== previous.revision.factId ||
        payload.supersedes.head !== previous.revision.head ||
        payload.supersedes.version !== previous.revision.version
      )
        throw new ClinicalFactError("conflict");
      if (
        patientLink === "fixed" &&
        "patientId" in entity &&
        "patientId" in previous.entity &&
        entity.patientId !== previous.entity.patientId
      )
        throw new ClinicalFactError("patient-link");
    } else if (payload.supersedes !== null || fact.header.streamSeq !== 1 || payload.tombstone)
      throw new ClinicalFactError("invalid-fact");
    const revision = Schema.decodeUnknownSync(NativeRevisionSchema)({
      factId: fact.header.factId,
      head: fact.contentHash,
      version: fact.header.streamSeq,
    });
    return {
      kind: payload.kind,
      entityId: payload.entityId,
      entity,
      actor: payload.actor,
      streamId: fact.header.streamId,
      scopeId: fact.header.scopeId,
      revision,
      recordedAt: fact.content.recordedAt,
      reason: payload.reason,
      deleted: payload.tombstone,
      lastType: fact.content.type,
    };
  } catch (error) {
    if (error instanceof ClinicalFactError) throw error;
    throw new ClinicalFactError("invalid-fact");
  }
}
export function clinicalRecordJson(record: ClinicalRecord): JsonValue {
  return Schema.decodeUnknownSync(jsonValueSchema)(record);
}
export function readClinicalRecordPayload(value: unknown) {
  const payload = Schema.decodeUnknownSync(Payload, { onExcessProperty: "error" })(value);
  return { ...payload, entity: parseClinicalEntity(payload.kind, payload.entity) };
}

const equivalentEncounterDocument = Schema.toEquivalence(encounterDocumentSchema);

function validateDocumentApproval(
  kind: ClinicalRecordKind,
  entity: ClinicalEntity,
  actor: NativeActor,
  previous: ClinicalRecord | null,
  type: string,
  reason: string,
  tombstone: boolean,
): void {
  if (kind === "documentDelivery") return;
  if ("sourceHead" in entity && entity.sourceHead !== undefined)
    throw new ClinicalFactError("invalid-fact");
  if ("issue" in entity && entity.issue) {
    const issue = entity.issue;
    if (
      issue.reviewedByUserId !== actor.id ||
      issue.issuedAt !== entity.updatedAt ||
      issue.previousSourceHead !== previous?.revision.head ||
      (issue.identity.subject.kind === "patient" &&
        issue.identity.subject.patientId !== entity.patientId) ||
      (previous ? issue.operation === "create" : issue.operation !== "create")
    )
      throw new ClinicalFactError("invalid-fact");
  } else if (previous && "issue" in previous.entity && previous.entity.issue)
    throw new ClinicalFactError("invalid-fact");
  if (!type.startsWith("EncounterDocument")) return;
  const next = Schema.decodeUnknownSync(encounterDocumentSchema)(entity);
  const original = previous
    ? Schema.decodeUnknownSync(encounterDocumentSchema)(previous.entity)
    : null;
  const approval = next.certification;
  const prior = original?.certification;
  if (type === "EncounterDocumentCertified.v1" || type === "EncounterDocumentAmended.v1") {
    if (
      !original ||
      previous?.deleted ||
      tombstone ||
      !approval ||
      approval.approvedByUserId !== actor.id ||
      approval.approvedAt !== next.updatedAt ||
      approval.reason !== reason ||
      Date.parse(next.updatedAt) <= Date.parse(original.updatedAt) ||
      (type === "EncounterDocumentCertified.v1" ? prior !== undefined : !prior) ||
      approval.version !== (prior?.version ?? 0) + 1 ||
      (next.deliveredAt !== undefined && next.deliveredAt !== null)
    )
      throw new ClinicalFactError("invalid-fact");
    const { deliveredAt: _priorDeliveredAt, ...originalBase } = original;
    if (
      !equivalentEncounterDocument(
        {
          ...originalBase,
          title: next.title,
          kind: next.kind,
          contentJson: next.contentJson,
          renderedHtml: next.renderedHtml,
          updatedAt: next.updatedAt,
          certification: approval,
          ...(next.issue && { issue: next.issue }),
          ...(next.purpose && { purpose: next.purpose }),
          ...(next.deliveredAt === null && { deliveredAt: null }),
        },
        next,
      )
    )
      throw new ClinicalFactError("invalid-fact");
  } else if (approval || prior) throw new ClinicalFactError("invalid-fact");
}

const sameHistoryHead = Schema.toEquivalence(assistantHistoryHead);

function validateAssistantHistory(
  entity: ClinicalEntity<"assistantThread">,
  actorId: string,
  previous: ClinicalRecord | null,
  type: string,
  tombstone: boolean,
) {
  const next = entity.history;
  const prior = previous?.entity;
  const old = prior && "messages" in prior ? prior : null;
  if (!next && !old?.history && type !== "AssistantThreadTurnAppended.v1") return;
  if (
    !old ||
    !next ||
    entity.messages.length ||
    entity.ownerUserId !== actorId ||
    entity.ownerUserId !== old.ownerUserId ||
    entity.patientId !== old.patientId ||
    entity.consultationId !== old.consultationId ||
    entity.createdAt !== old.createdAt
  )
    throw new ClinicalFactError("invalid-fact");
  if (type === "AssistantThreadTurnAppended.v1") {
    if (
      previous?.deleted ||
      tombstone ||
      next.blobId === old.history?.blobId ||
      next.previousBlobId !== (old.history?.blobId ?? null) ||
      next.count !== (old.history?.count ?? old.messages.length) + 2
    )
      throw new ClinicalFactError("invalid-fact");
  } else if (!old.history || !sameHistoryHead(old.history, next))
    throw new ClinicalFactError("invalid-fact");
}

const equivalentDocument = Schema.toEquivalence(patientDocumentSchema);
const equivalentGovernance = Schema.toEquivalence(AudioArchiveGovernance);

function validateArchiveGovernance(
  entity: ClinicalEntity,
  actor: NativeActor,
  previous: ClinicalRecord | null,
  eventType: string,
): void {
  if (!("documentType" in entity) || !("contentBase64" in entity)) return;
  // Preserve the original recording and signed consent. Only governance and
  // the revision timestamp may change; ordinary documents remain immutable.
  const governance = entity.archiveGovernance;
  if (!previous) {
    if (entity.historicalExternalPdf) {
      const meta = entity.historicalExternalPdf;
      if (
        eventType !== "PatientDocumentHistoricalImported.v1" ||
        entity.signedPdf ||
        entity.audioArchive ||
        governance ||
        entity.documentType !== "pdf" ||
        entity.mimeType !== "application/pdf" ||
        entity.contentBase64 !== "" ||
        entity.createdByUserId !== actor.id ||
        meta.importedByUserId !== actor.id ||
        meta.verificationStatus !== "pending_external_verification" ||
        meta.supersededBy !== undefined ||
        (meta.reassociatedFrom !== undefined &&
          (meta.reassociatedFrom.fromPatientId === entity.patientId ||
            meta.reassociatedFrom.reassociatedByUserId !== actor.id))
      )
        throw new ClinicalFactError("invalid-fact");
      return;
    }
    if (
      entity.signedPdf &&
      (entity.documentType !== "pdf" ||
        entity.mimeType !== "application/pdf" ||
        entity.signedPdf.signerUserId !== actor.id ||
        entity.createdByUserId !== actor.id ||
        (entity.signedPdf.sourceKind === "consultation" &&
          (entity.consultationId !== entity.signedPdf.sourceId ||
            entity.signedPdf.provider === "serpro")) ||
        Boolean(entity.signedPdf.previousSignedPdfSha256) !==
          Boolean(entity.signedPdf.previousSourceHead) ||
        (entity.signedPdf.previousSignedPdfSha256 !== undefined &&
          (entity.signedPdf.sourceKind !== "consultation" ||
            entity.signedPdf.previousSourceHead === entity.signedPdf.sourceHead ||
            entity.signedPdf.previousSignedPdfSha256 === entity.signedPdf.sha256)))
    )
      throw new ClinicalFactError("invalid-fact");
    if (
      eventType !== "PatientDocumentArchived.v1" ||
      (entity.documentType === "consultation_audio"
        ? !entity.audioArchive ||
          !governance ||
          !equivalentGovernance(governance, {
            retention: entity.audioArchive.retention,
            legalHold: null,
          })
        : Boolean(entity.audioArchive || governance))
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  const original = previous.entity;
  if (
    eventType === "PatientDocumentHistoricalReassociated.v1" &&
    "documentType" in original &&
    "contentBase64" in original
  ) {
    const oldMeta = original.historicalExternalPdf;
    const nextMeta = entity.historicalExternalPdf;
    if (
      !oldMeta ||
      oldMeta.supersededBy !== undefined ||
      !nextMeta ||
      !nextMeta.supersededBy ||
      nextMeta.supersededBy.toPatientId === entity.patientId ||
      nextMeta.supersededBy.documentId === entity.id ||
      nextMeta.supersededBy.reassociatedByUserId !== actor.id ||
      nextMeta.supersededBy.reassociatedAt !== entity.updatedAt ||
      Date.parse(entity.updatedAt) <= Date.parse(original.updatedAt) ||
      !equivalentDocument(
        {
          ...original,
          historicalExternalPdf: { ...oldMeta, supersededBy: nextMeta.supersededBy },
          updatedAt: entity.updatedAt,
        },
        entity,
      )
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  if (
    !("contentBase64" in original) ||
    !("documentType" in original) ||
    original.documentType !== "consultation_audio" ||
    !original.archiveGovernance ||
    !governance ||
    !equivalentDocument(
      { ...original, archiveGovernance: governance, updatedAt: entity.updatedAt },
      entity,
    ) ||
    Date.parse(entity.updatedAt) <= Date.parse(original.updatedAt)
  )
    throw new ClinicalFactError("invalid-fact");
  const old = original.archiveGovernance;
  if (eventType === "PatientDocumentRetentionReviewed.v1") {
    if (!equivalentGovernance({ ...old, retention: governance.retention }, governance))
      throw new ClinicalFactError("invalid-fact");
  } else if (eventType === "PatientDocumentLegalHoldPlaced.v1") {
    if (
      old.legalHold ||
      !governance.legalHold ||
      governance.legalHold.placedByUserId !== actor.id ||
      governance.legalHold.placedAt !== entity.updatedAt ||
      !equivalentGovernance({ ...old, legalHold: governance.legalHold }, governance)
    )
      throw new ClinicalFactError("invalid-fact");
  } else if (eventType === "PatientDocumentLegalHoldReleased.v1") {
    if (
      !old.legalHold ||
      governance.legalHold ||
      !equivalentGovernance({ ...old, legalHold: null }, governance)
    )
      throw new ClinicalFactError("invalid-fact");
  } else throw new ClinicalFactError("invalid-fact");
}

// Older facts replay unchanged. A correction cannot move or re-date the original record.
function validateVitalsCorrection(
  entity: ClinicalEntity,
  previous: ClinicalRecord | null,
  type: string,
  reason: string,
) {
  if (type !== "VitalSignsCorrected.v1") return;
  if (
    previous?.kind !== "vitalSigns" ||
    !("takenAt" in previous.entity) ||
    !("takenAt" in entity) ||
    entity.id !== previous.entity.id ||
    entity.patientId !== previous.entity.patientId ||
    entity.consultationId !== previous.entity.consultationId ||
    entity.createdAt !== previous.entity.createdAt ||
    reason.trim().length < 5
  )
    throw new ClinicalFactError("invalid-fact");
}

function validateLongitudinalRecord(
  entity: ClinicalEntity,
  entityId: string,
  actor: NativeActor,
  previous: ClinicalRecord | null,
  eventType: string | undefined,
): void {
  if (!("factType" in entity)) return;
  if (entity.factType === "accepted_score") {
    if (
      !roleHasPermission(actor.role, "clinical:write") ||
      entity.acceptedByClinicianId !== actor.id
    )
      throw new ClinicalFactError("forbidden");
    if (previous || entity.scoreId !== entityId) throw new ClinicalFactError("invalid-fact");
    if (validateAcceptedScoreCoherence(entity) !== null)
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  if (entity.turnId !== entityId) throw new ClinicalFactError("invalid-fact");
  if (!previous) {
    if (
      entity.diarizationReconciled ||
      (entity.segment && entity.speaker !== "unknown") ||
      (eventType !== undefined && eventType !== "TranscriptFinal.v1")
    )
      throw new ClinicalFactError("invalid-fact");
    validateNewTranscript(entity);
    return;
  }
  const original = previous.entity;
  if (!("factType" in original) || original.factType !== "transcript_final")
    throw new ClinicalFactError("conflict");
  if (eventType === "TranscriptRefined.v1") {
    if (
      original.uncertainties !== undefined ||
      entity.uncertainties === undefined ||
      !original.segment ||
      !entity.segment ||
      entity.segment.revision <= original.segment.revision ||
      !equivalentTurn(
        {
          ...original,
          text: entity.text,
          uncertainties: entity.uncertainties,
          segment: { ...original.segment, revision: entity.segment.revision },
        },
        entity,
      )
    )
      throw new ClinicalFactError("conflict");
    validateNewTranscript(entity);
    return;
  }
  if (eventType === "TranscriptReviewed.v1") {
    validateTranscriptReview(original, entity);
    return;
  }
  if (eventType !== undefined && eventType !== "TranscriptDiarizationReconciled.v1")
    throw new ClinicalFactError("invalid-fact");
  if (
    !equivalentTurn({ ...original, speaker: entity.speaker, diarizationReconciled: true }, entity)
  )
    throw new ClinicalFactError("conflict");
}

export function prepareAcceptedScoreFact(
  actor: NativeActor,
  score: AcceptedScoreFact,
  requestId: string,
) {
  return prepareClinicalRecord(actor, {
    kind: "acceptedScore",
    entityId: score.scoreId,
    entity: parseClinicalEntity("acceptedScore", score),
    requestId,
    previous: null,
    reason: "Escore aceito pelo profissional",
    intent: null,
  });
}

export function prepareTranscriptFinal(
  actor: NativeActor,
  turn: TranscriptFinal,
  requestId: string,
  previous: ClinicalRecord<"transcriptFinal"> | null = null,
) {
  return prepareClinicalRecord(actor, {
    kind: "transcriptFinal",
    entityId: turn.turnId,
    entity: parseClinicalEntity("transcriptFinal", turn),
    requestId,
    previous,
    reason: previous ? "Identificação do falante reconciliada" : "Turno de transcrição finalizado",
    intent: null,
  });
}

export function prepareTranscriptReview(
  actor: NativeActor,
  previous: ClinicalRecord<"transcriptFinal">,
  changes: readonly TranscriptReviewChange[],
  requestId: string,
) {
  return prepareClinicalRecord(actor, {
    kind: "transcriptFinal",
    entityId: previous.entity.turnId,
    entity: reviewedTranscript(previous.entity, changes),
    requestId,
    previous,
    type: "TranscriptReviewed.v1",
    reason: "Revisão de incertezas da transcrição",
    intent: null,
  });
}

function invalidExamFact(): never {
  throw new ClinicalFactError("invalid-fact");
}
function validateExamTracking(
  entity: ClinicalEntity,
  previous: ClinicalRecord | null,
  actor: string,
  type: string,
) {
  if (!("issuedSourceHead" in entity && "receipt" in entity)) return;
  const refs = entity.evidence;
  if (
    new Set(refs.map((e) => e.kind + ":" + e.id)).size !== refs.length ||
    (entity.receipt === "awaiting") !== (refs.length === 0)
  )
    invalidExamFact();
  if (!previous) {
    if (
      type !== "ExamOrderItemStarted.v1" ||
      entity.review ||
      entity.cancellation ||
      refs.length ||
      entity.createdByUserId !== actor ||
      entity.createdAt !== entity.updatedAt
    )
      invalidExamFact();
  } else {
    const p = previous.entity;
    if (!("issuedSourceHead" in p && "receipt" in p) || type !== "ExamOrderItemUpdated.v1")
      throw new ClinicalFactError("invalid-fact");
    if (
      p.cancellation ||
      p.id !== entity.id ||
      p.orderId !== entity.orderId ||
      p.issuedSourceHead !== entity.issuedSourceHead ||
      p.occurrence !== entity.occurrence ||
      p.label !== entity.label ||
      p.patientId !== entity.patientId ||
      p.consultationId !== entity.consultationId ||
      p.createdByUserId !== entity.createdByUserId ||
      p.createdAt !== entity.createdAt ||
      Date.parse(entity.updatedAt) <= Date.parse(p.updatedAt)
    )
      invalidExamFact();
    if (
      entity.cancellation &&
      (entity.cancellation.byUserId !== actor || entity.cancellation.at !== entity.updatedAt)
    )
      invalidExamFact();
    if (
      entity.review &&
      (!p.review ||
        !Schema.toEquivalence(examOrderItemSchema.fields.review)(entity.review, p.review)) &&
      (entity.review.reviewedByUserId !== actor || entity.review.reviewedAt !== entity.updatedAt)
    )
      invalidExamFact();
  }
  if (
    entity.review &&
    (entity.review.receipt !== entity.receipt ||
      entity.receipt === "awaiting" ||
      (entity.review.completed && entity.receipt !== "complete") ||
      entity.review.resultHeads.length !== refs.length ||
      entity.review.resultHeads.some(
        (r, i) =>
          r.id !== refs[i]?.id || r.sourceHead !== refs[i]?.sourceHead || r.kind !== refs[i]?.kind,
      ))
  )
    invalidExamFact();
}

function validateScribeRecord(
  kind: ClinicalRecordKind,
  entity: ClinicalEntity,
  previous: ClinicalRecord | null,
  actor: string,
  event: string,
) {
  if (kind === "scribeGeneration") {
    if (
      previous ||
      !("claimOrigins" in entity) ||
      entity.claimCount !== entity.claimOrigins.length ||
      new Set(entity.claimOrigins).size !== entity.claimCount ||
      (entity.generation === "sources" && entity.configuredModel !== null) ||
      entity.actorId !== actor ||
      event !== "ScribeGenerated.v1"
    )
      throw new ClinicalFactError("invalid-fact");
  }
  if (kind !== "scribeDecision") return;
  if (
    !("sessionBinding" in entity) ||
    !("items" in entity) ||
    !("evidenceDigest" in entity) ||
    entity.actorId !== actor
  )
    throw new ClinicalFactError("invalid-fact");
  const insertion = entity.items.some((i) => i.insertion !== null);
  if (
    new Set(entity.items.map((i) => i.claimId)).size !== entity.items.length ||
    entity.items.some(
      (i) =>
        (i.action === "reject") !== (i.insertion === null) ||
        (i.action !== "reject" && (i.support !== "supported" || !i.evidence.length)) ||
        (i.action === "accept" && i.insertion?.digest !== i.proposedDigest),
    )
  )
    throw new ClinicalFactError("invalid-fact");
  if (!previous) {
    if (
      event !== "ScribeDecisionReviewed.v1" ||
      entity.recordedRevision ||
      entity.recordedSnapshotDigest ||
      entity.status !== (insertion ? "draft_only" : "reviewed_only")
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  if (
    event !== "ScribeDecisionRecorded.v1" ||
    !insertion ||
    !entity.recordingRoom ||
    !entity.recordedRevision ||
    !entity.recordedSnapshotDigest ||
    entity.status !== "recorded" ||
    !("sessionBinding" in previous.entity) ||
    !("items" in previous.entity) ||
    !("evidenceDigest" in previous.entity) ||
    previous.entity.status !== "draft_only"
  )
    throw new ClinicalFactError("invalid-fact");
  const { recordedRevision: _revision, recordedSnapshotDigest: _snapshot, ...fields } = entity;
  if (
    !Schema.toEquivalence(clinicalRecordDefinitions.scribeDecision.schema)(
      { ...fields, status: "draft_only" },
      previous.entity,
    )
  )
    throw new ClinicalFactError("invalid-fact");
}

const equivalentDeliveryRecord = Schema.toEquivalence(documentDeliveryRecordSchema);

function validateDocumentDelivery(
  kind: ClinicalRecordKind,
  entity: ClinicalEntity,
  previous: ClinicalRecord | null,
  actor: NativeActor,
  eventType: string,
  tombstone: boolean,
): void {
  if (kind !== "documentDelivery") return;
  if (tombstone || !("issueReviewDigest" in entity) || !("confirmedAt" in entity))
    throw new ClinicalFactError("invalid-fact");
  if (!previous) {
    if (
      eventType !== "DocumentDeliveryConfirmed.v1" ||
      entity.status !== "confirmed" ||
      entity.withdrawal !== null ||
      entity.confirmedByUserId !== actor.id ||
      entity.confirmedByName !== actor.name ||
      entity.confirmedAt !== entity.createdAt ||
      entity.confirmedAt !== entity.updatedAt
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  const prior = previous.entity;
  if (
    eventType !== "DocumentDeliveryWithdrawn.v1" ||
    previous.deleted ||
    !("issueReviewDigest" in prior) ||
    !("confirmedAt" in prior) ||
    prior.status !== "confirmed" ||
    entity.status !== "withdrawn" ||
    entity.withdrawal === null ||
    entity.withdrawal.withdrawnByUserId !== actor.id ||
    entity.withdrawal.withdrawnByName !== actor.name ||
    entity.withdrawal.withdrawnAt !== entity.updatedAt ||
    Date.parse(entity.updatedAt) <= Date.parse(prior.updatedAt) ||
    !equivalentDeliveryRecord(
      {
        ...prior,
        status: "withdrawn",
        withdrawal: entity.withdrawal,
        updatedAt: entity.updatedAt,
      },
      entity,
    )
  )
    throw new ClinicalFactError("invalid-fact");
}

function validateReturnRequest(
  kind: ClinicalRecordKind,
  entity: ClinicalEntity,
  previous: ClinicalRecord | null,
  actorId: string,
  eventType: string,
  tombstone: boolean,
): void {
  if (kind !== "returnRequest") return;
  if (tombstone || !("consultationSourceHead" in entity) || !("windowDays" in entity))
    throw new ClinicalFactError("invalid-fact");
  if (!previous) {
    if (
      eventType !== "ReturnRequestCreated.v1" ||
      entity.status !== "requested" ||
      entity.appointmentId !== null ||
      entity.cancelledAt !== null ||
      entity.cancelledByUserId !== null ||
      entity.cancellationReason !== null ||
      entity.createdByUserId !== actorId ||
      entity.createdAt !== entity.updatedAt
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  const prior = previous.entity;
  if (
    previous.deleted ||
    !("consultationSourceHead" in prior) ||
    !("windowDays" in prior) ||
    prior.id !== entity.id ||
    prior.patientId !== entity.patientId ||
    prior.consultationId !== entity.consultationId ||
    prior.consultationSourceHead !== entity.consultationSourceHead ||
    prior.createdByUserId !== entity.createdByUserId ||
    prior.createdAt !== entity.createdAt ||
    Date.parse(entity.updatedAt) <= Date.parse(prior.updatedAt)
  )
    throw new ClinicalFactError("invalid-fact");
  if (eventType === "ReturnRequestUpdated.v1") {
    if (
      prior.status === "cancelled" ||
      prior.status === "completed" ||
      entity.status !== prior.status ||
      entity.appointmentId !== prior.appointmentId ||
      entity.cancelledAt !== null ||
      entity.cancelledByUserId !== null ||
      entity.cancellationReason !== null
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  if (eventType === "ReturnRequestScheduled.v1") {
    if (
      prior.status === "cancelled" ||
      prior.status === "completed" ||
      entity.status !== "scheduled" ||
      entity.appointmentId === null ||
      entity.cancelledAt !== null ||
      entity.cancelledByUserId !== null ||
      entity.cancellationReason !== null
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  if (eventType === "ReturnRequestCancelled.v1") {
    if (
      prior.status === "cancelled" ||
      prior.status === "completed" ||
      entity.status !== "cancelled" ||
      entity.cancelledAt !== entity.updatedAt ||
      entity.cancelledByUserId !== actorId ||
      !entity.cancellationReason ||
      entity.appointmentId !== prior.appointmentId
    )
      throw new ClinicalFactError("invalid-fact");
    return;
  }
  throw new ClinicalFactError("invalid-fact");
}
