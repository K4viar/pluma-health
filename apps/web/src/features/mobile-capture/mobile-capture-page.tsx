import { useConsultationAiChoice } from "../../lib/use-consultation-ai-choice";
import { useAtomValue } from "@effect/atom-react";
import { idleVoiceCaptureAtom, type VoiceCapture } from "@pluma/client-runtime";
import type {
  EncounterConnectionState,
  EncounterRealtimeClient,
  TranscriptFeed,
} from "@pluma/client-runtime/realtime";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { parseCaptureLink } from "@pluma/client-runtime/connection";
import { DotCircle, WaveBars } from "@pluma/ui";
import { useQuery } from "@tanstack/react-query";
import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { createClinicalEditorExtensions } from "../../components/clinical-editor";
import { Button } from "../../components/ui/primitives";
import { VoiceLevelMeter } from "../../components/voice-level-meter";
import { useAccessScope } from "../../lib/access-scope";
import { androidAppLink } from "../../lib/android-app-link";
import { connectionRegistry, getActiveApiBaseUrl } from "../../lib/api/client";
import { queryKeys } from "../../lib/api/query-keys";
import { getSession } from "../../lib/api/session";
import { createCaptureSession } from "./capture-session";
import { RecordingNavigation } from "./recording-navigation";
import { TranscriptionSettingsLink, useNeedsTranscription } from "./transcription-setup";
import { ErrorNotice } from "../ui-feedback";

const panel =
  "soft-shadow min-w-0 space-y-3 rounded-lg border border-clinical-border bg-clinical-surface p-4";
const muted = "text-sm text-clinical-muted";

function connectionLabel(connection: EncounterConnectionState) {
  if (connection === "connected") return "Conectado";
  if (connection === "connecting" || connection === "reconnecting") return "Reconectando";
  return "Offline";
}

function getSocketBaseUrl() {
  return connectionRegistry.getActive()?.wsBaseUrl ?? getActiveApiBaseUrl();
}

export function MobileCapturePage({
  encounterId,
  captureToken,
}: {
  encounterId: string;
  captureToken: string | null;
}) {
  const baseUrl = useSyncExternalStore(connectionRegistry.subscribe, getSocketBaseUrl);
  const access = useAccessScope();
  return (
    <EncounterCapture
      key={JSON.stringify([
        baseUrl,
        encounterId,
        captureToken,
        captureToken === null ? access.epoch : null,
      ])}
      encounterId={encounterId}
      baseUrl={baseUrl}
      captureToken={captureToken}
    />
  );
}

function EncounterCapture({
  encounterId,
  baseUrl,
  captureToken,
}: {
  encounterId: string;
  baseUrl: string;
  captureToken: string | null;
}) {
  const paired = captureToken !== null;
  const captureUrl = `${window.location.origin}/capture/${encounterId}?captureToken=${captureToken}`;
  const appCapture =
    paired && /Android/iu.test(navigator.userAgent) && parseCaptureLink(captureUrl);
  const capture = useMemo(
    () => createCaptureSession({ baseUrl, encounterId, captureToken }),
    [baseUrl, encounterId, captureToken],
  );
  const { client, voice, connection, error, interims, finals } = useAtomValue(capture.state);
  const session = useQuery({
    queryKey: queryKeys.session,
    queryFn: getSession,
    enabled: !paired,
  });
  const role = session.data?.user?.role;
  const clinician = role !== undefined && roleHasPermission(role, "clinical:write");
  const aiChoice = useConsultationAiChoice(!paired && clinician ? encounterId : undefined);
  const encounter = aiChoice.query;
  // A QR grant has no chart read permission; the hub validates its choice and session.
  const manual = !paired && clinician && encounter.isSuccess && !aiChoice.permission;
  const canWrite = paired || (clinician && !!aiChoice.permission);
  const needsTranscription = useNeedsTranscription(!paired && canWrite);
  const binding = paired ? "paired" : clinician ? aiChoice.permission : role !== undefined;
  useEffect(() => (binding ? capture.mount() : undefined), [capture, binding]);

  if (manual) {
    const completed = encounter.data.consultation.status === "completed";
    return (
      <section className={panel} aria-label="Captura móvel">
        <p>
          {completed
            ? "Este atendimento já foi concluído. Não é possível gravar nesta captura."
            : "Este atendimento está no modo sem IA. Continue na evolução manual no computador."}
        </p>
        <a
          href="/"
          className="inline-flex min-h-11 w-fit items-center rounded-md px-2 font-medium text-clinical-primary underline underline-offset-2"
        >
          Voltar ao início
        </a>
      </section>
    );
  }
  if (encounter.isError) {
    return (
      <section className={panel} aria-label="Captura móvel">
        <ErrorNotice
          error={encounter.error}
          message="Não foi possível abrir este atendimento para captura."
          onRetry={() => void encounter.refetch()}
        />
        <a
          href="/"
          className="inline-flex min-h-11 w-fit items-center rounded-md px-2 font-medium text-clinical-primary underline underline-offset-2"
        >
          Voltar ao início
        </a>
      </section>
    );
  }

  if (paired && connection === "auth-error") {
    return (
      <section className={panel} aria-label="Captura móvel">
        <p role="alert">
          Sessão de captura expirada. Gere um novo QR Code no computador e escaneie novamente para
          continuar.
        </p>
        <Button type="button" variant="secondary" onClick={() => window.location.reload()}>
          Recarregar esta página
        </Button>
      </section>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-4xl gap-4 text-clinical-text">
      <header className="space-y-1">
        <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text">
          Captura móvel
        </h1>
        {appCapture ? (
          <a
            className="btn-primary inline-flex w-fit items-center rounded-md px-3 py-2"
            href={androidAppLink("capture", captureUrl)}
          >
            Abrir no app Android
          </a>
        ) : null}
      </header>
      <AudioControls
        capture={voice}
        canRecord={canWrite && !needsTranscription}
        disabledReason={
          needsTranscription
            ? "A gravação está indisponível porque a transcrição ainda não foi configurada."
            : !canWrite
              ? "A gravação está indisponível neste atendimento (sem autorização de IA ou sem permissão de escrita)."
              : undefined
        }
        {...(!paired && { confirmCanRecord: aiChoice.confirm })}
        connection={connection}
        connectionError={error}
      />
      {needsTranscription && <TranscriptionSettingsLink />}
      {client ? (
        <div
          className={paired && connection !== "connected" ? "hidden" : "grid gap-4 xl:grid-cols-2"}
        >
          <QuickNotes client={client} editable={canWrite && connection === "connected"} />
          <TranscriptPreview capture={voice} interims={interims} finals={finals} />
        </div>
      ) : null}
    </div>
  );
}

function AudioControls({
  capture,
  canRecord,
  disabledReason,
  confirmCanRecord,
  connection,
  connectionError,
}: {
  capture: VoiceCapture | undefined;
  canRecord: boolean;
  disabledReason?: string | undefined;
  confirmCanRecord?: () => Promise<boolean>;
  connection: EncounterConnectionState;
  connectionError: string | undefined;
}) {
  const {
    phase,
    error,
    warning,
    queued,
    acked,
    elapsed,
    wakeLock,
    audioLevel,
    audioBars,
    silenceSeconds,
  } = useAtomValue(capture?.state ?? idleVoiceCaptureAtom);
  const timer = [Math.floor(elapsed / 60), elapsed % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  const buttonLabel = {
    idle: "Iniciar gravação",
    starting: "Cancelar início da gravação",
    recording: "Parar gravação",
    stopping: "Finalizando gravação…",
  }[phase];

  return (
    <section className={panel} aria-label="Gravação de áudio">
      {capture && <RecordingNavigation capture={capture} />}
      <div data-testid="mobile-audio-status" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Gravação de áudio</h2>
          <output className="inline-flex items-center gap-1.5 rounded-full border border-clinical-border bg-clinical-surface-subtle px-3 py-1 text-sm font-medium text-clinical-text">
            {connection === "connecting" || connection === "reconnecting" ? (
              <DotCircle animation="ping" size={14} decorative className="text-clinical-warning" />
            ) : null}
            {connectionLabel(connection)}
          </output>
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm tabular-nums">
          <div>
            <dt className={muted}>Duração</dt>
            <dd>{timer}</dd>
          </div>
          <div>
            <dt className={muted}>Quadros em fila</dt>
            <dd>{queued}</dd>
          </div>
          <div>
            <dt className={muted}>Quadros confirmados</dt>
            <dd>{acked}</dd>
          </div>
        </dl>
      </div>
      <Button
        type="button"
        data-testid="mobile-audio-toggle"
        className="min-h-12 w-full sm:w-auto"
        variant={phase === "recording" ? "danger" : "primary"}
        disabled={
          phase === "stopping" || (phase === "idle" && (!canRecord || connection !== "connected"))
        }
        onClick={async () => {
          if (phase !== "idle") {
            await capture?.stop();
            return;
          }
          if (canRecord && (!confirmCanRecord || (await confirmCanRecord())))
            await capture?.start();
        }}
      >
        {buttonLabel}
      </Button>
      <div className="flex min-h-6 items-center">
        {phase === "idle" && disabledReason ? (
          <p className="text-sm text-clinical-muted">{disabledReason}</p>
        ) : phase === "idle" && connection !== "connected" ? (
          <p className="text-sm text-clinical-muted">Aguardando conexão para liberar a gravação.</p>
        ) : null}
      </div>
      {phase !== "idle" ? (
        <output className="flex items-center gap-2.5 text-sm font-medium text-clinical-text">
          <WaveBars
            animation={phase === "starting" ? "ping" : phase === "stopping" ? "upload" : "think"}
            size={24}
            decorative
            className={phase === "recording" ? "text-clinical-danger" : "text-clinical-warning"}
          />
          <span>
            {phase === "starting"
              ? "Abrindo microfone…"
              : phase === "stopping"
                ? "Finalizando e salvando transcrição…"
                : "Gravando · você já pode falar"}
          </span>
        </output>
      ) : null}
      <VoiceLevelMeter
        active={phase === "recording"}
        level={audioLevel}
        bars={audioBars}
        silenceSeconds={silenceSeconds}
      />
      <output data-testid="mobile-wakelock-notice" className={"block " + muted}>
        {wakeLock === "active"
          ? "Tela mantida ativa durante a gravação."
          : wakeLock === "unavailable"
            ? "Mantenha a tela ligada durante a gravação."
            : "A tela será mantida ativa quando possível durante a gravação."}
      </output>
      {warning && <output className="block text-sm">{warning}</output>}
      {error || connectionError ? (
        <ErrorNotice
          error={error ?? connectionError}
          message="A captura encontrou um problema. Confira a conexão e o microfone antes de gravar novamente."
        />
      ) : null}
    </section>
  );
}

function QuickNotes({ client, editable }: { client: EncounterRealtimeClient; editable: boolean }) {
  const editor = useEditor(
    {
      extensions: createClinicalEditorExtensions(client.doc, "default", {
        placeholder: "Anotações rápidas sincronizadas com o prontuário...",
      }),
      editable: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Anotações rápidas",
          "aria-multiline": "true",
          "data-testid": "mobile-quick-notes",
          class:
            "clinical-content min-h-32! break-words rounded-md border border-clinical-border p-3 text-base",
        },
      },
    },
    [client],
  );

  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editor, editable]);

  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">Anotações rápidas</h2>
      <EditorContent editor={editor} />
    </section>
  );
}

function TranscriptPreview({
  capture,
  interims,
  finals,
}: Pick<TranscriptFeed, "finals" | "interims"> & { capture: VoiceCapture | null | undefined }) {
  const { phase } = useAtomValue(capture?.state ?? idleVoiceCaptureAtom);
  const live = Object.entries(interims);
  const recent = useMemo(() => Object.values(finals).slice(-4), [finals]);
  return (
    <section className={panel} data-testid="mobile-transcript-preview">
      <h2 className="text-lg font-semibold">Transcrição ao vivo</h2>
      <div className="max-h-40 space-y-2 overflow-auto break-words text-sm">
        {recent.map((turn) => (
          <p key={turn.turnId}>
            {turn.segment ? (
              <span className="font-medium">Falante {turn.segment.speakerId} · </span>
            ) : null}
            {turn.text}
          </p>
        ))}
        {live.map(([key, turn]) => (
          <p className={muted} key={key}>
            {turn.segment ? `Falante ${turn.segment.speakerId} · Prévia · ` : null}
            {turn.text}
          </p>
        ))}
        {live.length === 0 && recent.length === 0 ? (
          phase === "recording" ? (
            <p className={`inline-flex items-center gap-2 ${muted}`}>
              <WaveBars animation="idle" size={16} decorative className="text-clinical-primary" />
              <span>Aguardando transcrição.</span>
            </p>
          ) : (
            <p className={muted}>Aguardando transcrição.</p>
          )
        ) : null}
      </div>
    </section>
  );
}
