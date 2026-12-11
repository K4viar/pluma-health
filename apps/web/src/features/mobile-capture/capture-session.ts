import type { VoiceCapture } from "@pluma/client-runtime";
import {
  createEncounterRealtimeClient,
  initialTranscriptFeed,
  updateTranscriptFeed,
  type EncounterConnectionState,
  type EncounterRealtimeClient,
  type TranscriptFeed,
} from "@pluma/client-runtime/realtime";
import { Atom } from "effect/reactivity";
import { clientRuntime } from "../../connection/runtime";
import { createBrowserPcmRecorder } from "./pcm-recorder";
import { keepScreenAwake } from "./wake-lock";

interface CaptureSessionState extends TranscriptFeed {
  readonly client: EncounterRealtimeClient | null;
  readonly voice: VoiceCapture | undefined;
  readonly connection: EncounterConnectionState;
  readonly error: string | undefined;
}

const initialState: CaptureSessionState = {
  client: null,
  voice: undefined,
  connection: "idle",
  error: undefined,
  ...initialTranscriptFeed,
};
export function createCaptureSession(input: {
  encounterId: string;
  baseUrl: string;
  captureToken: string | null;
}) {
  const state = Atom.make<CaptureSessionState>(initialState);
  function mount() {
    const { atoms } = clientRuntime;
    const unmount = atoms.mount(state);
    let voice: VoiceCapture | undefined;
    const finalizers: (() => void)[] = [];
    const release = () => {
      for (const cleanup of finalizers.splice(0).toReversed()) cleanup();
    };
    try {
      const client = createEncounterRealtimeClient({
        baseUrl: input.baseUrl,
        encounterId: input.encounterId,
        deviceKind: "mobile",
        clientRole: "microphone",
        http: clientRuntime.http,
        ...(input.captureToken === null ? {} : { captureToken: input.captureToken }),
      });
      finalizers.push(client.dispose);
      voice = clientRuntime.makeVoiceCapture(client, {
        openMicrophone: createBrowserPcmRecorder,
        ...(navigator.wakeLock === undefined ? {} : { keepScreenAwake }),
      });
      const capture = voice;
      finalizers.push(() => void capture.dispose());
      const listeners = new AbortController();
      const unsubscribeTranscript = client.onTranscript((event) => {
        if (event.encounterId !== input.encounterId) return;
        atoms.update(state, (prev) => updateTranscriptFeed(prev, event));
      });
      const unsubscribeConnection = client.onConnectionStateChange((connection) => {
        if (connection === "auth-error") {
          release();
          atoms.set(state, {
            ...initialState,
            connection,
            error: "O acesso à consulta foi encerrado.",
          });
          return;
        }
        atoms.update(state, (prev) => ({
          ...prev,
          connection,
          interims: connection === "connected" ? prev.interims : {},
        }));
      });
      const unsubscribeCommand = client.onMicCommand((command) => {
        if (command.action === "stop") void capture.stop();
        else if (command.action === "start") void capture.start();
      });
      finalizers.push(unsubscribeTranscript, unsubscribeConnection, unsubscribeCommand, () =>
        listeners.abort(),
      );
      if (input.captureToken !== null) {
        window.addEventListener("focus", client.revalidateCaptureAccess, {
          signal: listeners.signal,
        });
        document.addEventListener("visibilitychange", client.revalidateCaptureAccess, {
          signal: listeners.signal,
        });
      }
      atoms.set(state, { ...initialState, client, voice });
      client.connect();
    } catch (failure) {
      release();
      atoms.set(state, {
        ...initialState,
        connection: input.captureToken === null ? "idle" : "auth-error",
        error: failure instanceof Error ? failure.message : "Não foi possível abrir a captura.",
      });
    }
    return () => {
      release();
      atoms.set(state, initialState);
      unmount();
    };
  }
  return { state, mount };
}
