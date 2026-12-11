import { dirname, resolve } from "node:path";
import {
  ClinicalAssistantPipelineLive,
  RxProtocolPortLive,
  RxSuggestionPipelineLive,
  ScribeServiceLive,
  scorePipelineLayer,
  type ModelRegistryOptions,
} from "@pluma/ai-pipeline";
import { RxProtocolEngineLive } from "@pluma/rx-protocols";
import {
  AudioStreamManagerLive,
  makeTempFileAudioStagingLayer,
  YjsRoomManagerLive,
} from "@pluma/realtime-sync";
import { makeAiSettingsLayer } from "./services/ai-settings";
import { makeGpuSchedulerLayer, type GpuSchedulerOptions } from "./services/gpu-scheduler";
import { makeOcrLayer } from "./services/ocr-backend";
import type { LocalAiRuntimeOptions } from "./services/local-ai-backends";
import { makeEncounterAudioLayer } from "./services/encounter-audio";
import { makeTranscriptionLayer, type LiveAudioOptions } from "./services/encounter-transcription";
import { ClinicalAssistantLive } from "./services/clinical-assistant";
import { EncounterCollaborationLive } from "./services/encounter-collaboration";
import { EncounterAiLive } from "./services/encounter-ai";
import { EncounterEventsLive } from "./services/encounter-events";
import { EncounterFocusLive } from "./services/encounter-focus";
import { MedCalcService, MedCalcLive } from "./services/medcalc";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { EventBusLive } from "./events/event-bus";
import { NativePatientLive } from "./services/native-patient";
import { makeVaultLifecycleLayer } from "./services/vault-lifecycle";
import type { OsKeyringAdapter } from "./vault/os-keyring";
import type { ExternalPrescriptionProviderPort } from "@pluma/contracts/rx/provider";
import {
  LocalSymbolicPrescriptionProviderLive,
  makeExternalPrescriptionRegistry,
} from "./services/prescription-provider";
import { NativeClinicalLive } from "./services/native-clinical";
import { WebSocketConnectionsLive } from "./services/websocket-connections";
import { WebSocketTickets } from "./services/websocket-tickets";
import { makeGoogleCalendarAuthLayer } from "./services/google-calendar/auth";
import { makeGoogleCalendarSyncLayer } from "./services/google-calendar/sync";
import type { GoogleCalendarOptions } from "./services/google-calendar/provider";
import { NativeJobsLive } from "./services/native-jobs";
import { makeNativeBackupLayer } from "./services/native-backup";
import { NativePairingLive } from "./services/native-pairing";
import { makeServerEnvironmentIdentityLayer } from "./services/server-environment-identity";

export { ServerEnvironmentIdentity } from "./services/server-environment-identity";
export { WebSocketTickets } from "./services/websocket-tickets";

export function makeNativeRuntime(
  path: string,
  options: {
    checkpointPath?: string;
    snapshotDirectory?: string;
    metaPath?: string;
    osKeyring?: OsKeyringAdapter;
    models?: ModelRegistryOptions;
    audio?: LiveAudioOptions;
    localAi?: LocalAiRuntimeOptions;
    gpu?: GpuSchedulerOptions;
    googleCalendar?: GoogleCalendarOptions;
    externalPrescriptionProviders?: readonly Context.Service.Shape<
      typeof ExternalPrescriptionProviderPort
    >[];
  } = {},
) {
  const vault = makeVaultLifecycleLayer(path, options);
  const gpuScheduler = makeGpuSchedulerLayer(options.gpu);
  const audioStaging = makeTempFileAudioStagingLayer(dirname(resolve(path))).pipe(
    Layer.provide(vault),
  );
  const transcription = makeTranscriptionLayer(options.audio).pipe(Layer.provide(gpuScheduler));
  const foundation = Layer.mergeAll(
    vault,
    gpuScheduler,
    makeServerEnvironmentIdentityLayer(path),
    EventBusLive,
    LocalSymbolicPrescriptionProviderLive,
    MedCalcLive,
    EncounterEventsLive,
    RxProtocolEngineLive,
    YjsRoomManagerLive,
    AudioStreamManagerLive.pipe(Layer.provide(audioStaging)),
    transcription,
    WebSocketConnectionsLive,
  );
  const services = Layer.mergeAll(
    NativePatientLive,
    NativeClinicalLive,
    makeExternalPrescriptionRegistry(options.externalPrescriptionProviders),
    NativeJobsLive,
    makeGoogleCalendarAuthLayer(options.googleCalendar),
    NativePairingLive,
  ).pipe(Layer.provideMerge(foundation));
  const localAiOptions: LocalAiRuntimeOptions = {
    ...options.localAi,
    ...(options.audio?.nemotronDirectory &&
      !options.localAi?.nemotronDirectory && {
        nemotronDirectory: options.audio.nemotronDirectory,
      }),
  };
  const aiFoundation = Layer.mergeAll(
    makeAiSettingsLayer(options.models, localAiOptions),
    makeOcrLayer(localAiOptions),
    RxProtocolPortLive,
    makeGoogleCalendarSyncLayer(options.googleCalendar),
  ).pipe(Layer.provideMerge(services));
  const ai = Layer.mergeAll(
    ClinicalAssistantPipelineLive,
    ScribeServiceLive,
    RxSuggestionPipelineLive,
    Layer.unwrap(Effect.map(MedCalcService, scorePipelineLayer)),
  ).pipe(Layer.provideMerge(aiFoundation));
  const encounters = Layer.mergeAll(
    EncounterAiLive,
    EncounterCollaborationLive,
    EncounterFocusLive,
    ClinicalAssistantLive,
  ).pipe(Layer.provideMerge(ai));
  const live = Layer.mergeAll(makeEncounterAudioLayer(options.audio), WebSocketTickets.layer).pipe(
    Layer.provideMerge(encounters),
  );
  return ManagedRuntime.make(makeNativeBackupLayer(path, options).pipe(Layer.provideMerge(live)));
}
export type NativeRuntime = ReturnType<typeof makeNativeRuntime>;
