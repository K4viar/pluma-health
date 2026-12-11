import type { VoiceCapturePlatform } from "@pluma/client-runtime";
import { requestMicrophone } from "../../lib/request-microphone";

const targetRate = 16_000;
const pcmFrameDurationMs = 250;

export function downsampleTo16kPcm(samples: Float32Array, sourceRate: number): Int16Array {
  if (!Number.isSafeInteger(sourceRate) || sourceRate < targetRate)
    throw new RangeError("Taxa de amostragem inválida.");

  const output = new Int16Array(Math.floor((samples.length * targetRate) / sourceRate));
  for (let index = 0; index < output.length; index++) {
    const start = index * sourceRate;
    const end = start + sourceRate;
    let sum = 0;
    for (let input = Math.floor(start / targetRate); input * targetRate < end; input++) {
      const overlap = Math.min(end, (input + 1) * targetRate) - Math.max(start, input * targetRate);
      sum += (samples[input] ?? 0) * overlap;
    }
    const value = Math.max(-1, Math.min(1, sum / sourceRate));
    output[index] = Math.round(value * (value < 0 ? 32768 : 32767));
  }
  return output;
}

export class PcmFrameAccumulator {
  readonly frameSamples: number;
  private frame: Int16Array<ArrayBuffer>;
  private offset = 0;

  constructor(frameDurationMs = pcmFrameDurationMs) {
    if (!Number.isInteger(frameDurationMs) || frameDurationMs < 250 || frameDurationMs > 500)
      throw new RangeError("A duração do quadro deve ser de 250 a 500 ms.");
    this.frameSamples = (targetRate / 1000) * frameDurationMs;
    this.frame = new Int16Array(this.frameSamples);
  }

  push(pcm: Int16Array, onFrame: (frame: Int16Array) => void) {
    for (let index = 0; index < pcm.length;) {
      const count = Math.min(this.frameSamples - this.offset, pcm.length - index);
      this.frame.set(pcm.subarray(index, index + count), this.offset);
      this.offset += count;
      index += count;
      if (this.offset === this.frameSamples) {
        const frame = this.finishPaddedFrame();
        if (frame) onFrame(frame);
      }
    }
  }

  finishPaddedFrame(): Int16Array | undefined {
    if (this.offset === 0) return undefined;
    const last = this.frame;
    this.frame = new Int16Array(this.frameSamples);
    this.offset = 0;
    return last;
  }
}

declare global {
  interface Window {
    plumaTestPcmCapture?: (push: (samples: Int16Array) => void, signal: AbortSignal) => void;
  }
}

export const createBrowserPcmRecorder: VoiceCapturePlatform["openMicrophone"] = async ({
  signal,
  onFrame,
  onError,
}) => {
  signal.throwIfAborted();
  const frames = new PcmFrameAccumulator();
  const inject = import.meta.env.DEV ? window.plumaTestPcmCapture : undefined;
  if (inject) {
    const source = new AbortController();
    const abort = () => source.abort();
    signal.addEventListener("abort", abort, { once: true });
    return {
      start() {
        inject((samples) => {
          if (!source.signal.aborted) frames.push(samples, onFrame);
        }, source.signal);
      },
      async stop() {
        const last = frames.finishPaddedFrame();
        abort();
        if (last) onFrame(last);
      },
    };
  }

  if (!navigator.mediaDevices?.getUserMedia)
    throw new Error("O microfone está indisponível. Abra esta página em uma conexão HTTPS.");
  if (typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined")
    throw new Error("Este navegador não oferece suporte à captura de áudio.");

  const context = new AudioContext();
  let stream: MediaStream | undefined;
  let input: MediaStreamAudioSourceNode | undefined;
  let processor: AudioWorkletNode | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  const stopped = Promise.withResolvers<void>();

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(stopTimer);
    signal.removeEventListener("abort", close);
    input?.disconnect();
    processor?.disconnect();
    processor?.port.close();
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context.close().catch(() => undefined);
    stopped.resolve();
  }

  signal.addEventListener("abort", close, { once: true });
  try {
    if (!context.audioWorklet) throw new Error("AudioWorklet indisponível.");
    // Resume during the recording gesture. Request access before waiting for the audio graph.
    const microphone = requestMicrophone({ channelCount: 1 }, signal).then((media) => {
      stream = media;
      if (closed) {
        for (const track of media.getTracks()) track.stop();
      }
      return media;
    });
    const [media] = await Promise.all([
      microphone,
      context.resume(),
      context.audioWorklet.addModule(`${import.meta.env.BASE_URL}pcm-capture-worklet.js`),
    ]);
    signal.throwIfAborted();
    input = context.createMediaStreamSource(media);
    processor = new AudioWorkletNode(context, "pluma-pcm-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: { frameSamples: frames.frameSamples },
    });
    const worklet = processor;
    const mic = input;
    worklet.port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (data === "stopped") close();
      else if (data instanceof ArrayBuffer && data.byteLength === frames.frameSamples * 2)
        onFrame(new Int16Array(data));
    });
    worklet.port.start();
    worklet.addEventListener(
      "processorerror",
      () => {
        close();
        onError("O processamento do áudio foi interrompido.");
      },
      { signal },
    );
    for (const track of media.getTracks()) {
      track.addEventListener("ended", () => onError("O microfone foi desconectado."), {
        signal,
      });
    }

    return {
      start() {
        mic.connect(worklet).connect(context.destination);
      },
      async stop() {
        if (!closed && stopTimer === undefined) {
          worklet.port.postMessage("stop", []);
          stopTimer = setTimeout(() => {
            close();
            onError("Não foi possível recuperar o trecho final do microfone.");
          }, 500);
        }
        await stopped.promise;
      },
    };
  } catch (error) {
    close();
    signal.throwIfAborted();
    if (error instanceof DOMException) {
      if (error.name === "NotAllowedError" || error.name === "SecurityError")
        throw new Error("Permita o acesso ao microfone para iniciar a gravação.", { cause: error });
      if (error.name === "NotFoundError" || error.name === "NotReadableError")
        throw new Error("Não foi possível acessar o microfone. Verifique o dispositivo.", {
          cause: error,
        });
    }
    if (error instanceof Error && !(error instanceof DOMException)) throw error;
    throw new Error("Não foi possível preparar a captura de áudio neste navegador.", {
      cause: error,
    });
  }
};
