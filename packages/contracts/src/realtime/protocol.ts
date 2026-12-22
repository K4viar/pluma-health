import { Schema } from "effect";
import { ScribeDraftProposal } from "../ai/scribe";
import { ScoreProposalCard } from "../medcalc/extraction";
import { AudioStreamId, EncounterId, PatientId } from "../primitives/ids";
import { PrescriptionProposal } from "../rx/proposal";
import { UuidString, DateTimeString, NonEmptyString } from "../schema";
import { DeviceTranscriptTurn } from "../ai/device-execution";
import { AudioStreamConfig, LiveTranscriptEvent } from "./audio-stream";
import { YjsPresenceState, YjsSyncFrame } from "./yjs-sync";

export const protocolVersion = 1;

const version = Schema.Literal(protocolVersion);
const audioFrame = Schema.Struct({
  streamId: AudioStreamId,
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  pcm: Schema.Uint8Array,
});

const transcriptMessage = Schema.Struct({
  version,
  type: Schema.Literal("transcript"),
  payload: LiveTranscriptEvent,
});
const proposalMessage = Schema.Struct({
  version,
  type: Schema.Literal("proposal"),
  payload: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("scribe"), proposal: ScribeDraftProposal }),
    Schema.Struct({ kind: Schema.Literal("score"), proposal: ScoreProposalCard }),
    Schema.Struct({ kind: Schema.Literal("rx"), proposal: PrescriptionProposal }),
  ]),
});
const proposalGenerationMessage = Schema.Struct({
  version,
  type: Schema.Literal("proposal.generation"),
  payload: Schema.Struct({
    encounterId: EncounterId,
    patientId: PatientId,
    status: Schema.Literals([
      "generating",
      "ready",
      "empty",
      "partial",
      "failed",
      "unconfigured",
      "no_transcript",
      "transcription_failed",
    ]),
  }),
});

export const RealtimeEnvelope = Schema.Union([
  Schema.Struct({ version, type: Schema.Literal("audio"), payload: audioFrame }),
  Schema.Struct({ version, type: Schema.Literal("yjs"), payload: YjsSyncFrame }),
  Schema.Struct({ version, type: Schema.Literal("presence"), payload: YjsPresenceState }),
  transcriptMessage,
  proposalMessage,
  proposalGenerationMessage,
  Schema.Struct({
    version,
    type: Schema.Literal("error"),
    payload: Schema.Struct({ code: NonEmptyString, message: NonEmptyString }),
  }),
]);
export type RealtimeEnvelope = Schema.Schema.Type<typeof RealtimeEnvelope>;

export const EncounterClientRole = Schema.Literals(["workspace", "microphone"]);
export type EncounterClientRole = Schema.Schema.Type<typeof EncounterClientRole>;

export const EncounterRecordingPhase = Schema.Literals([
  "idle",
  "starting",
  "recording",
  "stopping",
]);
export type EncounterRecordingPhase = Schema.Schema.Type<typeof EncounterRecordingPhase>;

export const EncounterMicCommandAction = Schema.Literals(["start", "stop"]);
export type EncounterMicCommandAction = Schema.Schema.Type<typeof EncounterMicCommandAction>;

const version1 = { version: Schema.Literal(1) };
const sequence = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(0xffffffff),
);
const streamId = AudioStreamId.check(Schema.makeFilter((id) => Schema.is(UuidString)(id)));
const cursorOffset = Schema.String.check(Schema.isMaxLength(512));

export const EncounterMicCommandPayload = Schema.Struct({
  action: EncounterMicCommandAction,
  fromClientId: sequence,
  fromDeviceKind: Schema.Literals(["desktop", "mobile"]),
  targetClientId: Schema.optionalKey(sequence),
});
export type EncounterMicCommandPayload = Schema.Schema.Type<typeof EncounterMicCommandPayload>;

const audioLevelSchema = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const EncounterClientControl = Schema.Union([
  Schema.Struct({
    ...version1,
    type: Schema.Literal("join"),
    clientId: sequence,
    deviceKind: Schema.Literals(["desktop", "mobile"]),
    clientRole: Schema.optionalKey(EncounterClientRole),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("presence"),
    status: Schema.Literals(["active", "idle"]),
    cursor: Schema.NullOr(Schema.Struct({ anchor: cursorOffset, head: cursorOffset })),
    isRecordingAudio: Schema.Boolean,
    recordingPhase: Schema.optionalKey(EncounterRecordingPhase),
    recordingStartedAt: Schema.optionalKey(Schema.NullOr(DateTimeString)),
    audioLevel: Schema.optionalKey(Schema.NullOr(audioLevelSchema)),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("mic.command"),
    action: EncounterMicCommandAction,
    targetClientId: Schema.optionalKey(sequence),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("audio.start"),
    streamId,
    config: AudioStreamConfig,
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("audio.resume"),
    streamId,
    fromSequence: sequence,
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("audio.device-frame"),
    streamId,
    sequence,
    pcm: Schema.NonEmptyString.check(Schema.isMaxLength(21336)),
    turns: Schema.Array(DeviceTranscriptTurn).check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("audio.stop"),
    streamId,
    deviceIncomplete: Schema.optionalKey(Schema.Literal(true)),
    deviceTurns: Schema.optionalKey(
      Schema.Array(DeviceTranscriptTurn).check(Schema.isMaxLength(128)),
    ),
  }),
  Schema.Struct({ ...version1, type: Schema.Literal("audio.device-abort"), streamId }),
  Schema.Struct({ ...version1, type: Schema.Literal("ping") }),
]);

export const encounterBinaryKind = { syncStep1: 1, syncStep2: 2, yjsUpdate: 3, pcm: 4 } as const;

// A v1 server advertises its ordered PCM window on start/resume only. Absence means one frame.
export const pcmFlightWindow = 4;
const ack = Schema.Struct({
  maxInFlightFrames: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  streamId,
  lastAckedSequence: Schema.Int.check(Schema.isBetween({ minimum: -1, maximum: 0xffffffff })),
});
export const EncounterServerMessage = Schema.Union([
  Schema.Struct({ ...version1, type: Schema.Literal("ready"), captureOnly: Schema.Literal(false) }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("ready"),
    captureOnly: Schema.Literal(true),
    expiresAt: DateTimeString,
  }),
  Schema.Struct({ ...version1, type: Schema.Literal("pong") }),
  Schema.Struct({ ...version1, type: Schema.Literal("audio.ack"), payload: ack }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("audio.stopped"),
    payload: Schema.Struct({
      streamId,
      warning: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(400))),
    }),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("presence"),
    payload: YjsPresenceState.pipe(
      Schema.fieldsAssign(
        Schema.Struct({
          deviceKind: Schema.Literals(["desktop", "mobile"]),
          clientRole: Schema.optionalKey(EncounterClientRole),
          isRecordingAudio: Schema.Boolean,
          recordingPhase: Schema.optionalKey(EncounterRecordingPhase),
          recordingStartedAt: Schema.optionalKey(Schema.NullOr(DateTimeString)),
          audioLevel: Schema.optionalKey(Schema.NullOr(audioLevelSchema)),
          cursor: Schema.NullOr(Schema.Struct({ anchor: cursorOffset, head: cursorOffset })),
        }).fields,
      ),
    ),
  }),
  Schema.Struct({
    ...version1,
    type: Schema.Literal("mic.command"),
    payload: EncounterMicCommandPayload,
  }),
  transcriptMessage,
  proposalMessage,
  proposalGenerationMessage,
  Schema.Struct({
    ...version1,
    type: Schema.Literal("error"),
    payload: Schema.Union([
      Schema.Struct({
        code: Schema.Literal("AudioStreamSequenceError"),
        message: NonEmptyString,
        streamId,
        expectedSequence: sequence,
        receivedSequence: sequence,
      }),
      Schema.Struct({
        code: Schema.Literals(["ValidationError", "RequestError", "GpuVramUnavailableError"]),
        message: NonEmptyString,
      }),
    ]),
  }),
]);
