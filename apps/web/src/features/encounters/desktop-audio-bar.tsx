import { useAtomValue } from "@effect/atom-react";
import {
  idleVoiceCaptureAtom,
  type VoiceCapture,
  type VoiceCapturePlatform,
} from "@medsuite/client-runtime";
import type { EncounterRealtimeClient, RoomPresence } from "@medsuite/client-runtime/realtime";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Mic, Smartphone, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Badge, Button, Field, Select } from "../../components/ui/primitives";
import { VoiceLevelMeter } from "../../components/voice-level-meter";
import { clientRuntime } from "../../connection/runtime";
import { getSession, queryKeys } from "../../lib/api";
import {
  formatRecordingDuration,
  useRemoteMicStopHandler,
  useSyncedElapsedSeconds,
} from "../../lib/active-encounter-sync";
import { requestMicrophone } from "../../lib/request-microphone";
import { createBrowserPcmRecorder, PcmFrameAccumulator } from "../mobile-capture/pcm-recorder";
import { MobileCapturePairing } from "../patient-detail/encounter-live";
import { ConnectPhoneDialogButton } from "../settings/connect-qr-card";

type CaptureSources = { microphone: string; display: boolean };
const emptyPeers: readonly RoomPresence[] = [];

const openDesktopRecorder = async (
  { signal, onFrame, onError }: Parameters<VoiceCapturePlatform["openMicrophone"]>[0],
  sources: CaptureSources,
) => {
  signal.throwIfAborted();
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined")
    throw new Error("A captura de áudio requer um navegador compatível e uma conexão segura.");
  const context = new AudioContext();
  const streams: MediaStream[] = [];
  const inputs: MediaStreamAudioSourceNode[] = [];
  const stopped = Promise.withResolvers<void>();
  const { frameSamples } = new PcmFrameAccumulator();
  let worklet: AudioWorkletNode | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
    for (const input of inputs) input.disconnect();
    for (const stream of streams) for (const track of stream.getTracks()) track.stop();
    worklet?.disconnect();
    worklet?.port.close();
    void context.close().catch(() => undefined);
    stopped.resolve();
  }

  const keep = (media: MediaStream) => {
    if (closed) for (const track of media.getTracks()) track.stop();
    else streams.push(media);
    return media;
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    const display = sources.display
      ? navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }).then(keep)
      : undefined;
    const microphone = requestMicrophone(
      {
        channelCount: 1,
        ...(sources.microphone && { deviceId: { exact: sources.microphone } }),
      },
      signal,
    ).then(keep);
    const [shared, mic] = await Promise.all([
      display,
      microphone,
      context.resume(),
      context.audioWorklet.addModule(`${import.meta.env.BASE_URL}pcm-capture-worklet.js`),
    ]);
    signal.throwIfAborted();
    if (shared && !shared.getAudioTracks().length)
      throw new Error("Selecione uma aba ou tela com a opção de compartilhar áudio ativada.");
    inputs.push(context.createMediaStreamSource(mic));
    if (shared) inputs.push(context.createMediaStreamSource(shared));
    const processor = new AudioWorkletNode(context, "medsuite-pcm-capture", {
      channelCount: 1,
      channelCountMode: "explicit",
      outputChannelCount: [1],
      processorOptions: { frameSamples },
    });
    worklet = processor;
    processor.port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (data === "stopped") close();
      else if (data instanceof ArrayBuffer && data.byteLength === frameSamples * 2)
        onFrame(new Int16Array(data));
    });
    processor.port.start();
    processor.addEventListener(
      "processorerror",
      () => {
        close();
        onError("O processamento do áudio foi interrompido.");
      },
      { signal },
    );
    for (const stream of streams) {
      for (const track of stream.getTracks()) {
        track.addEventListener("ended", () => onError("Uma fonte de áudio foi encerrada."), {
          signal,
        });
      }
    }
    return {
      start() {
        for (const input of inputs) input.connect(processor);
        processor.connect(context.destination);
      },
      async stop() {
        if (!closed && timer === undefined) {
          processor.port.postMessage("stop", []);
          timer = setTimeout(() => {
            close();
            onError("Não foi possível recuperar o trecho final do áudio.");
          }, 500);
        }
        await stopped.promise;
      },
    };
  } catch (error) {
    close();
    signal.throwIfAborted();
    if (error instanceof DOMException)
      throw new Error(
        "Não foi possível acessar as fontes de áudio. Confira as permissões e os dispositivos.",
        { cause: error },
      );
    throw error;
  }
};

export function DesktopAudioBar({
  client,
  connected,
  encounterId,
  suggestTranscription,
  remoteMicrophones = emptyPeers,
  remoteRecorder,
}: {
  client: EncounterRealtimeClient | undefined;
  connected: boolean;
  encounterId: string;
  suggestTranscription: boolean;
  remoteMicrophones?: readonly RoomPresence[];
  remoteRecorder?: RoomPresence | undefined;
}) {
  const [capture, setCapture] = useState<VoiceCapture>();
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState("");
  const [share, setShare] = useState(false);
  const [deviceError, setDeviceError] = useState("");
  const [hasMicrophone, setHasMicrophone] = useState<boolean | null>(null);
  const sources = useRef<CaptureSources>({ microphone: "", display: false });
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canMintToken = Boolean(
    sessionQuery.data?.user && roleHasPermission(sessionQuery.data.user.role, "settings:manage"),
  );
  const { phase, elapsed, error, warning, audioLevel, audioBars, silenceSeconds } = useAtomValue(
    capture?.state ?? idleVoiceCaptureAtom,
  );
  useRemoteMicStopHandler(client, capture);
  const remoteRecordingActive = Boolean(remoteRecorder) && phase === "idle";
  const remoteElapsed = useSyncedElapsedSeconds(
    remoteRecorder?.recordingStartedAt,
    remoteRecordingActive &&
      (remoteRecorder?.isRecordingAudio || remoteRecorder?.recordingPhase === "recording"),
  );
  const primaryPhone = remoteMicrophones[0];

  useEffect(() => {
    if (!client) return undefined;
    const current = clientRuntime.makeVoiceCapture(client, {
      openMicrophone: (input) => {
        const selection = sources.current;
        const recorder =
          selection.display || selection.microphone
            ? openDesktopRecorder(input, selection)
            : createBrowserPcmRecorder(input);
        return recorder.catch((cause: unknown) => {
          setDeviceError(
            "Não foi possível acessar o microfone. Confira as permissões ou conecte um celular.",
          );
          throw cause;
        });
      },
    });
    setCapture(current);
    return () => {
      void current.stop().finally(() => current.dispose());
      setCapture(undefined);
    };
  }, [client]);

  useEffect(() => {
    if (phase === "starting" || phase === "stopping") return undefined;
    if (!navigator.mediaDevices?.enumerateDevices) return undefined;
    let active = true;
    const devices = navigator.mediaDevices;
    const load = () => {
      void devices.enumerateDevices().then(
        (items) => {
          if (!active) return undefined;
          const inputs = items.filter(
            (item) => item.kind === "audioinput" && item.deviceId && item.deviceId !== "default",
          );
          setMicrophones(inputs);
          setHasMicrophone(items.some((item) => item.kind === "audioinput"));
          setDevice((previous) =>
            inputs.some((item) => item.deviceId === previous) ? previous : "",
          );
          if (!items.some((item) => item.kind === "audioinput"))
            setDeviceError("Nenhum microfone encontrado. Conecte um dispositivo ou use o celular.");

          return undefined;
        },
        () => {
          if (active) setDeviceError("Não foi possível listar os microfones.");
        },
      );
    };
    load();
    devices.addEventListener("devicechange", load);
    return () => {
      active = false;
      devices.removeEventListener("devicechange", load);
    };
  }, [phase]);

  const timer = formatRecordingDuration(remoteRecordingActive ? remoteElapsed : elapsed);
  const label = {
    idle: "Iniciar gravação",
    starting: "Cancelar início da gravação",
    recording: "Parar gravação",
    stopping: "Finalizando gravação...",
  }[phase];
  const remotePhase =
    remoteRecorder?.recordingPhase ?? (remoteRecorder?.isRecordingAudio ? "recording" : "idle");
  const remoteDeviceLabel =
    remoteRecorder?.deviceKind === "mobile" || remoteRecorder?.clientRole === "microphone"
      ? "celular"
      : "outro dispositivo";

  return (
    <section
      aria-label="Gravação de áudio no computador"
      className="grid gap-2 rounded-lg border border-clinical-border bg-clinical-surface p-3 text-clinical-text shadow-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={phase === "recording" ? "danger" : "primary"}
          disabled={
            !capture ||
            phase === "stopping" ||
            remoteRecordingActive ||
            (phase === "idle" && (!connected || hasMicrophone === false))
          }
          onClick={() => {
            if (phase !== "idle") void capture?.stop();
            else {
              setDeviceError("");
              sources.current = { microphone: device, display: share };
              void capture?.start();
            }
          }}
        >
          {phase === "recording" ? <Square size={16} /> : <Mic size={16} />}
          {label}
        </Button>
        <output aria-label="Duração da gravação" className="px-2 text-sm tabular-nums">
          {timer}
        </output>
        {phase === "recording" || remoteRecordingActive ? (
          <VoiceLevelMeter
            compact
            active={phase === "recording" || remotePhase === "recording"}
            level={phase === "recording" ? audioLevel : (remoteRecorder?.audioLevel ?? 0)}
            bars={phase === "recording" ? audioBars : undefined}
            silenceSeconds={phase === "recording" ? silenceSeconds : 0}
          />
        ) : null}
        <output className="rounded-full border border-clinical-border px-2 py-1 text-xs">
          {!connected
            ? "Desconectado"
            : remoteRecordingActive
              ? remotePhase === "starting"
                ? `Preparando microfone no ${remoteDeviceLabel}…`
                : remotePhase === "stopping"
                  ? `Salvando transcrição do ${remoteDeviceLabel}…`
                  : `Gravando pelo ${remoteDeviceLabel}`
              : {
                  idle:
                    hasMicrophone === false
                      ? "Sem microfone"
                      : deviceError
                        ? "Microfone indisponível"
                        : hasMicrophone === null
                          ? "Verificando microfone"
                          : "Microfone disponível",
                  starting: "Preparando microfone e motor de transcrição. Aguarde para falar.",
                  recording: "Motor pronto · Gravando",
                  stopping: "Salvando transcrição…",
                }[phase]}
        </output>
        <Field label="Trocar microfone">
          <Select
            value={device}
            onChange={(event) => setDevice(event.target.value)}
            disabled={phase !== "idle" || remoteRecordingActive}
          >
            <option value="">Microfone padrão</option>
            {microphones.map((mic, index) => (
              <option key={mic.deviceId} value={mic.deviceId}>
                {mic.label || `Microfone ${index + 1}`}
              </option>
            ))}
          </Select>
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={share}
            onChange={(event) => setShare(event.target.checked)}
            disabled={
              phase !== "idle" ||
              remoteRecordingActive ||
              typeof navigator.mediaDevices?.getDisplayMedia !== "function"
            }
          />
          Compartilhar tela do atendimento
        </label>
      </div>
      {primaryPhone || remoteRecordingActive ? (
        <div
          data-testid="desktop-remote-mic-strip"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle px-3 py-2 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Smartphone size={16} className="shrink-0 text-clinical-primary" />
            {remoteRecordingActive ? (
              <Badge tone="red">
                {remotePhase === "starting"
                  ? `Preparando no ${remoteDeviceLabel}`
                  : remotePhase === "stopping"
                    ? `Finalizando no ${remoteDeviceLabel}`
                    : `Gravando pelo ${remoteDeviceLabel}`}
              </Badge>
            ) : (
              <Badge tone="green">Celular pronto como microfone</Badge>
            )}
            <span className="text-xs text-clinical-muted">
              {remoteRecordingActive
                ? "A transcrição e o status estão sincronizados ao vivo nesta consulta."
                : "Controle a gravação pelo celular ou diretamente por aqui."}
            </span>
          </div>
          {remoteRecordingActive && remotePhase !== "stopping" ? (
            <Button
              type="button"
              size="sm"
              variant="danger"
              data-testid="desktop-remote-mic-stop"
              onClick={() => client?.sendMicCommand("stop", remoteRecorder?.clientId)}
            >
              <Square size={14} /> Parar gravação do {remoteDeviceLabel}
            </Button>
          ) : !remoteRecordingActive && primaryPhone && phase === "idle" && connected ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              data-testid="desktop-remote-mic-start"
              onClick={() => client?.sendMicCommand("start", primaryPhone.clientId)}
            >
              <Mic size={14} /> Gravar pelo celular
            </Button>
          ) : null}
        </div>
      ) : null}
      {suggestTranscription && phase === "idle" && !remoteRecordingActive && elapsed === 0 && (
        <p className="text-sm text-clinical-muted">
          Inicie a gravação quando a pessoa atendida autorizar a captação.
        </p>
      )}
      {phase === "recording" && silenceSeconds >= 8 ? (
        <output
          data-testid="desktop-voice-silence-warning"
          className="block rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100"
        >
          Sem captação de voz há {silenceSeconds}s. Confira o microfone selecionado.
        </output>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5">
        <ConnectPhoneDialogButton canMintToken={canMintToken} />
        <MobileCapturePairing encounterId={encounterId} />
        {!primaryPhone && !remoteRecordingActive ? (
          <span className="text-xs text-clinical-muted">
            Conecte o celular uma única vez pelo QR acima e use a função <strong>Microfone</strong>{" "}
            em qualquer consulta.
          </span>
        ) : null}
      </div>
      {warning && <output className="text-sm">{warning}</output>}
      {(error || deviceError) && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {error || deviceError}
        </p>
      )}
    </section>
  );
}
