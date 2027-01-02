import type { VoiceCapturePlatform } from "@pluma/client-runtime";
import { DeviceEventEmitter, NativeModules } from "react-native";

export const nativeCapturePrint: {
  startCapture(token: string): Promise<void>;
  stopAudio(token: string): void;
  stopCapture(token?: string | null): void;
  print(title: string, text: string): Promise<void>;
  cancelPrint(): void;
} = NativeModules.PlumaCapturePrint;

function readCaptureEvent(payload: unknown, expectedToken: string): object | null {
  if (!payload || typeof payload !== "object") return null;
  return "token" in payload && payload.token === expectedToken ? payload : null;
}

export function openNativeMicrophone({
  token,
  signal,
  onFrame,
  onError,
  onStopRequested,
}: Parameters<VoiceCapturePlatform["openMicrophone"]>[0] & {
  token: string;
  onStopRequested?: () => void;
}) {
  let startPending: Promise<void> | undefined;
  let closed = false;
  let released = false;
  const frames = DeviceEventEmitter.addListener("pluma.capture.pcm", (payload: unknown) => {
    if (closed || signal.aborted) return;
    const event = readCaptureEvent(payload, token);
    if (!event || !("frame" in event) || typeof event.frame !== "string") return;
    const binary = atob(event.frame);
    const pcm = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      pcm[index] = binary.charCodeAt(index);
    }
    onFrame(pcm);
    pcm.fill(0);
  });
  const errors = DeviceEventEmitter.addListener("pluma.capture.error", (payload: unknown) => {
    if (closed || signal.aborted) return;
    const event = readCaptureEvent(payload, token);
    if (event && "message" in event && typeof event.message === "string") onError(event.message);
  });
  const stopRequests = DeviceEventEmitter.addListener(
    "pluma.capture.stopRequested",
    (payload: unknown) => {
      if (closed || signal.aborted) return;
      if (readCaptureEvent(payload, token)) onStopRequested?.();
    },
  );
  return {
    start() {
      if (closed || signal.aborted) return;
      startPending = nativeCapturePrint.startCapture(token);
      void startPending.catch((error: unknown) => {
        if (!closed && !signal.aborted)
          onError(error instanceof Error ? error.message : "Não foi possível abrir o microfone.");
      });
    },
    async stop() {
      if (closed) return;
      closed = true;
      frames.remove();
      errors.remove();
      stopRequests.remove();
      nativeCapturePrint.stopAudio(token);
      await startPending?.catch(() => undefined);
    },
    releaseBackground() {
      if (released) return;
      released = true;
      nativeCapturePrint.stopCapture(token);
    },
  };
}
