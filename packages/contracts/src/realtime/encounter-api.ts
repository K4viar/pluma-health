import { Struct, Schema } from "effect";
import { vitalSignsViewSchema } from "../clinical/clinical-summary";
import { consultationAiPreferenceSchema } from "../clinical/encounter";
import { patientSafetyEntrySchema } from "../clinical/safety";
import { AcceptedScoreFact } from "../medcalc/accepted-score";
import { ComputableScoreCard } from "../medcalc/extraction";
import { OcrLabSource } from "../ai/ocr";
import { LabValue, LabMeasuredAt } from "../clinical/lab-measurement";
import { TranscriptFinalPayload, TranscriptSpeaker } from "./audio-stream";
import { prescriptionSchema, prescriptionWarningOverrideSchema } from "../clinical/prescription";
import { NativeRevisionSchema } from "../native-patient";
import { ProposalId } from "../primitives/ids";
import { UuidString, ActorIdString, DateTimeString } from "../schema";

export const encounterProposalGenerationSeconds = 15 * 60;
export const encounterProposalTimeoutSeconds = encounterProposalGenerationSeconds + 15;

export const EncounterProposalInput = Schema.Struct({});
export const ScoreProposalInput = Schema.Struct({
  calculatorId: Schema.optional(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(150)),
  ),
});
export const ScribeProposalInput = Schema.Struct({
  templateId: Schema.optional(UuidString),
  templateSections: Schema.optional(
    Schema.Array(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120))).check(
      Schema.isMaxLength(20),
    ),
  ),
});
export const RecalculateReviewedScoreInput = Schema.Struct({ proposalId: ProposalId });
export const ApproveScoreInput = Schema.Struct({
  ...RecalculateReviewedScoreInput.fields,
  fields: Schema.optional(ComputableScoreCard.fields.fields),
});
export const ApprovePrescriptionInput = Schema.Struct({
  proposalId: ProposalId,
  selectedMedications: Schema.optional(
    Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
  ),
  quantities: Schema.optional(
    Schema.Array(Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120))),
  ),
  warningOverride: Schema.optional(prescriptionWarningOverrideSchema),
});
export const ApprovedPrescription = prescriptionSchema;
export const CommitYjsInput = Schema.Struct({
  expectedUpdatedAt: DateTimeString,
  scribeReceiptIds: Schema.optionalKey(Schema.Array(UuidString).check(Schema.isMaxLength(32))),
});
export const EncounterCaptureSession = Schema.Struct({
  token: Schema.String,
  expiresAt: DateTimeString,
  websocketPath: Schema.String,
});

export const ActiveEncounterDeviceKind = Schema.Literals(["desktop", "mobile"]);
export type ActiveEncounterDeviceKind = Schema.Schema.Type<typeof ActiveEncounterDeviceKind>;

export const ActiveEncounterSummary = Schema.Struct({
  encounterId: UuidString,
  patientId: UuidString,
  patientName: Schema.NonEmptyString,
  patientBirthDate: Schema.optional(Schema.NullOr(Schema.String)),
  patientDocumentId: Schema.optional(Schema.NullOr(Schema.String)),
  aiPreference: Schema.optional(consultationAiPreferenceSchema),
  encounterTitle: Schema.String,
  modality: Schema.Literals(["in_person", "telemedicine"]),
  startedAt: DateTimeString,
  updatedAt: DateTimeString,
});
export type ActiveEncounterSummary = Schema.Schema.Type<typeof ActiveEncounterSummary>;

export const FocusedEncounterSummary = ActiveEncounterSummary.pipe(
  Schema.fieldsAssign({
    sourceDevice: ActiveEncounterDeviceKind,
    focusedAt: DateTimeString,
  }),
);
export type FocusedEncounterSummary = Schema.Schema.Type<typeof FocusedEncounterSummary>;

export const ActiveMicrophonePhase = Schema.Literals(["starting", "recording", "stopping"]);
export type ActiveMicrophonePhase = Schema.Schema.Type<typeof ActiveMicrophonePhase>;

export const ActiveMicrophoneSummary = Schema.Struct({
  encounterId: UuidString,
  patientId: UuidString,
  patientName: Schema.NonEmptyString,
  connectedMicrophones: Schema.Int,
  recording: Schema.Boolean,
  recordingPhase: Schema.NullOr(ActiveMicrophonePhase),
  recorderDevice: Schema.NullOr(ActiveEncounterDeviceKind),
});
export type ActiveMicrophoneSummary = Schema.Schema.Type<typeof ActiveMicrophoneSummary>;

export const ActiveEncounterState = Schema.Struct({
  focused: Schema.NullOr(FocusedEncounterSummary),
  inProgress: Schema.Array(ActiveEncounterSummary),
  microphone: Schema.optional(Schema.NullOr(ActiveMicrophoneSummary)),
});
export type ActiveEncounterState = Schema.Schema.Type<typeof ActiveEncounterState>;

const focusClientId = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128));
export const SetActiveEncounterInput = Schema.Struct({
  encounterId: UuidString,
  deviceKind: ActiveEncounterDeviceKind,
  clientId: focusClientId,
});
export type SetActiveEncounterInput = Schema.Schema.Type<typeof SetActiveEncounterInput>;

export const ClearActiveEncounterInput = Schema.Struct({
  clientId: focusClientId,
  encounterId: Schema.optional(UuidString),
});
export type ClearActiveEncounterInput = Schema.Schema.Type<typeof ClearActiveEncounterInput>;

export const AcceptedEncounterScore = AcceptedScoreFact.pipe(
  Schema.fieldsAssign({
    patientId: AcceptedScoreFact.fields.patientId.check(Schema.makeFilter(Schema.is(UuidString))),
    encounterId: AcceptedScoreFact.fields.encounterId.check(
      Schema.makeFilter(Schema.is(UuidString)),
    ),
    scoreId: UuidString,
    inputs: Schema.Record(Schema.NonEmptyString, AcceptedScoreFact.fields.inputs.value),
    acceptedByClinicianId: AcceptedScoreFact.fields.acceptedByClinicianId.check(
      Schema.makeFilter(Schema.is(ActorIdString)),
    ),
  }),
);
export type AcceptedEncounterScore = typeof AcceptedEncounterScore.Type;

export const EncounterTranscript = TranscriptFinalPayload.mapFields(
  Struct.assign({
    patientId: TranscriptFinalPayload.fields.patientId.check(
      Schema.makeFilter(Schema.is(UuidString)),
    ),
    encounterId: TranscriptFinalPayload.fields.encounterId.check(
      Schema.makeFilter(Schema.is(UuidString)),
    ),
    factType: Schema.Literal("transcript_final"),
    turnId: TranscriptFinalPayload.fields.turnId.check(Schema.makeFilter(Schema.is(UuidString))),
  }),
  { unsafePreserveChecks: true },
).check(
  Schema.makeFilter(({ text, segment, uncertainties }) =>
    uncertainties === undefined ? text.length > 0 : segment !== undefined,
  ),
);
export type EncounterTranscript = typeof EncounterTranscript.Type;

export const EncounterLabResult = Schema.Struct({
  id: UuidString,
  patientId: UuidString,
  consultationId: Schema.NullOr(UuidString),
  analyte: Schema.NonEmptyString,
  value: LabValue,
  unit: Schema.NullOr(Schema.NonEmptyString),
  measuredAt: LabMeasuredAt,
  ocrSource: Schema.optional(OcrLabSource),
});

const pendingLabConflict = Schema.Struct({
  analytes: Schema.Array(Schema.NonEmptyString),
  alternativeHeads: Schema.Array(NativeRevisionSchema.fields.head),
});
export const VersionedEncounterLabResult = EncounterLabResult.pipe(
  Schema.fieldsAssign({
    revision: NativeRevisionSchema.fields.version,
    sourceHead: Schema.optionalKey(NativeRevisionSchema.fields.head),
    pendingConflict: Schema.optionalKey(pendingLabConflict),
  }),
);

export const CreateLabResultInput = Schema.Struct({
  requestId: Schema.optional(UuidString),
  consultationId: Schema.optional(Schema.NullOr(UuidString)),
  analyte: Schema.NonEmptyString,
  value: LabValue,
  unit: Schema.NullOr(Schema.NonEmptyString),
  measuredAt: Schema.optional(LabMeasuredAt),
});

export const CorrectLabResultInput = Schema.Struct({
  requestId: Schema.optional(UuidString),
  expectedRevision: NativeRevisionSchema.fields.version,
  expectedSourceHead: Schema.optionalKey(NativeRevisionSchema.fields.head),
  analyte: Schema.optional(Schema.NonEmptyString),
  value: Schema.optional(LabValue),
  unit: Schema.optional(Schema.NullOr(Schema.NonEmptyString)),
  measuredAt: Schema.optional(LabMeasuredAt),
  reason: Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500)),
}).check(
  Schema.makeFilter((value) =>
    value.analyte !== undefined ||
    value.value !== undefined ||
    value.unit !== undefined ||
    value.measuredAt !== undefined
      ? true
      : "Informe ao menos um campo do exame laboratorial para corrigir.",
  ),
);

export const UpdateTranscriptSpeakerInput = Schema.Struct({ speaker: TranscriptSpeaker });

const reviewTimeMs = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const ResolveAcousticUncertaintyInput = Schema.Union([
  Schema.Struct({ status: Schema.Literals(["confirmed_original", "dismissed"]), reviewTimeMs }),
  Schema.Struct({
    status: Schema.Literals(["edited_manual", "replaced_with_alternative"]),
    chosenText: Schema.String.check(Schema.isMaxLength(8000)),
    reviewTimeMs,
  }),
]);
export type ResolveAcousticUncertaintyInput = typeof ResolveAcousticUncertaintyInput.Type;

export const PatientLongitudinalContext = Schema.Struct({
  labs: Schema.Array(VersionedEncounterLabResult),
  latestCreatinine: Schema.NullOr(VersionedEncounterLabResult),
  vitals: Schema.Array(vitalSignsViewSchema),
  activeAllergies: Schema.Array(patientSafetyEntrySchema),
  activeMedications: Schema.Array(patientSafetyEntrySchema),
  acceptedScores: Schema.Array(AcceptedEncounterScore),
});
export type PatientLongitudinalContext = typeof PatientLongitudinalContext.Type;
