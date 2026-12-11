import { AudioStreamSequenceError, ValidationError } from "@pluma/contracts/primitives/errors";
import { AudioStreamId } from "@pluma/contracts/primitives/ids";
import {
  EncounterServerMessage,
  encounterBinaryKind,
  type EncounterMicCommandPayload,
} from "@pluma/contracts/realtime/protocol";
import { UuidString } from "@pluma/contracts/schema";
import type { YjsSyncFrame } from "@pluma/contracts/realtime/yjs-sync";
import type { RoomPresence } from "@pluma/realtime-sync";
import { GpuVramUnavailableError } from "@pluma/server-runtime/gpu-scheduler";
import { AppError } from "@pluma/shared/errors";
import { Schema } from "effect";

const kind = encounterBinaryKind;

export function yjsMessage(frame: YjsSyncFrame) {
  const bytes = new Uint8Array(frame.payload.length + 1);
  bytes[0] =
    frame.kind === "sync_step_1"
      ? kind.syncStep1
      : frame.kind === "sync_step_2"
        ? kind.syncStep2
        : kind.yjsUpdate;
  bytes.set(frame.payload, 1);
  return bytes;
}

export function presenceMessage(presence: RoomPresence): typeof EncounterServerMessage.Type {
  const { cursor, ...details } = presence;
  return {
    version: 1,
    type: "presence",
    payload: {
      ...details,
      cursor: cursor && {
        anchor: Buffer.from(cursor.anchor).toString("base64url"),
        head: Buffer.from(cursor.head).toString("base64url"),
      },
    },
  };
}

export function micCommandMessage(
  command: EncounterMicCommandPayload,
): typeof EncounterServerMessage.Type {
  return {
    version: 1,
    type: "mic.command",
    payload: command,
  };
}

export function parsePcmFrame(binary: Uint8Array) {
  const streamId = AudioStreamId.make(
    Schema.decodeUnknownSync(UuidString)(Buffer.from(binary.subarray(1, 37)).toString("ascii")),
  );
  const sequence = new DataView(binary.buffer, binary.byteOffset).getUint32(37);
  return { streamId, sequence, pcm: binary.subarray(41) };
}

export function errorServerMessage(
  error: unknown,
): typeof EncounterServerMessage.Type | "unauthorized" {
  if (error instanceof AudioStreamSequenceError) {
    const { expectedSequence, receivedSequence, streamId, message } = error;
    return {
      version: 1,
      type: "error",
      payload: {
        code: "AudioStreamSequenceError",
        message,
        expectedSequence,
        receivedSequence,
        streamId,
      },
    };
  }
  if (error instanceof AppError && error.status === 401) return "unauthorized";
  return {
    version: 1,
    type: "error",
    payload: {
      code:
        error instanceof GpuVramUnavailableError
          ? "GpuVramUnavailableError"
          : error instanceof AppError
            ? "RequestError"
            : "ValidationError",
      message:
        error instanceof AppError || error instanceof ValidationError
          ? error.message
          : "Operação indisponível.",
    },
  };
}
