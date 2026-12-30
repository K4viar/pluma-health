import {
  deviceTranscriptBatchBytes,
  DeviceTranscriptOutbox,
  type DeviceTranscriptTurn,
} from "@pluma/contracts/ai/device-execution";
import { Schema } from "effect";
import {
  AudioStreamConfig,
  audioFinalizationTimeoutMs,
} from "@pluma/contracts/realtime/audio-stream";
import { AudioStreamId } from "@pluma/contracts/primitives/ids";
import {
  encounterBinaryKind,
  pcmFlightWindow,
  type EncounterClientControl,
  type EncounterServerMessage,
} from "@pluma/contracts/realtime/protocol";

type Control = typeof EncounterClientControl.Type;
type Message = typeof EncounterServerMessage.Type;
type AudioControl = Extract<Control, { streamId: string }>;
type Turns = readonly (typeof DeviceTranscriptTurn.Type)[];

export type PcmAudioStatus =
  | { readonly state: "idle"; readonly warning?: string }
  | {
      readonly state: "starting" | "recording" | "resuming" | "stopping";
      readonly streamId: AudioStreamId;
      readonly lastAckedSequence: number;
      readonly queuedFrames: number;
    };

export interface PcmAudioStreamSender {
  start(config?: AudioStreamConfig): Promise<void>;
  /** Resolves when the frame enters the local queue. Use stop to await delivery and finalization. */
  pushPcmChunk(pcm: Int16Array | Uint8Array, turns?: Turns | DeviceTranscriptOutbox): Promise<void>;
  stop(turns?: Turns, deviceIncomplete?: true): Promise<void>;
  abortDevice?(): void;
  getStatus(): PcmAudioStatus;
}

const defaultConfig: AudioStreamConfig = {
  sampleRateHz: 16000,
  channels: 1,
  encoding: "pcm_s16le",
  frameDurationMs: 250,
  ttlSeconds: 300,
};
const maxQueuedFrames = 120;
const ackTimeoutMs = 15_000;
const maxSequence = 0xffffffff;
const decodeConfig = Schema.decodeUnknownSync(AudioStreamConfig);

type Pending = "start" | "resume" | "stop";
type Delivery =
  | { kind: "new" | "resuming" }
  | { kind: "ready"; window: number; sentThrough: number; timeout?: ReturnType<typeof setTimeout> }
  | { kind: "awaiting"; reply: Pending; timeout: ReturnType<typeof setTimeout> };

interface Recording {
  id: AudioStreamId;
  config: AudioStreamConfig;
  frames: Map<number, { bytes: Uint8Array<ArrayBuffer>; turns?: Turns }>;
  finalTurns?: Turns;
  deviceIncomplete?: true;
  nextSequence: number;
  lastAck: number;
  highestSent: number;
  delivery: Delivery;
  start: ReturnType<typeof Promise.withResolvers<void>>;
  stop?: ReturnType<typeof Promise.withResolvers<void>>;
}

const pcmTextEncoder = new TextEncoder();
const isLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function encodePcm(id: AudioStreamId, sequence: number, pcm: Int16Array | Uint8Array) {
  const frame = new Uint8Array(41 + pcm.byteLength);
  frame[0] = encounterBinaryKind.pcm;
  frame.set(pcmTextEncoder.encode(id), 1);
  const view = new DataView(frame.buffer);
  view.setUint32(37, sequence);
  if (pcm instanceof Int16Array) {
    if (isLittleEndian) {
      frame.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), 41);
    } else {
      for (let index = 0; index < pcm.length; index++) {
        view.setInt16(41 + index * 2, pcm[index] ?? 0, true);
      }
    }
  } else {
    frame.set(pcm, 41);
  }
  return frame;
}

export function bindAudioSender(transport: {
  connect(): void;
  send(message: AudioControl | Uint8Array<ArrayBuffer>): boolean | void;
  interrupt(): void;
}) {
  let recording: Recording | undefined;
  let online = false;
  let failure: Error | undefined;
  let stopWarning: string | undefined;

  function reset(error?: Error) {
    const current = recording;
    recording = undefined;
    if (!current) return;
    if ("timeout" in current.delivery) clearTimeout(current.delivery.timeout);
    for (const frame of current.frames.values()) frame.bytes.fill(0);
    current.frames.clear();
    failure = error;
    if (error) {
      current.start.reject(error);
      current.stop?.reject(error);
    } else {
      current.stop?.resolve();
    }
  }

  function sendControl(current: Recording, message: AudioControl, reply: Pending) {
    current.delivery = {
      kind: "awaiting",
      reply,
      timeout: setTimeout(
        () => transport.interrupt(),
        reply === "stop" ? audioFinalizationTimeoutMs + 5_000 : ackTimeoutMs,
      ),
    };
    try {
      transport.send(message);
    } catch {
      transport.interrupt();
    }
  }

  function drain() {
    if (!online || !recording) return;
    const current = recording;
    const { id: streamId, lastAck, config, delivery } = current;
    const control = { version: 1, streamId } as const;
    switch (delivery.kind) {
      case "new":
        sendControl(current, { ...control, type: "audio.start", config }, "start");
        return;
      case "resuming":
        sendControl(
          current,
          { ...control, type: "audio.resume", fromSequence: lastAck + 1 },
          "resume",
        );
        return;
      case "ready": {
        while (delivery.sentThrough - current.lastAck < delivery.window) {
          const sequence = delivery.sentThrough + 1;
          const frame = current.frames.get(sequence);
          if (!frame) break;
          delivery.timeout ??= setTimeout(() => transport.interrupt(), ackTimeoutMs);
          delivery.sentThrough = sequence;
          try {
            const sent = transport.send(
              frame.turns
                ? {
                    ...control,
                    type: "audio.device-frame",
                    sequence,
                    pcm: frame.bytes.subarray(41).toBase64(),
                    turns: frame.turns,
                  }
                : frame.bytes,
            );
            if (sent === false) {
              online = false;
              transport.interrupt();
              return;
            }
            current.highestSent = Math.max(current.highestSent, sequence);
          } catch {
            online = false;
            transport.interrupt();
            return;
          }
          // Sending may synchronously revoke access and wipe this recording.
          if (!online || recording !== current || current.delivery !== delivery) return;
        }
        if (current.stop && current.frames.size === 0)
          sendControl(
            current,
            {
              ...control,
              type: "audio.stop",
              ...(current.finalTurns && { deviceTurns: current.finalTurns }),
              ...(current.deviceIncomplete && { deviceIncomplete: true }),
            },
            "stop",
          );
        return;
      }
      case "awaiting":
        return;
    }
  }

  const sender: PcmAudioStreamSender = {
    async start(config = defaultConfig) {
      if (recording) throw new Error("Já existe uma captura de áudio.");
      const validated = decodeConfig(config);
      if (validated.ttlSeconds > 86400) throw new Error("Prazo de retenção de áudio inválido.");
      failure = undefined;
      stopWarning = undefined;
      const start = Promise.withResolvers<void>();
      recording = {
        id: AudioStreamId.make(crypto.randomUUID()),
        config: validated,
        frames: new Map(),
        nextSequence: 0,
        lastAck: -1,
        highestSent: -1,
        delivery: { kind: "new" },
        start,
      };
      try {
        transport.connect();
        drain();
      } catch (error) {
        reset(error instanceof Error ? error : new Error("Não foi possível iniciar a captura."));
      }
      return start.promise;
    },
    async pushPcmChunk(pcm, turns) {
      if (failure) throw failure;
      if (!recording || recording.stop) throw new Error("A captura de áudio não está ativa.");
      if (pcm.byteLength !== recording.config.frameDurationMs * 32)
        throw new Error("Tamanho do quadro de áudio inválido.");
      if (recording.frames.size >= maxQueuedFrames)
        throw new Error("Fila de áudio cheia. Aguarde a reconexão.");
      const sequence = recording.nextSequence;
      if (sequence > maxSequence) throw new Error("Limite da sequência de áudio atingido.");
      if ((recording.config.execution === "device") !== (turns !== undefined))
        throw new Error("Modo de transcrição incompatível.");
      if (
        turns &&
        !(turns instanceof DeviceTranscriptOutbox) &&
        pcmTextEncoder.encode(JSON.stringify(turns)).length > deviceTranscriptBatchBytes
      )
        throw new Error("Lote de transcrição excede limite.");
      const bytes = encodePcm(recording.id, sequence, pcm);
      // Transfer ownership only after frame admission. A rejected frame leaves the finalized
      // prefix available to the same recording's stop/recovery path.
      const admittedTurns = turns instanceof DeviceTranscriptOutbox ? turns.drain() : turns;
      recording.frames.set(sequence, { bytes, ...(admittedTurns && { turns: admittedTurns }) });
      recording.nextSequence++;
      drain();
    },
    abortDevice() {
      if (recording?.config.execution !== "device") return;
      try {
        transport.send({ version: 1, type: "audio.device-abort", streamId: recording.id });
      } finally {
        reset(new Error("Captura de dispositivo interrompida."));
      }
    },
    async stop(turns, deviceIncomplete) {
      if (failure) throw failure;
      if (!recording) return;
      if (recording.delivery.kind === "new") {
        reset(new Error("Início da gravação cancelado."));
        return;
      }
      if ((recording.config.execution === "device") !== (turns !== undefined))
        throw new Error("Finalização de dispositivo inválida.");
      if (
        turns &&
        !(turns instanceof DeviceTranscriptOutbox) &&
        pcmTextEncoder.encode(JSON.stringify(turns)).length > deviceTranscriptBatchBytes
      )
        throw new Error("Lote de transcrição excede limite.");
      if (turns) recording.finalTurns = turns;
      if (deviceIncomplete) recording.deviceIncomplete = true;
      recording.stop ??= Promise.withResolvers<void>();
      const done = recording.stop.promise;
      if (recording.delivery.kind === "awaiting" && recording.delivery.reply === "start") {
        clearTimeout(recording.delivery.timeout);
        recording.start.reject(new Error("Início da gravação cancelado."));
        sendControl(
          recording,
          {
            version: 1,
            type: recording.config.execution === "device" ? "audio.device-abort" : "audio.stop",
            streamId: recording.id,
          },
          "stop",
        );
      } else drain();
      return done;
    },
    getStatus() {
      if (!recording) return { state: "idle", ...(stopWarning && { warning: stopWarning }) };
      return {
        state: recording.stop ? "stopping" : deliveryStatus(recording.delivery),
        streamId: recording.id,
        lastAckedSequence: recording.lastAck,
        queuedFrames: recording.frames.size,
      };
    },
  };

  return {
    sender,
    online() {
      online = true;
      drain();
    },
    offline() {
      online = false;
      if (!recording || recording.delivery.kind === "new") return;
      const { delivery } = recording;
      if (delivery.kind === "awaiting" && delivery.reply === "stop") {
        reset(new Error("A conexão caiu antes da confirmação do encerramento da captura."));
        return;
      }
      if ("timeout" in delivery) clearTimeout(delivery.timeout);
      recording.delivery = { kind: "resuming" };
    },
    reset(error: Error) {
      online = false;
      stopWarning = undefined;
      reset(error);
    },
    receive(message: Message) {
      if (!online || !recording) return;
      const { delivery } = recording;
      if (delivery.kind !== "awaiting" && delivery.kind !== "ready") return;
      const reply = delivery.kind === "awaiting" ? delivery.reply : "frame";
      if (delivery.kind === "ready" && delivery.sentThrough === recording.lastAck) return;
      if (message.type === "error") {
        if ("streamId" in message.payload && message.payload.streamId !== recording.id) return;
        reset(new Error(message.payload.message));
        return;
      }
      if (message.type === "audio.stopped" && message.payload.streamId === recording.id) {
        if (reply === "stop") {
          stopWarning = message.payload.warning;
          reset();
        }
        return;
      }
      if (message.type !== "audio.ack" || message.payload.streamId !== recording.id) return;
      if (reply === "stop") return;
      const ack = message.payload.lastAckedSequence;
      const valid =
        reply === "resume"
          ? ack >= recording.lastAck && ack <= recording.highestSent
          : reply === "start"
            ? ack === -1
            : delivery.kind === "ready" && ack >= recording.lastAck && ack <= delivery.sentThrough;
      if (!valid) {
        const error = new Error("Confirmação de sequência de áudio inválida.");
        reset(error);
        throw error;
      }
      if (reply === "frame" && ack === recording.lastAck) return;
      clearTimeout(delivery.timeout);
      recording.lastAck = ack;
      for (const [sequence, frame] of recording.frames) {
        if (sequence > ack) break;
        frame.bytes.fill(0);
        recording.frames.delete(sequence);
      }
      if (delivery.kind === "ready") {
        delete delivery.timeout;
        if (delivery.sentThrough > ack)
          delivery.timeout = setTimeout(() => transport.interrupt(), ackTimeoutMs);
      } else {
        recording.delivery = {
          kind: "ready",
          sentThrough: ack,
          window: Math.min(pcmFlightWindow, message.payload.maxInFlightFrames ?? 1),
        };
      }
      recording.start.resolve();
      drain();
    },
  };
}

function deliveryStatus(delivery: Delivery): "starting" | "resuming" | "recording" {
  const phase = delivery.kind === "awaiting" ? delivery.reply : delivery.kind;
  if (phase === "new" || phase === "start") return "starting";
  if (phase === "resuming" || phase === "resume") return "resuming";
  return "recording";
}
