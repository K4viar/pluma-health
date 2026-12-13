import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  DeviceExecutionReply,
  type DeviceExecutionBridge,
  type DeviceExecutionRequest,
} from "@pluma/contracts/ai/device-execution";
import type { OcrUploadInput } from "@pluma/contracts/ai/ocr";

declare global {
  interface Window {
    plumaExecution?: DeviceExecutionBridge;
  }
}
export const nativeExecutionKey = ["device-execution"] as const;
export function getNativeExecution() {
  return typeof window !== "undefined" && window.plumaExecution?.version === 3
    ? window.plumaExecution
    : undefined;
}
export function useNativeExecution() {
  const bridge = getNativeExecution();
  const status = useQuery({
    queryKey: nativeExecutionKey,
    queryFn: () =>
      bridge?.status() ??
      Promise.resolve({
        enabled: false,
        capabilities: {
          ocr: false,
          deidentification: false,
          transcription: false,
          decision: false,
          resources: false,
        },
      }),
    enabled: Boolean(bridge),
    refetchInterval: 3000,
    retry: false,
  });
  return { bridge, status };
}
export async function executeNative(request: DeviceExecutionRequest, signal: AbortSignal) {
  const bridge = getNativeExecution();
  if (!bridge) throw new Error("Execute no aplicativo Pluma Health Desktop.");
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const cancel = () => void bridge.cancel(id).catch(() => {});
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const decodeReply = Schema.decodeUnknownSync(DeviceExecutionReply, {
      onExcessProperty: "error",
    });
    const deadline = performance.now() + 15_000;
    const send = async (): Promise<typeof DeviceExecutionReply.Type> => {
      const reply = decodeReply(await bridge.execute({ id, request }));
      signal.throwIfAborted();
      if (
        !reply.ok &&
        reply.code === "backpressure" &&
        request.kind === "transcription_frame" &&
        performance.now() < deadline
      ) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
        signal.throwIfAborted();
        return send();
      }
      return reply;
    };
    const reply = await send();
    if (!reply.ok)
      throw new Error(
        reply.code === "busy"
          ? "A IA deste computador está ocupada."
          : "Execução local indisponível. Confira a autorização e os modelos instalados.",
      );
    if (reply.result.kind !== request.kind) throw new Error("Resposta local inválida.");
    return reply.result;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
export async function readNativeOcr(input: typeof OcrUploadInput.Type, signal: AbortSignal) {
  const result = await executeNative({ kind: "ocr", input }, signal);
  if (result.kind !== "ocr") throw new Error("Resposta de OCR inválida.");
  return result.report;
}
