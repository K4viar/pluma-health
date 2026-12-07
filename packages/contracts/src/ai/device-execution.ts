import { Schema } from "effect";
import { OcrUploadInput, OcrExtractionResult, ocrMaxBytes } from "./ocr";
import { PiiCategory } from "./deidentification";
import { UuidString } from "../schema";
import { RefinedSegment, TranscriptInterim, TranscriptFinal } from "../realtime/audio-stream";
const turnText = Schema.String.check(Schema.isMaxLength(8000));
export const DeviceTranscriptTurn = Schema.Union([
  Schema.Struct({
    kind: TranscriptInterim.fields.kind,
    speaker: TranscriptInterim.fields.speaker,
    segment: TranscriptInterim.fields.segment,
    startedAtMs: TranscriptInterim.fields.startedAtMs,
    updatedAtMs: TranscriptInterim.fields.updatedAtMs,
    text: turnText,
  }).check(Schema.makeFilter((turn) => turn.updatedAtMs >= turn.startedAtMs)),
  Schema.Struct({
    kind: TranscriptFinal.fields.kind,
    speaker: TranscriptFinal.fields.speaker,
    segment: TranscriptFinal.fields.segment,
    startedAtMs: TranscriptFinal.fields.startedAtMs,
    endedAtMs: TranscriptFinal.fields.endedAtMs,
    confidence: TranscriptFinal.fields.confidence,
    text: turnText,
  }).check(Schema.makeFilter((turn) => turn.endedAtMs >= turn.startedAtMs)),
  RefinedSegment.check(Schema.makeFilter((turn) => turn.text.length <= 8000)),
]);
export const DeviceTranscriptionRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("transcription_start"), sessionId: UuidString }),
  Schema.Struct({
    kind: Schema.Literal("transcription_frame"),
    sessionId: UuidString,
    sequence: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 28800 })),
    pcm: Schema.NonEmptyString.check(Schema.isMaxLength(21336)),
  }),
  Schema.Struct({ kind: Schema.Literal("transcription_poll"), sessionId: UuidString }),
  Schema.Struct({ kind: Schema.Literal("transcription_finish"), sessionId: UuidString }),
  Schema.Struct({ kind: Schema.Literal("transcription_cancel"), sessionId: UuidString }),
]);
const transcriptBatch = {
  turns: Schema.Array(DeviceTranscriptTurn).check(Schema.isMaxLength(128)),
};

const hint = Schema.String.check(Schema.isMaxLength(512));
const hints = Schema.Array(hint).check(Schema.isMaxLength(32));
const text = Schema.String.check(Schema.isMaxLength(32_000));
const texts = Schema.NonEmptyArray(text).check(Schema.isMaxLength(8));
export const DevicePiiContext = Schema.Struct({
  patientNames: Schema.optionalKey(hints),
  contactNames: Schema.optionalKey(hints),
  additionalPhones: Schema.optionalKey(hints),
  clinicianNames: Schema.optionalKey(hints),
  patientIdentifiers: Schema.optionalKey(
    Schema.Struct({
      patientId: Schema.optionalKey(hint),
      cpf: Schema.optionalKey(hint),
      cns: Schema.optionalKey(hint),
      cep: Schema.optionalKey(hint),
      birthDate: Schema.optionalKey(hint),
      address: Schema.optionalKey(hint),
      phone: Schema.optionalKey(hint),
      email: Schema.optionalKey(hint),
    }),
  ),
});
const questionKey = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u));
const instruction = Schema.NonEmptyString.check(Schema.isMaxLength(4000));
const boundedRecord = <V extends Schema.Constraint>(value: V) =>
  Schema.Record(questionKey, value).check(
    Schema.makeFilter((items) => Object.keys(items).length > 0 && Object.keys(items).length <= 32),
  );
export const DeviceDecisionQuestion = Schema.Union([
  Schema.Struct({ type: Schema.Literal("noul"), instructions: instruction }),
  Schema.Struct({
    type: Schema.Literal("choice"),
    instructions: instruction,
    criteria: boundedRecord(instruction),
  }),
  Schema.Struct({
    type: Schema.Literal("score"),
    instructions: instruction,
    criteria: Schema.NonEmptyArray(instruction).check(Schema.isMaxLength(32)),
  }),
]);
const probability = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
export const DeviceDecisionAnswer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("noul"), noul: probability }),
  Schema.Struct({
    type: Schema.Literal("choice"),
    choice: questionKey,
    confidence: Schema.optional(probability),
    probabilities: Schema.optional(boundedRecord(probability)),
  }),
  Schema.Struct({
    type: Schema.Literal("score"),
    score: Schema.Finite,
    confidence: Schema.optional(probability),
    probabilities: Schema.optional(boundedRecord(probability)),
  }),
]);
export const DeviceDecisionRequest = Schema.Struct({
  kind: Schema.Literal("decide"),
  state: text,
  questions: boundedRecord(DeviceDecisionQuestion),
});
export const DevicePiiRequest = Schema.Struct({
  kind: Schema.Literal("detect_pii"),
  texts,
  context: DevicePiiContext,
});
export const DevicePiiEntities = Schema.Array(
  Schema.Struct({
    text: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
    category: PiiCategory,
  }),
).check(Schema.isMaxLength(1024));
export const DeviceModelResource = Schema.Literals([
  "transcription",
  "ocr",
  "scores",
  "deidentification",
]);
export const DeviceResourceStatus = Schema.Struct({
  id: DeviceModelResource,
  installed: Schema.Boolean,
  enabled: Schema.Boolean,
  verified: Schema.Boolean,
  updateAvailable: Schema.Boolean,
  downloadBytes: Schema.Number,
  requiredFreeBytes: Schema.Number,
  job: Schema.NullOr(
    Schema.Struct({
      phase: Schema.Literals([
        "preparing",
        "downloading",
        "installing",
        "testing",
        "removing",
        "failed",
      ]),
      completedBytes: Schema.Number,
      totalBytes: Schema.Number,
    }),
  ),
});
const resourceList = Schema.Array(DeviceResourceStatus).check(Schema.isMaxLength(4));
export const DeviceResourceCommand = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("resources") }),
  Schema.Struct({
    kind: Schema.Literal("resource_operation"),
    id: DeviceModelResource,
    action: Schema.Literals(["install", "test", "update", "cancel"]),
  }),
  Schema.Struct({
    kind: Schema.Literal("resource_enable"),
    id: DeviceModelResource,
    enabled: Schema.Boolean,
  }),
]);
export const DeviceDelegatedRequest = Schema.Union([DeviceDecisionRequest, DevicePiiRequest]);
export const DeviceDelegatedOutput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("decide"), answers: boundedRecord(DeviceDecisionAnswer) }),
  Schema.Struct({ kind: Schema.Literal("detect_pii"), entities: DevicePiiEntities }),
]);
export const DeviceCapabilities = Schema.Struct({
  ocr: Schema.Boolean,
  deidentification: Schema.Boolean,
  transcription: Schema.Boolean,
  decision: Schema.Boolean,
  resources: Schema.Boolean,
});
export const DeviceExecutionRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("capabilities") }),
  Schema.Struct({ kind: Schema.Literal("ocr"), input: OcrUploadInput }),
  Schema.Struct({ kind: Schema.Literal("deidentify"), texts, context: DevicePiiContext }),
  DeviceTranscriptionRequest,
  DeviceDelegatedRequest,
  DeviceResourceCommand,
]);
export const DeviceExecutionOutput = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("capabilities"), capabilities: DeviceCapabilities }),
  Schema.Struct({ kind: Schema.Literal("ocr"), report: OcrExtractionResult }),
  Schema.Struct({ kind: Schema.Literal("deidentify"), texts }),
  Schema.Struct({ kind: Schema.Literal("transcription_start") }),
  Schema.Struct({ kind: Schema.Literal("transcription_frame"), ...transcriptBatch }),
  Schema.Struct({ kind: Schema.Literal("transcription_poll"), ...transcriptBatch }),
  Schema.Struct({ kind: Schema.Literal("transcription_finish"), ...transcriptBatch }),
  Schema.Struct({ kind: Schema.Literal("transcription_cancel") }),
  DeviceDelegatedOutput,
  Schema.Struct({ kind: Schema.Literal("resources"), resources: resourceList }),
  Schema.Struct({ kind: Schema.Literal("resource_operation"), resources: resourceList }),
  Schema.Struct({ kind: Schema.Literal("resource_enable"), resources: resourceList }),
]);
export const DeviceExecutionReply = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), result: DeviceExecutionOutput }),
  Schema.Struct({
    ok: Schema.Literal(false),
    code: Schema.Literals([
      "disabled",
      "busy",
      "invalid",
      "unavailable",
      "cancelled",
      "backpressure",
    ]),
  }),
]);
export const DeviceExecutionJob = Schema.Struct({
  id: UuidString,
  request: DeviceExecutionRequest,
});
export const deviceExecutionMaxInput = Math.ceil(ocrMaxBytes / 3) * 4 + 2 * 1024 * 1024;
export const deviceExecutionMaxOutput = 2 * 1024 * 1024;
export type DeviceExecutionRequest = typeof DeviceExecutionRequest.Type;
export type DeviceExecutionReply = typeof DeviceExecutionReply.Type;
export type DeviceCapabilities = typeof DeviceCapabilities.Type;
export interface DeviceExecutionBridge {
  readonly version: 3;
  status(): Promise<{ enabled: boolean; capabilities: DeviceCapabilities }>;
  enable(): Promise<{ enabled: boolean; capabilities: DeviceCapabilities }>;
  disable(): Promise<void>;
  execute(job: typeof DeviceExecutionJob.Type): Promise<DeviceExecutionReply>;
  cancel(id: string): Promise<void>;
}
