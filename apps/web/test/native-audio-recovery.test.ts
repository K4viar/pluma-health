import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  DeviceTranscriptOutbox,
  type DeviceExecutionBridge,
  type DeviceTranscriptTurn,
} from "@pluma/contracts/ai/device-execution";
import { createEncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import { withNativeAudio } from "../src/lib/native-audio";

test.each(["recognizer", "pcm admission"] as const)(
  "desktop forwards the finalized prefix with its incomplete flag after %s fails; no alternate recognition",
  async (failure) => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "window");
    const capabilities = {
      ocr: false,
      deidentification: false,
      transcription: true,
      decision: false,
      resources: false,
    };
    const status = async () => ({ enabled: true, capabilities });
    const prefix = {
      kind: "final" as const,
      speaker: "unknown" as const,
      text: "Nega febre.",
      startedAtMs: 0,
      endedAtMs: 200,
    };
    const calls: string[] = [];
    const bridge: DeviceExecutionBridge = {
      version: 3,
      status,
      enable: status,
      disable: async () => {},
      cancel: async () => {},
      execute: async ({ request }) => {
        calls.push(request.kind);
        if (request.kind === "transcription_start")
          return { ok: true, result: { kind: request.kind } };
        if (request.kind === "transcription_frame")
          return {
            ok: true,
            result: {
              kind: request.kind,
              turns: request.sequence === 0 ? [prefix] : [],
              ...(failure === "recognizer" && { incomplete: true as const }),
            },
          };
        return { ok: false, code: "unavailable" };
      },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { plumaExecution: bridge },
    });
    const hub = createEncounterRealtimeClient({
      baseUrl: "http://127.0.0.1",
      encounterId: crypto.randomUUID(),
    });
    const forwarded: {
      turns?: readonly (typeof DeviceTranscriptTurn.Type)[];
      incomplete?: true;
    }[] = [];
    let frame = 0;
    const local = withNativeAudio(
      {
        ...hub,
        audio: {
          ...hub.audio,
          start: async (config) => {
            expect(config?.execution).toBe("device");
          },
          pushPcmChunk: async (_pcm, turns) => {
            if (frame++ === 1) throw new Error("Fila de áudio cheia.");
            expect(turns instanceof DeviceTranscriptOutbox ? turns.drain() : turns).toEqual([]);
          },
          stop: async (turns, incomplete) => {
            forwarded.push({ ...(turns && { turns }), ...(incomplete && { incomplete }) });
          },
        },
      },
      () => true,
    );
    try {
      await local.audio.start();
      const pcm = readFileSync(
        new URL("../../local-ai/portable/speech-test.pcm", import.meta.url),
      ).subarray(0, 8000);
      await local.audio.pushPcmChunk(pcm);
      if (failure === "pcm admission") {
        await Bun.sleep(0); // Let the first accepted frame deliver its final before the next admission.
        await expect(local.audio.pushPcmChunk(pcm)).rejects.toThrow("Fila de áudio cheia.");
      }
      await local.audio.stop();
      expect(forwarded).toEqual([{ turns: [prefix], incomplete: true }]);
      expect(calls.filter((kind) => kind !== "transcription_cancel")).toEqual([
        "transcription_start",
        "transcription_frame",
      ]);
    } finally {
      hub.dispose();
      if (before) Object.defineProperty(globalThis, "window", before);
      else Reflect.deleteProperty(globalThis, "window");
    }
  },
);
