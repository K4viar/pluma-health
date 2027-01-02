import type { EncounterConnectionState, TranscriptFeed } from "@pluma/client-runtime/realtime";
import { consultationAllowsAi } from "@pluma/contracts/clinical/encounter";
import { roleHasPermission } from "@pluma/contracts/permissions";
import type { ActiveEncounterSummary } from "@pluma/contracts/realtime/encounter-api";
import { formatCpf, formatDate } from "@pluma/shared/patient-display";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowRightLeft,
  ExternalLink,
  Laptop,
  Mic,
  Radio,
  Smartphone,
  Square,
  Wifi,
  WifiOff,
} from "lucide-react";
import { DotCircle, NoiseRings } from "@pluma/ui";
import { useMemo, useState } from "react";
import { Badge, Button, Panel, SectionHeader } from "../../components/ui/primitives";
import { VoiceLevelMeter } from "../../components/voice-level-meter";
import { useAccessScope } from "../../lib/access-scope";
import {
  formatRecordingDuration,
  useActiveEncounterQuery,
  useSyncedElapsedSeconds,
} from "../../lib/active-encounter-sync";
import { getSession, queryKeys } from "../../lib/api";
import { useMicrophoneMode } from "../../lib/microphone-session";
import { RecordingNavigation } from "./recording-navigation";
import { TranscriptionSettingsLink, useNeedsTranscription } from "./transcription-setup";

function encounterIdentityLine(
  item: Pick<ActiveEncounterSummary, "patientBirthDate" | "patientDocumentId">,
): string {
  const parts: string[] = [];
  if (item.patientBirthDate) parts.push(`Nasc. ${formatDate(item.patientBirthDate)}`);
  if (item.patientDocumentId) parts.push(`CPF ${formatCpf(item.patientDocumentId)}`);
  return parts.join(" · ");
}

function connectionBadge(connection: EncounterConnectionState) {
  if (connection === "connected") return { tone: "green" as const, label: "Sincronizado" };
  if (connection === "connecting" || connection === "reconnecting")
    return { tone: "amber" as const, label: "Conectando..." };
  if (connection === "auth-error") return { tone: "red" as const, label: "Acesso encerrado" };
  return { tone: "slate" as const, label: "Aguardando" };
}

export function MicrophoneModePage() {
  const access = useAccessScope();
  const sessionQuery = useQuery({
    queryKey: queryKeys.session,
    queryFn: getSession,
  });
  const role = sessionQuery.data?.user?.role;
  const canWrite = role !== undefined && roleHasPermission(role, "clinical:write");
  const activeQuery = useActiveEncounterQuery(canWrite && !access.blocked);
  const needsTranscription = useNeedsTranscription(canWrite && !access.blocked);
  const activeState = activeQuery.data;
  const inProgress = activeState?.inProgress ?? [];
  const focused = activeState?.focused ?? null;

  const mic = useMicrophoneMode(activeState, canWrite && !access.blocked, access.epoch);
  const remoteActive = Boolean(mic.remoteRecorder) && !mic.localBusy;
  const remoteElapsed = useSyncedElapsedSeconds(
    mic.remoteRecorder?.recordingStartedAt,
    remoteActive &&
      (mic.remoteRecorder?.isRecordingAudio || mic.remoteRecorder?.recordingPhase === "recording"),
  );

  if (!sessionQuery.isLoading && !canWrite) {
    return (
      <div className="mx-auto max-w-xl">
        <Panel>
          <SectionHeader
            title="Função Microfone indisponível"
            description="Somente perfis com permissão de atendimento clínico podem gravar áudio da consulta."
          />
          <Link
            to="/"
            className="btn-primary inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium"
          >
            Voltar ao painel
          </Link>
        </Panel>
      </div>
    );
  }

  const displayedSeconds = mic.localBusy ? mic.voiceState.elapsed : remoteElapsed;
  const durationText = formatRecordingDuration(displayedSeconds);
  const badge = connectionBadge(mic.connection);
  const workspacePeers = mic.peers.filter((peer) => peer.clientRole !== "microphone");
  const boundEncounter = mic.boundEncounter;

  const sourceLabel = mic.isPinned
    ? "Consulta selecionada manualmente"
    : mic.isFollowingFocused && focused
      ? focused.sourceDevice === "desktop"
        ? "Seguindo consulta aberta no computador"
        : "Seguindo consulta aberta em outro celular"
      : "Consulta em andamento";

  const buttonActionLabel = {
    idle: "Iniciar gravação",
    starting: "Cancelar início",
    recording: "Parar gravação",
    stopping: "Finalizando...",
  }[mic.voiceState.phase];

  const aiBlocked = Boolean(boundEncounter && !consultationAllowsAi(boundEncounter.aiPreference));
  const aiBlockedMessage =
    boundEncounter?.aiPreference === "manual" || boundEncounter?.aiPreference === "declined"
      ? "Atendimento no modo sem IA — gravação desativada para esta consulta."
      : "Registre a escolha sobre uso de IA no prontuário para liberar a gravação.";

  const statusHeadline = mic.localBusy
    ? {
        idle: "Pronto para gravar",
        starting: "Abrindo microfone…",
        recording: "Gravando e sincronizando ao vivo",
        stopping: "Finalizando e salvando transcrição...",
      }[mic.voiceState.phase]
    : remoteActive
      ? mic.remoteRecorder?.recordingPhase === "starting"
        ? "Outro dispositivo está preparando a gravação..."
        : mic.remoteRecorder?.recordingPhase === "stopping"
          ? "Finalizando gravação no outro dispositivo..."
          : mic.remoteRecorder?.deviceKind === "desktop"
            ? "Gravando pelo computador"
            : "Gravando em outro celular"
      : aiBlocked
        ? aiBlockedMessage
        : needsTranscription
          ? "Configure a transcrição para usar o microfone."
          : mic.connection === "connected"
            ? "Microfone pronto para esta consulta"
            : "Conectando à sala da consulta...";

  return (
    <div
      className="mx-auto grid w-full max-w-2xl gap-2.5 text-clinical-text md:gap-3"
      data-testid="microphone-mode-page"
    >
      {mic.voice && <RecordingNavigation capture={mic.voice} />}
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h1 className="text-base font-semibold tracking-tight md:text-lg">Função Microfone</h1>
          {boundEncounter ? <Badge tone={badge.tone}>{badge.label}</Badge> : null}
        </div>
        {mic.isPinned && focused ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={mic.localBusy}
            onClick={mic.resumeAutoFollow}
          >
            <ArrowRightLeft size={14} /> Seguir consulta aberta
          </Button>
        ) : null}
      </header>

      {activeQuery.error ? (
        <Panel>
          <p role="alert" className="text-sm text-clinical-danger-ink">
            {activeQuery.error.message}
          </p>
          <div className="mt-2">
            <Button variant="secondary" onClick={() => void activeQuery.refetch()}>
              Tentar novamente
            </Button>
          </div>
        </Panel>
      ) : null}

      {mic.pendingSwitch ? (
        <output
          data-testid="microphone-pending-switch"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-clinical-warning/35 bg-clinical-warning-surface p-3 text-sm text-clinical-warning-ink"
        >
          <div className="min-w-0">
            <p className="font-semibold">
              Outra consulta foi aberta: {mic.pendingSwitch.patientName}
            </p>
            <p className="text-xs opacity-90">
              A gravação atual continua vinculada com segurança a {boundEncounter?.patientName}.
              Pare a gravação para trocar.
            </p>
          </div>
          <Button
            size="sm"
            variant="danger"
            disabled={mic.voiceState.phase === "stopping"}
            onClick={mic.stopAndSwitchToPending}
          >
            Parar e trocar
          </Button>
        </output>
      ) : null}

      {activeQuery.isLoading && !boundEncounter ? (
        <Panel>
          <output className="flex items-center gap-2.5 text-sm text-clinical-muted">
            <DotCircle animation="search" size={20} decorative className="text-clinical-primary" />
            <span>Verificando consultas abertas...</span>
          </output>
        </Panel>
      ) : null}

      {boundEncounter ? (
        <>
          <Panel className="p-2.5 md:p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={mic.isFollowingFocused ? "green" : "blue"}>{sourceLabel}</Badge>
                  <Badge tone="slate">
                    {boundEncounter.modality === "telemedicine" ? "Telemedicina" : "Presencial"}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <h2
                    className="break-words text-sm font-semibold md:text-base"
                    data-testid="microphone-active-patient"
                  >
                    {boundEncounter.patientName}
                  </h2>
                  <span className="truncate text-xs text-clinical-muted">
                    {[
                      encounterIdentityLine(boundEncounter),
                      boundEncounter.encounterTitle || "Atendimento em andamento",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
              </div>
              <Link
                to="/patients/$patientId"
                params={{ patientId: boundEncounter.patientId }}
                search={{ tab: "consulta", encounterId: boundEncounter.encounterId }}
                className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-clinical-border px-2 text-xs font-medium text-clinical-text transition-colors hover:bg-clinical-surface-subtle"
              >
                <ExternalLink size={13} /> Prontuário
              </Link>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-clinical-border/70 pt-1.5 text-[11px] text-clinical-muted">
              {mic.connection === "connected" ? (
                <Wifi size={12} className="text-clinical-success" />
              ) : mic.connection === "connecting" || mic.connection === "reconnecting" ? (
                <DotCircle
                  animation="ping"
                  size={14}
                  decorative
                  className="text-clinical-warning"
                />
              ) : (
                <WifiOff size={12} className="text-clinical-warning" />
              )}
              <span>
                {workspacePeers.length > 0
                  ? `${workspacePeers.length} ${workspacePeers.length === 1 ? "tela" : "telas"} acompanhando esta consulta ao vivo`
                  : "Nenhuma outra tela aberta nesta consulta agora"}
              </span>
            </div>
          </Panel>

          <Panel className="p-3 md:p-3.5">
            <div className="flex flex-col items-center gap-2.5 py-1 text-center">
              {(() => {
                const livePhase = mic.localBusy
                  ? mic.voiceState.phase
                  : remoteActive
                    ? (mic.remoteRecorder?.recordingPhase ?? "recording")
                    : "idle";
                const activeLevel =
                  mic.voiceState.phase === "recording"
                    ? mic.voiceState.audioLevel
                    : (mic.remoteRecorder?.audioLevel ?? 0);
                const ringAnimation =
                  livePhase === "starting"
                    ? "listen"
                    : livePhase === "stopping"
                      ? "transfer"
                      : "voice";
                const ringColorClass =
                  livePhase === "recording" ? "text-clinical-danger" : "text-clinical-warning";
                return (
                  <div className="relative flex size-32 items-center justify-center">
                    {livePhase !== "idle" ? (
                      <NoiseRings
                        animation={ringAnimation}
                        level={Math.max(0.18, activeLevel)}
                        direction="out"
                        size={128}
                        lines={4}
                        amplitude={9}
                        lineWidth={1.5}
                        lineSpacing={4}
                        decorative
                        className={`pointer-events-none absolute inset-0 ${ringColorClass}`}
                      />
                    ) : null}
                    <button
                      type="button"
                      data-testid="microphone-primary-toggle"
                      disabled={
                        mic.voiceState.phase === "stopping" ||
                        remoteActive ||
                        (mic.voiceState.phase === "idle" &&
                          (aiBlocked ||
                            needsTranscription ||
                            !mic.voice ||
                            mic.connection !== "connected"))
                      }
                      onClick={() => {
                        if (mic.voiceState.phase === "idle") mic.startLocal();
                        else mic.stopLocal();
                      }}
                      aria-label={buttonActionLabel}
                      className={`relative grid size-20 cursor-pointer place-items-center rounded-full border-4 font-semibold shadow-md transition-[transform,background-color,border-color,box-shadow] duration-[var(--motion-duration-fast)] active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-clinical-primary disabled:cursor-not-allowed disabled:opacity-60 md:size-22 ${
                        mic.voiceState.phase === "recording"
                          ? "border-clinical-danger/40 bg-clinical-danger text-clinical-primary-foreground hover:opacity-90"
                          : mic.voiceState.phase === "starting"
                            ? "border-clinical-warning/40 bg-clinical-warning text-clinical-primary-foreground"
                            : "border-clinical-primary/30 bg-clinical-primary text-clinical-primary-foreground hover:bg-clinical-primary-hover"
                      }`}
                    >
                      {mic.voiceState.phase === "recording" ||
                      mic.voiceState.phase === "starting" ? (
                        <Square size={24} />
                      ) : (
                        <Mic size={28} />
                      )}
                    </button>
                  </div>
                );
              })()}

              <div className="space-y-0.5">
                <output
                  data-testid="microphone-duration"
                  aria-label="Duração da gravação"
                  className="block text-2xl leading-tight font-semibold tracking-tight tabular-nums"
                >
                  {durationText}
                </output>
                <output
                  data-testid="microphone-status"
                  className="block text-xs font-medium text-clinical-text md:text-sm"
                >
                  {statusHeadline}
                </output>
                {aiBlocked && !mic.localBusy && !remoteActive ? (
                  <Link
                    to="/patients/$patientId"
                    params={{ patientId: boundEncounter.patientId }}
                    search={{ tab: "consulta", encounterId: boundEncounter.encounterId }}
                    className="mt-1 inline-flex min-h-8 items-center gap-1 rounded-md border border-clinical-border px-2.5 text-xs font-medium text-clinical-text transition-colors hover:bg-clinical-surface-subtle"
                  >
                    Registrar uso de IA no prontuário
                  </Link>
                ) : null}
                {!aiBlocked && needsTranscription && !mic.localBusy && !remoteActive && (
                  <TranscriptionSettingsLink />
                )}
                {mic.localBusy ? (
                  <p className="text-[11px] text-clinical-muted tabular-nums">
                    {mic.voiceState.queued > 20
                      ? "Envio do áudio atrasado — verifique a conexão"
                      : "Áudio conectado"}
                  </p>
                ) : null}
              </div>

              <VoiceLevelMeter
                active={mic.voiceState.phase === "recording" || remoteActive}
                level={
                  mic.voiceState.phase === "recording"
                    ? mic.voiceState.audioLevel
                    : (mic.remoteRecorder?.audioLevel ?? 0)
                }
                bars={mic.voiceState.phase === "recording" ? mic.voiceState.audioBars : undefined}
                silenceSeconds={
                  mic.voiceState.phase === "recording" ? mic.voiceState.silenceSeconds : 0
                }
              />

              {remoteActive ? (
                <div
                  className="flex flex-wrap items-center justify-center gap-2 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface px-2.5 py-1.5 text-xs text-clinical-danger-ink"
                  data-testid="microphone-remote-recording-banner"
                >
                  <Radio size={14} />
                  <span>
                    {mic.remoteRecorder?.deviceKind === "desktop"
                      ? "O computador está gravando esta consulta."
                      : "Outro celular está gravando esta consulta."}
                  </span>
                  {mic.canStopRemote && mic.remoteRecorder?.recordingPhase !== "stopping" ? (
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() =>
                        mic.client?.sendMicCommand("stop", mic.remoteRecorder?.clientId)
                      }
                    >
                      Parar gravação
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {mic.remoteStartRequested && mic.voiceState.phase === "idle" ? (
                <output
                  data-testid="microphone-remote-start-prompt"
                  className="block rounded-md border border-clinical-warning/35 bg-clinical-warning-surface px-2.5 py-1.5 text-xs text-clinical-warning-ink"
                >
                  O computador pediu para iniciar a gravação. Toque no botão do microfone acima para
                  autorizar neste navegador.
                </output>
              ) : null}

              <output className="text-[11px] text-clinical-muted">
                {mic.voiceState.wakeLock === "active"
                  ? "Tela mantida ativa durante a gravação."
                  : mic.voiceState.wakeLock === "unavailable"
                    ? "Mantenha a tela ligada durante a gravação."
                    : "Tela ativa automaticamente durante a gravação."}
              </output>

              {mic.voiceState.warning ? (
                <output className="text-sm text-clinical-warning-ink">
                  {mic.voiceState.warning}
                </output>
              ) : null}

              {mic.voiceState.error || mic.error ? (
                <p role="alert" className="text-sm text-clinical-danger-ink">
                  {mic.voiceState.error ?? mic.error}
                </p>
              ) : null}
            </div>
          </Panel>

          <LiveTranscriptCard
            interims={mic.interims}
            finals={mic.finals}
            liveRecording={mic.voiceState.phase === "recording" || remoteActive}
          />
        </>
      ) : activeQuery.isSuccess && inProgress.length === 0 ? (
        <Panel>
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <span className="grid size-14 place-items-center rounded-full bg-clinical-surface-subtle text-clinical-primary">
              <Mic size={26} />
            </span>
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Aguardando consulta aberta</h2>
              <p className="max-w-md text-sm text-clinical-muted">
                Abra ou inicie um atendimento no computador, na Web ou no app Android. Este celular
                conecta automaticamente assim que a consulta aparecer.
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <Link
                to="/encounters"
                className="btn-primary inline-flex min-h-10 items-center rounded-md px-3 text-sm font-medium"
              >
                Ver atendimentos
              </Link>
            </div>
          </div>
        </Panel>
      ) : null}

      {inProgress.length > 0 ? (
        <Panel>
          <SectionHeader
            title={boundEncounter ? "Consultas em andamento" : "Escolha uma consulta"}
            description={
              mic.localBusy
                ? "Pare a gravação antes de trocar de consulta."
                : "O microfone acompanha a consulta aberta no computador ou a que você escolher aqui."
            }
          />
          {!boundEncounter && needsTranscription && <TranscriptionSettingsLink />}
          <ul className="grid gap-2">
            {inProgress.map((item) => {
              const selected = item.encounterId === boundEncounter?.encounterId;
              const isFocused = focused?.encounterId === item.encounterId;
              return (
                <li
                  key={item.encounterId}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 transition-colors ${
                    selected
                      ? "border-clinical-primary bg-clinical-primary/5"
                      : "border-clinical-border bg-clinical-surface"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{item.patientName}</span>
                      {isFocused ? (
                        <Badge tone="green">
                          {focused?.sourceDevice === "desktop" ? (
                            <span className="inline-flex items-center gap-1">
                              <Laptop size={12} /> Aberta no computador
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1">
                              <Smartphone size={12} /> Aberta no celular
                            </span>
                          )}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-clinical-muted">
                      {[
                        encounterIdentityLine(item),
                        item.encounterTitle || "Atendimento em andamento",
                        !consultationAllowsAi(item.aiPreference) ? "Sem IA" : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={selected ? "secondary" : "primary"}
                    disabled={selected || mic.localBusy}
                    onClick={() => mic.pinEncounter(item.encounterId)}
                  >
                    {selected ? "Conectada" : "Usar aqui"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}
    </div>
  );
}

const transcriptSpeakerLabels = {
  clinician: "Médico",
  patient: "Paciente",
  companion: "Acompanhante",
  other: "Outro",
  unknown: "Falante",
} as const;

function LiveTranscriptCard({
  interims,
  finals,
  liveRecording,
}: Pick<TranscriptFeed, "finals" | "interims"> & { liveRecording: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const live = Object.entries(interims);
  const allFinals = useMemo(() => Object.values(finals), [finals]);
  const visibleFinals = expanded ? allFinals.slice(-12) : allFinals.slice(-3);
  const hasMore = allFinals.length > 3;

  return (
    <Panel className="p-2.5 md:p-3">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <h2 className="text-xs font-semibold text-clinical-text md:text-sm">
            Últimas falas transcritas
          </h2>
          {liveRecording ? <Badge tone="red">Ao vivo</Badge> : null}
          {allFinals.length > 0 ? (
            <Badge tone="slate">
              {allFinals.length} {allFinals.length === 1 ? "fala" : "falas"}
            </Badge>
          ) : null}
        </div>
        {hasMore ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? "Compactar" : `Ver mais (${allFinals.length})`}
          </Button>
        ) : null}
      </div>
      <div
        className={`mt-2 space-y-1.5 overflow-y-auto break-words text-xs md:text-sm ${
          expanded ? "max-h-64" : "max-h-32"
        }`}
        data-testid="microphone-transcript-feed"
      >
        {visibleFinals.map((turn) => {
          const speakerName =
            turn.speaker !== "unknown"
              ? transcriptSpeakerLabels[turn.speaker]
              : turn.segment
                ? `Falante ${turn.segment.speakerId}`
                : "Fala";
          return (
            <div
              key={turn.turnId}
              className="rounded-md bg-clinical-surface-subtle px-2.5 py-1.5 text-clinical-text"
            >
              <span className="mr-1.5 text-[11px] font-semibold text-clinical-primary">
                {speakerName}
              </span>
              <span>{turn.text}</span>
            </div>
          );
        })}
        {live.map(([key, turn]) => (
          <div
            key={key}
            className="rounded-md border border-dashed border-clinical-primary/40 bg-clinical-primary/5 px-2.5 py-1.5 text-clinical-muted italic"
          >
            <span className="mr-1.5 text-[11px] font-semibold not-italic text-clinical-primary">
              {turn.segment ? `Falante ${turn.segment.speakerId} · Ouvindo` : "Ouvindo..."}
            </span>
            <span>{turn.text}</span>
          </div>
        ))}
        {visibleFinals.length === 0 && live.length === 0 ? (
          <p className="text-xs text-clinical-muted">
            {liveRecording
              ? "Aguardando as primeiras falas da consulta..."
              : "As últimas falas transcritas aparecerão aqui em prévia compacta e no prontuário ao mesmo tempo."}
          </p>
        ) : null}
      </div>
    </Panel>
  );
}
