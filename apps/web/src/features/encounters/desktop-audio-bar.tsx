import { useAtomValue } from "@effect/atom-react";
import {
  idleVoiceCaptureAtom,
  type VoiceCapture,
  type VoiceCapturePlatform,
} from "@pluma/client-runtime";
import type { EncounterRealtimeClient, RoomPresence } from "@pluma/client-runtime/realtime";
import { ArchiveAudioFormat, type PatientDocument } from "@pluma/contracts/patient-document";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { WaveBars } from "@pluma/ui";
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
import { useNativeExecution } from "../../lib/native-execution";
import { withNativeAudio } from "../../lib/native-audio";
import { requestMicrophone } from "../../lib/request-microphone";
import { createBrowserPcmRecorder, PcmFrameAccumulator } from "../mobile-capture/pcm-recorder";
import { RecordingNavigation } from "../mobile-capture/recording-navigation";
import {
  TranscriptionSettingsLink,
  useNeedsTranscription,
} from "../mobile-capture/transcription-setup";
import { MobileCapturePairing } from "../patient-detail/encounter-live";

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
    const processor = new AudioWorkletNode(context, "pluma-pcm-capture", {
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
  canStopRemote,
  patientDocuments,
  onRecordingChange,
}: {
  client: EncounterRealtimeClient | undefined;
  connected: boolean;
  encounterId: string;
  suggestTranscription: boolean;
  remoteMicrophones?: readonly RoomPresence[];
  remoteRecorder?: RoomPresence | undefined;
  canStopRemote: boolean;
  patientDocuments: readonly PatientDocument[];
  onRecordingChange?: (recording: boolean) => void;
}) {
  const [capture, setCapture] = useState<VoiceCapture>();
  const [microphones, setMicrophones] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState("");
  const [share, setShare] = useState(false);
  const [archiveFormat, setArchiveFormat] = useState<ArchiveAudioFormat | "temporary">("temporary");
  const [consentId, setConsentId] = useState("");
  const [attested, setAttested] = useState(false);
  const [retentionMode, setRetentionMode] = useState<"indefinite" | "review">("indefinite");
  const [reviewDate, setReviewDate] = useState("");
  const [retentionReason, setRetentionReason] = useState("");
  const retentionValid =
    retentionReason.trim().length >= 10 &&
    (retentionMode === "indefinite" || reviewDate > new Date().toISOString().slice(0, 10));
  const consentDocuments = patientDocuments.filter(
    (document) =>
      document.documentType === "recording_consent" && document.consultationId === encounterId,
  );
  const hasConsent = consentDocuments.some((document) => document.id === consentId);
  const [deviceError, setDeviceError] = useState("");
  const [hasMicrophone, setHasMicrophone] = useState<boolean | null>(null);
  const { status: nativeStatus } = useNativeExecution();
  const [useNative, setUseNative] = useState(false);
  const nativeSelection = useRef(false);
  const sources = useRef<CaptureSources>({ microphone: "", display: false });
  const sessionQuery = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const serverNeedsTranscription = useNeedsTranscription(true);
  const needsTranscription = serverNeedsTranscription && !useNative;
  const canMintToken = Boolean(
    sessionQuery.data?.user && roleHasPermission(sessionQuery.data.user.role, "settings:manage"),
  );
  const { phase, elapsed, error, warning, audioLevel, audioBars, silenceSeconds } = useAtomValue(
    capture?.state ?? idleVoiceCaptureAtom,
  );
  useEffect(() => {
    onRecordingChange?.(phase !== "idle");
    return () => onRecordingChange?.(false);
  }, [phase, onRecordingChange]);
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
    const current = clientRuntime.makeVoiceCapture(
      withNativeAudio(client, () => nativeSelection.current),
      {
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
      },
    );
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
          const available = items.some((item) => item.kind === "audioinput");
          setHasMicrophone(available);
          setDevice((previous) =>
            inputs.some((item) => item.deviceId === previous) ? previous : "",
          );
          setDeviceError(
            available
              ? ""
              : "Nenhum microfone encontrado. Conecte um dispositivo ou use o celular.",
          );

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
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-clinical-border bg-clinical-surface px-3 py-2 text-clinical-text"
    >
      {capture && <RecordingNavigation capture={capture} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant={phase === "recording" ? "danger" : "primary"}
          disabled={
            !capture ||
            phase === "stopping" ||
            remoteRecordingActive ||
            (phase === "idle" &&
              (!connected ||
                needsTranscription ||
                (archiveFormat !== "temporary" && (!hasConsent || !attested || !retentionValid))))
          }
          onClick={() => {
            if (phase !== "idle") void capture?.stop();
            else {
              setDeviceError("");
              sources.current = { microphone: device, display: share };
              nativeSelection.current = useNative;
              if (archiveFormat === "temporary") void capture?.start();
              else if (hasConsent && attested && retentionValid) {
                const format = archiveFormat;
                setAttested(false);
                void capture?.start({
                  sampleRateHz: 16000,
                  channels: 1,
                  encoding: "pcm_s16le",
                  frameDurationMs: 250,
                  ttlSeconds: 300,
                  archive: {
                    consentDocumentId: consentId,
                    format,
                    attested: true,
                    retention:
                      retentionMode === "indefinite"
                        ? { mode: "indefinite", justification: retentionReason.trim() }
                        : { mode: "review", reviewDate, justification: retentionReason.trim() },
                  },
                });
              }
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
        <output className="inline-flex items-center gap-1.5 rounded-full border border-clinical-border px-2.5 py-1 text-xs">
          {phase !== "idle" || remoteRecordingActive ? (
            <WaveBars
              animation={
                phase === "starting" || (remoteRecordingActive && remotePhase === "starting")
                  ? "ping"
                  : phase === "stopping" || (remoteRecordingActive && remotePhase === "stopping")
                    ? "upload"
                    : "think"
              }
              size={18}
              decorative
              className={
                phase === "recording" || (remoteRecordingActive && remotePhase === "recording")
                  ? "text-clinical-danger"
                  : "text-clinical-warning"
              }
            />
          ) : null}
          {!connected
            ? "Desconectado"
            : remoteRecordingActive
              ? remotePhase === "starting"
                ? `Preparando microfone no ${remoteDeviceLabel}…`
                : remotePhase === "stopping"
                  ? `Salvando transcrição do ${remoteDeviceLabel}…`
                  : `Gravando pelo ${remoteDeviceLabel}`
              : {
                  idle: needsTranscription
                    ? "Transcrição não configurada"
                    : hasMicrophone === false
                      ? "Sem microfone"
                      : deviceError
                        ? "Microfone indisponível"
                        : hasMicrophone === null
                          ? "Verificando microfone"
                          : "Microfone disponível",
                  starting: "Abrindo microfone…",
                  recording: "Gravando · você já pode falar",
                  stopping: "Salvando transcrição…",
                }[phase]}
        </output>
      </div>
      {serverNeedsTranscription &&
        (!useNative || primaryPhone) &&
        phase === "idle" &&
        !remoteRecordingActive && <TranscriptionSettingsLink />}
      <MobileCapturePairing encounterId={encounterId} canMintToken={canMintToken} />
      <details className="min-w-0 text-sm open:w-full">
        <summary className="w-fit cursor-pointer rounded px-1 py-1 text-clinical-primary focus-visible:outline-2">
          Opções de gravação
        </summary>
        <div className="mt-2 grid gap-3 rounded-md border border-clinical-border p-3">
          {phase === "idle" && !remoteRecordingActive && (
            <div className="grid gap-2">
              <Field label="Armazenamento do áudio">
                <Select
                  value={archiveFormat}
                  onChange={(event) => {
                    setArchiveFormat(
                      event.target.value === "temporary"
                        ? "temporary"
                        : Schema.decodeUnknownSync(ArchiveAudioFormat)(event.target.value),
                    );
                    setAttested(false);
                  }}
                >
                  <option value="temporary">Temporário — somente transcrição</option>
                  <option value="opus-12">Opus 12 kbps</option>
                  <option value="opus-16">Opus 16 kbps</option>
                  <option value="opus-24">Opus 24 kbps</option>
                  <option value="opus-32">Opus 32 kbps</option>
                  <option value="opus-64">Opus 64 kbps</option>
                  <option value="flac">FLAC — sem perdas</option>
                  <option value="pcm">PCM — WAV</option>
                </Select>
              </Field>
              {archiveFormat !== "temporary" && (
                <>
                  <Field label="PDF de autorização assinada deste atendimento">
                    <Select
                      value={consentId}
                      onChange={(event) => {
                        setConsentId(event.target.value);
                        setAttested(false);
                      }}
                    >
                      <option value="">Selecione um documento autorizado</option>
                      {consentDocuments.map((document) => (
                        <option key={document.id} value={document.id}>
                          {document.title}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Política de guarda do áudio">
                    <Select
                      value={retentionMode}
                      onChange={(event) => {
                        setRetentionMode(event.target.value === "review" ? "review" : "indefinite");
                        setAttested(false);
                      }}
                    >
                      <option value="indefinite">Indefinida — sem expiração programada</option>
                      <option value="review">Revisar necessidade de guarda em uma data</option>
                    </Select>
                  </Field>
                  {retentionMode === "review" && (
                    <Field label="Data de revisão da guarda">
                      <input
                        type="date"
                        value={reviewDate}
                        onChange={(event) => {
                          setReviewDate(event.target.value);
                          setAttested(false);
                        }}
                      />
                    </Field>
                  )}
                  <Field label="Justificativa da guarda">
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={retentionReason}
                      onChange={(event) => {
                        setRetentionReason(event.target.value);
                        setAttested(false);
                      }}
                      className="rounded-md border border-clinical-border bg-clinical-surface p-2"
                    />
                  </Field>
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={attested}
                      onChange={(event) => setAttested(event.target.checked)}
                    />
                    Confirmo que conferi a autorização assinada, informei a finalidade clínica e de
                    defesa de direitos, a política de guarda selecionada e que a recusa não
                    prejudica o atendimento.
                  </label>
                  <p className="text-xs text-clinical-muted">
                    O áudio será documento complementar ao prontuário e será incluído nas cópias. O
                    sistema não valida a assinatura do PDF. Esta opção não permite exclusão
                    automática.
                  </p>
                </>
              )}
            </div>
          )}
          {nativeStatus.data?.enabled && nativeStatus.data.capabilities.transcription && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={phase !== "idle"}
                checked={useNative}
                onChange={(event) => setUseNative(event.target.checked)}
              />
              Transcrever neste computador (Nemotron). O áudio ainda será enviado ao cofre para
              revisão.
            </label>
          )}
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
      </details>
      {primaryPhone || remoteRecordingActive ? (
        <div
          data-testid="desktop-remote-mic-strip"
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle px-3 py-2 text-sm"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Smartphone size={16} className="shrink-0 text-clinical-primary" />
            {remoteRecordingActive ? (
              <Badge tone="red">
                <span className="inline-flex items-center gap-1.5">
                  <WaveBars
                    animation={
                      remotePhase === "starting"
                        ? "ping"
                        : remotePhase === "stopping"
                          ? "upload"
                          : "think"
                    }
                    size={14}
                    decorative
                    className="text-current"
                  />
                  <span>
                    {remotePhase === "starting"
                      ? `Preparando no ${remoteDeviceLabel}`
                      : remotePhase === "stopping"
                        ? `Finalizando no ${remoteDeviceLabel}`
                        : `Gravando pelo ${remoteDeviceLabel}`}
                  </span>
                </span>
              </Badge>
            ) : serverNeedsTranscription ? (
              <Badge tone="amber">Celular conectado</Badge>
            ) : (
              <Badge tone="green">Celular pronto como microfone</Badge>
            )}
            <span className="text-xs text-clinical-muted">
              {remoteRecordingActive
                ? "A transcrição e o status estão sincronizados ao vivo nesta consulta."
                : serverNeedsTranscription
                  ? "Configure a transcrição no servidor para gravar pelo celular."
                  : "Controle a gravação pelo celular ou diretamente por aqui."}
            </span>
          </div>
          {remoteRecordingActive && canStopRemote && remotePhase !== "stopping" ? (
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
              disabled={serverNeedsTranscription}
              onClick={() => client?.sendMicCommand("start", primaryPhone.clientId)}
            >
              <Mic size={14} /> Gravar pelo celular
            </Button>
          ) : null}
        </div>
      ) : null}
      {suggestTranscription &&
        !needsTranscription &&
        phase === "idle" &&
        !remoteRecordingActive &&
        elapsed === 0 && (
          <p className="text-sm text-clinical-muted">
            Inicie a gravação quando a pessoa atendida autorizar a captação.
          </p>
        )}
      {phase === "recording" ? (
        <div className="min-h-7">
          {silenceSeconds >= 8 ? (
            <output
              data-testid="desktop-voice-silence-warning"
              className="block rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-3 py-1.5 text-xs text-clinical-warning-ink"
            >
              Sem captação de voz há {silenceSeconds}s. Confira o microfone selecionado.
            </output>
          ) : null}
        </div>
      ) : null}
      {warning && <output className="text-sm">{warning}</output>}
      {(error || deviceError) && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {error || deviceError}
        </p>
      )}
    </section>
  );
}
