import {
  AiPipelineError,
  transcriptionEngineLayer,
  type LocalTranscriptionBackend,
} from "@medsuite/ai-pipeline";
import type { TranscriptFinal } from "@medsuite/clinical-facts/record";
import type { ClinicianAiSettings, LocalProvider } from "@medsuite/contracts/ai/provider-config";
import { Effect, Layer, Stream } from "effect";
import type { ObserveLocalProcess } from "./local-ai-backends";
import { GpuScheduler } from "./gpu-scheduler";
import { type DiarizedSpeakers, whisperBackend } from "./local-transcription";
import {
  makeNemotronBackend,
  nemotronInstallationFor,
  type NemotronInstallation,
  type NemotronInstallationOptions,
} from "./nemotron-transcription";

export interface LiveAudioOptions extends NemotronInstallationOptions {
  readonly observeProcess?: ObserveLocalProcess;
  readonly managedAiSettings?: (config: ClinicianAiSettings) => ClinicianAiSettings;
  readonly sidecarPath?: string;
  readonly resolveNemotronVramMib?: (
    installation: NemotronInstallation,
  ) => Effect.Effect<number, unknown>;
  readonly transcription?: (provider: LocalProvider) => LocalTranscriptionBackend;
  readonly diarize?: (
    provider: LocalProvider,
    wave: Uint8Array<ArrayBuffer>,
    turns: readonly TranscriptFinal[],
    signal: AbortSignal,
  ) => Promise<typeof DiarizedSpeakers.Type | null>;
}

export function makeTranscriptionLayer(options: LiveAudioOptions = {}) {
  const backend = options.transcription ?? whisperBackend;
  return Layer.unwrap(
    Effect.gen(function* () {
      const scheduler = yield* Effect.serviceOption(GpuScheduler);
      const nemotron = options.sidecarPath
        ? yield* makeNemotronBackend(
            () => nemotronInstallationFor(options),
            options.sidecarPath,
            scheduler._tag === "Some" ? scheduler.value : undefined,
            options.resolveNemotronVramMib,
            undefined,
            options.observeProcess,
          )
        : undefined;
      return transcriptionEngineLayer({
        recognize: (input) => {
          const provider = input.localProvider;
          if (provider?.kind === "local") return backend(provider).recognize(input);
          if (provider?.kind === "nemotron" && nemotron) return nemotron.recognize(input);
          return Stream.fail(new AiPipelineError({ message: "Configure a transcrição local." }));
        },
      });
    }),
  );
}
