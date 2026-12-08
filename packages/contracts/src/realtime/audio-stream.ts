import { Schema, Struct } from "effect";
import { Fraction, NonNegativeNumber } from "../primitives/clinical-units";
import { AudioStreamId, BlobId, EncounterId, PatientId, TranscriptTurnId } from "../primitives/ids";
import { isoDateTimeSchema } from "../shared";
import { AudioArchiveRequest } from "../clinical/patient-document";
import { AcousticUncertainty } from "./acoustic-review";

export * from "./acoustic-review";

export const AudioStreamConfig = Schema.Struct({
  sampleRateHz: Schema.Literal(16000),
  channels: Schema.Literal(1),
  encoding: Schema.Literal("pcm_s16le"),
  frameDurationMs: Schema.Int.check(Schema.isBetween({ minimum: 250, maximum: 500 })),
  ttlSeconds: Schema.Int.check(Schema.isGreaterThan(0)),
  archive: Schema.optionalKey(AudioArchiveRequest),
  execution: Schema.optionalKey(Schema.Literal("device")),
});
export type AudioStreamConfig = Schema.Schema.Type<typeof AudioStreamConfig>;
export const audioStartTimeoutMs = 240_000;
export const audioFinalizationTimeoutMs = 180_000;

export const TranscriptSpeaker = Schema.Literals([
  "clinician",
  "patient",
  "companion",
  "other",
  "unknown",
]);
export type TranscriptSpeaker = Schema.Schema.Type<typeof TranscriptSpeaker>;

const segmentId = Schema.NonEmptyString.check(Schema.isMaxLength(96));
export const TranscriptSegment = Schema.Struct({
  id: segmentId,
  speakerId: segmentId,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type TranscriptSegment = Schema.Schema.Type<typeof TranscriptSegment>;

const timestampMs = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const transcriptFields = {
  streamId: AudioStreamId,
  encounterId: EncounterId,
  patientId: PatientId,
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  text: Schema.String,
  speaker: TranscriptSpeaker,
  segment: Schema.optionalKey(TranscriptSegment),
  startedAtMs: timestampMs,
};

export const TranscriptInterim = Schema.Struct({
  kind: Schema.Literal("interim"),
  ...transcriptFields,
  updatedAtMs: timestampMs,
}).check(Schema.makeFilter(({ startedAtMs, updatedAtMs }) => updatedAtMs >= startedAtMs));
export type TranscriptInterim = Schema.Schema.Type<typeof TranscriptInterim>;

const uncertainties = Schema.Array(AcousticUncertainty).check(
  Schema.makeFilter((items) => new Set(items.map(({ id }) => id)).size === items.length),
);

const refinedFields = {
  kind: Schema.Literal("refined"),
  speakerId: segmentId,
  segmentId,
  revision: TranscriptSegment.fields.revision,
  text: Schema.String,
  startedAtMs: timestampMs,
  endedAtMs: timestampMs,
  uncertainties,
  refinementMeta: Schema.optionalKey(
    Schema.Struct({
      beamSize: Schema.Int.check(Schema.isGreaterThan(0)),
      latencyMs: NonNegativeNumber,
      fallbackUsed: Schema.optionalKey(Schema.Boolean),
    }),
  ),
};

function validSpans(turn: {
  readonly text: string;
  readonly startedAtMs: number;
  readonly endedAtMs: number;
  readonly uncertainties?: readonly AcousticUncertainty[];
}) {
  if (turn.endedAtMs < turn.startedAtMs) return false;
  if (!turn.uncertainties?.length) return true;
  const chars = Array.from(turn.text);
  return turn.uncertainties.every(
    ({ startMs, endMs, startChar, endChar, surfaceText }) =>
      startMs >= turn.startedAtMs &&
      endMs <= turn.endedAtMs &&
      (startChar === undefined ||
        (endChar !== undefined &&
          endChar <= chars.length &&
          chars.slice(startChar, endChar).join("") === surfaceText)),
  );
}

export const RefinedSegment = Schema.Struct(refinedFields).check(Schema.makeFilter(validSpans));
export type RefinedSegment = typeof RefinedSegment.Type;

export const TranscriptFinalPayload = Schema.Struct({
  ...transcriptFields,
  turnId: TranscriptTurnId,
  endedAtMs: timestampMs,
  confidence: Schema.optional(Fraction),
  diarizationReconciled: Schema.Boolean,
  recognition: Schema.optionalKey(Schema.Literal("device")),
  audioBlobId: Schema.optional(BlobId),
  recordedAt: isoDateTimeSchema,
  uncertainties: Schema.optionalKey(uncertainties),
}).check(Schema.makeFilter(validSpans));
export const TranscriptFinal = TranscriptFinalPayload.mapFields(
  Struct.assign({ kind: Schema.Literal("final") }),
  { unsafePreserveChecks: true },
);
export type TranscriptFinal = Schema.Schema.Type<typeof TranscriptFinal>;

export const TranscriptRefined = Schema.Struct({
  ...TranscriptFinalPayload.fields,
  ...refinedFields,
}).check(
  Schema.makeFilter(validSpans),
  Schema.makeFilter(
    ({ segment, segmentId: id, speakerId, revision }) =>
      segment === undefined ||
      (segment.id === id && segment.speakerId === speakerId && segment.revision === revision),
  ),
);
export type TranscriptRefined = typeof TranscriptRefined.Type;

export const LiveTranscriptEvent = Schema.Union([
  TranscriptInterim,
  TranscriptFinal,
  TranscriptRefined,
]);
export type LiveTranscriptEvent = Schema.Schema.Type<typeof LiveTranscriptEvent>;
