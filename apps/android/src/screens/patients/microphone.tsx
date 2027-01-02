import { idleVoiceCaptureAtom } from "@pluma/client-runtime";
import { consultationAllowsAi } from "@pluma/contracts/clinical/encounter";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { formatEncounterIdentity } from "@pluma/shared/patient-display";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "../../icons";
import { ScalePressable } from "../../motion";
import { ActivityIcon } from "../../activity";
import type { ScreenProps } from "../../navigation";
import { useTheme } from "../../theme";
import { Action, ActionRow, Badge, Banner, EmptyState, Message, Screen, Section } from "../../ui";
import { Row } from "../controls";
import { useEncounterLink, useNeedsTranscription } from "./capture";
import { formatDuration, useSyncedDuration } from "./remote-mic-bar";
import { VoiceLevelMeter } from "./voice-meter";
import { Skeleton } from "../../skeleton";

export function MicrophoneScreen({ hub, user, open, back }: ScreenProps) {
  const { colors } = useTheme();
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const needsTranscription = useNeedsTranscription(hub, canWrite);
  const [pinnedEncounterId, setPinnedEncounterId] = useState<string | null>(null);
  const [lockedEncounterId, setLockedEncounterId] = useState<string | null>(null);
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);

  const activeQuery = useQuery({
    queryKey: ["active-encounter"],
    queryFn: () => hub.clinical.getActiveEncounter(),
    enabled: canWrite,
    staleTime: 5_000,
  });

  const activeState = activeQuery.data;
  const inProgress = activeState?.inProgress ?? [];
  const focused = activeState?.focused ?? null;

  const validPinned =
    pinnedEncounterId && inProgress.some((item) => item.encounterId === pinnedEncounterId)
      ? pinnedEncounterId
      : null;

  const autoTargetId =
    focused?.encounterId ?? (inProgress.length === 1 ? (inProgress[0]?.encounterId ?? null) : null);

  const desiredEncounterId = validPinned ?? autoTargetId;
  const boundEncounterId = lockedEncounterId ?? desiredEncounterId;

  const boundEncounter =
    inProgress.find((item) => item.encounterId === boundEncounterId) ??
    (focused?.encounterId === boundEncounterId ? focused : null);
  const aiBlocked = Boolean(boundEncounter && !consultationAllowsAi(boundEncounter.aiPreference));

  const link = useEncounterLink(
    hub,
    boundEncounterId ?? "",
    Boolean(canWrite && boundEncounterId && (!aiBlocked || lockedEncounterId !== null)),
    true,
    undefined,
    "microphone",
  );

  const stateAtom = link.voice?.state ?? idleVoiceCaptureAtom;
  const subscribe = useCallback(
    (notify: () => void) => hub.atoms.subscribe(stateAtom, notify),
    [hub, stateAtom],
  );
  const snapshot = useCallback(() => hub.atoms.get(stateAtom), [hub, stateAtom]);
  const voiceState = useSyncExternalStore(subscribe, snapshot);
  const localBusy = voiceState.phase !== "idle";

  useEffect(() => {
    const activeId = boundEncounterId;
    return hub.atoms.subscribe(stateAtom, (next) => {
      if (next.phase !== "idle") {
        setLockedEncounterId((current) => current ?? activeId);
      } else {
        setLockedEncounterId(null);
      }
    });
  }, [hub, stateAtom, boundEncounterId]);

  useEffect(() => {
    if (aiBlocked && localBusy) {
      void link.voice?.stop();
    }
  }, [aiBlocked, localBusy, link.voice]);

  const remoteActive = Boolean(link.remoteRecorder) && !localBusy;
  const remoteElapsed = useSyncedDuration(
    link.remoteRecorder?.recordingStartedAt,
    remoteActive &&
      (link.remoteRecorder?.isRecordingAudio ||
        link.remoteRecorder?.recordingPhase === "recording"),
  );

  const pendingSwitch =
    localBusy &&
    !validPinned &&
    focused &&
    boundEncounterId &&
    focused.encounterId !== boundEncounterId
      ? focused
      : null;

  const isFollowingFocused =
    !validPinned && Boolean(focused) && focused?.encounterId === boundEncounterId;

  const workspacePeers = link.peers.filter((peer) => peer.clientRole !== "microphone");
  const allFinals = useMemo(() => Object.values(link.feed.finals), [link.feed.finals]);
  const recentFinals = transcriptExpanded ? allFinals.slice(-12) : allFinals.slice(-3);
  const liveInterims = Object.entries(link.feed.interims);

  if (!canWrite) {
    return (
      <Screen title="Microfone" hideTitle icon="mic">
        <Banner tone="warning">
          Somente perfis com permissão de atendimento clínico podem gravar áudio da consulta.
        </Banner>
        <Action icon="arrow-left" label="Voltar" secondary onPress={back} />
      </Screen>
    );
  }

  const livePhase = localBusy
    ? voiceState.phase
    : remoteActive
      ? (link.remoteRecorder?.recordingPhase ?? "recording")
      : "idle";
  const activeLevel =
    voiceState.phase === "recording"
      ? voiceState.audioLevel
      : (link.remoteRecorder?.audioLevel ?? 0);
  const displayedSeconds = localBusy ? voiceState.elapsed : remoteElapsed;
  const durationText = formatDuration(displayedSeconds);

  const sourceLabel = validPinned
    ? "Consulta selecionada manualmente"
    : isFollowingFocused && focused
      ? focused.sourceDevice === "desktop"
        ? "Seguindo consulta no computador"
        : "Seguindo consulta em outro celular"
      : "Consulta em andamento";

  const aiBlockedMessage =
    boundEncounter?.aiPreference === "manual" || boundEncounter?.aiPreference === "declined"
      ? "Atendimento no modo sem IA — gravação desativada para esta consulta."
      : "Registre a escolha sobre uso de IA no prontuário para liberar a gravação.";

  const statusHeadline = localBusy
    ? {
        idle: "Pronto para gravar",
        starting: "Abrindo microfone…",
        recording: "Gravando e sincronizando ao vivo",
        stopping: "Finalizando e salvando transcrição…",
      }[voiceState.phase]
    : remoteActive
      ? link.remoteRecorder?.recordingPhase === "starting"
        ? "Outro dispositivo está preparando a gravação…"
        : link.remoteRecorder?.recordingPhase === "stopping"
          ? "Finalizando gravação no outro dispositivo…"
          : link.remoteRecorder?.deviceKind === "desktop"
            ? "Gravando pelo computador"
            : "Gravando em outro celular"
      : aiBlocked
        ? aiBlockedMessage
        : needsTranscription
          ? "Configure a transcrição para usar o microfone."
          : link.connection === "connected"
            ? "Microfone pronto para esta consulta"
            : "Conectando à sala da consulta…";

  const buttonLabel = {
    idle: "Iniciar gravação",
    starting: "Cancelar início",
    recording: "Parar gravação",
    stopping: "Finalizando…",
  }[voiceState.phase];

  const buttonDisabled =
    voiceState.phase === "stopping" ||
    remoteActive ||
    (voiceState.phase === "idle" &&
      (aiBlocked || needsTranscription || !link.voice || link.connection !== "connected"));

  const buttonBg =
    voiceState.phase === "recording"
      ? colors.danger
      : voiceState.phase === "starting"
        ? colors.warning
        : colors.primary;

  return (
    <Screen title="Microfone" hideTitle icon="mic">
      {activeQuery.error ? (
        <Section>
          <Banner tone="danger">{activeQuery.error.message}</Banner>
          <Action
            size="sm"
            variant="secondary"
            label="Tentar novamente"
            onPress={() => void activeQuery.refetch()}
          />
        </Section>
      ) : null}

      {pendingSwitch ? (
        <Section subtle title={`Nova consulta aberta: ${pendingSwitch.patientName}`} icon="mic">
          {formatEncounterIdentity(pendingSwitch) ? (
            <Message muted>{formatEncounterIdentity(pendingSwitch)}</Message>
          ) : null}
          <Message muted>
            A gravação atual continua vinculada com segurança a {boundEncounter?.patientName}. Pare
            a gravação para trocar.
          </Message>
          <Action
            variant="danger"
            icon="square"
            label="Parar e trocar"
            disabled={voiceState.phase === "stopping"}
            onPress={() => {
              setPinnedEncounterId(null);
              void link.voice?.stop();
            }}
          />
        </Section>
      ) : null}

      {activeQuery.isPending && !boundEncounter ? (
        <Section>
          <Skeleton format="detail" />
        </Section>
      ) : null}

      {boundEncounter ? (
        <>
          <Section title={boundEncounter.patientName} icon="clipboard-list">
            <View style={styles.badgeRow}>
              {link.connection === "connected" ? (
                <Message muted>
                  {`Sincronizado · ${sourceLabel} · ${
                    boundEncounter.modality === "telemedicine" ? "Telemedicina" : "Presencial"
                  }`}
                </Message>
              ) : (
                <>
                  <Badge dot activity="ping" tone="amber">
                    Conectando…
                  </Badge>
                  <Message muted>
                    {`${sourceLabel} · ${
                      boundEncounter.modality === "telemedicine" ? "Telemedicina" : "Presencial"
                    }`}
                  </Message>
                </>
              )}
            </View>
            {formatEncounterIdentity(boundEncounter) ? (
              <Message muted>{formatEncounterIdentity(boundEncounter)}</Message>
            ) : null}
            {boundEncounter.encounterTitle && boundEncounter.encounterTitle !== "Atendimento" && (
              <Message muted>{boundEncounter.encounterTitle}</Message>
            )}
            <View style={styles.micStage}>
              <View style={styles.micOrbSlot}>
                {livePhase !== "idle" ? (
                  <ActivityIcon
                    kind={
                      livePhase === "starting"
                        ? "listen"
                        : livePhase === "stopping"
                          ? "voice-transfer"
                          : "voice"
                    }
                    size={128}
                    level={activeLevel}
                    color={livePhase === "recording" ? colors.danger : colors.warning}
                    style={styles.pulseRing}
                  />
                ) : null}
                <ScalePressable
                  scaleTo={0.94}
                  disabled={buttonDisabled}
                  accessibilityRole="button"
                  accessibilityLabel={buttonLabel}
                  onPress={() => {
                    if (voiceState.phase === "idle") {
                      if (boundEncounterId) setLockedEncounterId(boundEncounterId);
                      void link.voice?.start();
                    } else {
                      void link.voice?.stop();
                    }
                  }}
                  style={[
                    styles.micButton,
                    {
                      backgroundColor: buttonBg,
                      borderColor: colors.border,
                      opacity: buttonDisabled ? 0.55 : 1,
                    },
                  ]}
                >
                  <Icon
                    name={
                      voiceState.phase === "recording" || voiceState.phase === "starting"
                        ? "square"
                        : "mic"
                    }
                    size={36}
                    color={colors.primaryForeground}
                  />
                </ScalePressable>
              </View>
              <Text style={[styles.duration, { color: colors.text }]}>{durationText}</Text>
              <Text style={[styles.statusHeadline, { color: colors.text }]}>{statusHeadline}</Text>
              {aiBlocked && !localBusy && !remoteActive && (
                <Action
                  secondary
                  label="Registrar uso de IA no prontuário"
                  onPress={() =>
                    open({
                      name: "chart",
                      patientId: boundEncounter.patientId,
                      encounterId: boundEncounter.encounterId,
                      initialTab: "consultation",
                    })
                  }
                />
              )}
              {!aiBlocked && needsTranscription && !localBusy && !remoteActive && (
                <Action
                  secondary
                  label="Configurar transcrição"
                  onPress={() => open({ name: "settings", section: "ai" })}
                />
              )}
              <Text style={[styles.frameMeta, { color: colors.muted }]}>
                {localBusy
                  ? voiceState.queued > 20
                    ? "Envio do áudio atrasado — verifique a conexão"
                    : voiceState.phase === "recording"
                      ? "Áudio conectado · pode bloquear a tela ou sair do app"
                      : "Áudio conectado"
                  : " "}
              </Text>
              <VoiceLevelMeter
                active={voiceState.phase === "recording" || remoteActive}
                level={
                  voiceState.phase === "recording"
                    ? voiceState.audioLevel
                    : (link.remoteRecorder?.audioLevel ?? 0)
                }
                bars={voiceState.phase === "recording" ? voiceState.audioBars : undefined}
                silenceSeconds={voiceState.phase === "recording" ? voiceState.silenceSeconds : 0}
              />
            </View>

            {remoteActive ? (
              <Section subtle>
                <Message strong>
                  {link.remoteRecorder?.deviceKind === "desktop"
                    ? "O computador está gravando esta consulta."
                    : "Outro celular está gravando esta consulta."}
                </Message>
                {link.canStopRemote && link.remoteRecorder?.recordingPhase !== "stopping" ? (
                  <Action
                    size="sm"
                    variant="danger"
                    icon="square"
                    label="Parar gravação"
                    onPress={() =>
                      link.client?.sendMicCommand("stop", link.remoteRecorder?.clientId)
                    }
                  />
                ) : null}
              </Section>
            ) : null}

            {voiceState.warning ? <Banner tone="warning">{voiceState.warning}</Banner> : null}
            {voiceState.error || link.error ? (
              <Banner tone="danger">{voiceState.error ?? link.error}</Banner>
            ) : null}
            <Message muted>
              {workspacePeers.length > 0
                ? `${workspacePeers.length} ${workspacePeers.length === 1 ? "tela" : "telas"} acompanhando esta consulta ao vivo`
                : "Nenhuma outra tela aberta nesta consulta agora"}
            </Message>
            <ActionRow>
              <Action
                size="sm"
                variant="secondary"
                icon="clipboard-list"
                label="Abrir prontuário"
                onPress={() =>
                  open({
                    name: "chart",
                    patientId: boundEncounter.patientId,
                    encounterId: boundEncounter.encounterId,
                    initialTab: "consultation",
                  })
                }
              />
              {validPinned && focused && (
                <Action
                  size="sm"
                  variant="secondary"
                  label="Seguir consulta aberta"
                  disabled={localBusy}
                  onPress={() => setPinnedEncounterId(null)}
                />
              )}
            </ActionRow>
          </Section>

          <Section
            title="Últimas falas transcritas"
            icon="file-text"
            action={
              allFinals.length > 3 ? (
                <Action
                  size="sm"
                  variant="ghost"
                  label={transcriptExpanded ? "Compactar" : `Ver mais (${allFinals.length})`}
                  onPress={() => setTranscriptExpanded((current) => !current)}
                />
              ) : undefined
            }
          >
            {recentFinals.map((turn) => {
              const speakerLabel =
                turn.speaker === "clinician"
                  ? "Médico"
                  : turn.speaker === "patient"
                    ? "Paciente"
                    : turn.speaker === "companion"
                      ? "Acompanhante"
                      : turn.segment
                        ? `Falante ${turn.segment.speakerId}`
                        : "Fala";
              return <Message key={turn.turnId}>{`${speakerLabel}: ${turn.text}`}</Message>;
            })}
            {liveInterims.map(([key, turn]) => (
              <Message key={key} muted>
                {turn.segment
                  ? `Falante ${turn.segment.speakerId} · Ouvindo… ${turn.text}`
                  : `Ouvindo… ${turn.text}`}
              </Message>
            ))}
            {recentFinals.length === 0 && liveInterims.length === 0 ? (
              <Message muted>
                {voiceState.phase === "recording" || remoteActive
                  ? "Aguardando as primeiras falas da consulta…"
                  : "As últimas falas transcritas aparecerão aqui e no prontuário."}
              </Message>
            ) : null}
          </Section>
        </>
      ) : activeQuery.isSuccess && inProgress.length === 0 ? (
        <EmptyState
          icon="mic"
          title="Aguardando consulta aberta"
          action={
            <Action
              size="sm"
              icon="clipboard-list"
              label="Ver atendimentos"
              onPress={() => open({ name: "encounters" })}
            />
          }
        >
          Abra ou inicie um atendimento no computador, na Web ou no app Android. Este celular
          conecta automaticamente assim que a consulta aparecer.
        </EmptyState>
      ) : null}

      {inProgress.length > 0 ? (
        <Section
          title={boundEncounter ? "Consultas em andamento" : "Escolha uma consulta"}
          description={
            localBusy
              ? "Pare a gravação antes de trocar de consulta."
              : "O microfone acompanha a consulta aberta no computador ou a que você escolher aqui."
          }
          icon="clipboard-list"
        >
          {!boundEncounter && needsTranscription && (
            <Action
              secondary
              label="Configurar transcrição"
              onPress={() => open({ name: "settings", section: "ai" })}
            />
          )}
          {inProgress.map((item, index) => {
            const selected = item.encounterId === boundEncounter?.encounterId;
            const isFocused = focused?.encounterId === item.encounterId;
            const focusHint = isFocused
              ? focused?.sourceDevice === "desktop"
                ? "Aberta no computador"
                : "Aberta no celular"
              : item.encounterTitle || "Em andamento";
            const identity = formatEncounterIdentity(item);
            const aiHint = !consultationAllowsAi(item.aiPreference) ? "Sem IA" : "";
            const detailParts = [identity, focusHint, aiHint, selected ? "conectada" : ""].filter(
              Boolean,
            );
            return (
              <Row
                key={item.encounterId}
                avatar={item.patientName}
                title={item.patientName}
                detail={detailParts.join(" · ")}
                last={index === inProgress.length - 1}
                onPress={
                  selected || localBusy ? undefined : () => setPinnedEncounterId(item.encounterId)
                }
              />
            );
          })}
        </Section>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  micStage: { alignItems: "center", gap: 7, paddingVertical: 6 },
  micOrbSlot: {
    width: 128,
    height: 128,
    alignItems: "center",
    justifyContent: "center",
  },
  pulseRing: {
    position: "absolute",
  },
  micButton: {
    width: 78,
    height: 78,
    borderRadius: 39,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  duration: {
    fontSize: 26,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    minWidth: 76,
    textAlign: "center",
  },
  statusHeadline: { fontSize: 13, fontWeight: "600", textAlign: "center" },
  frameMeta: { fontSize: 11, fontVariant: ["tabular-nums"], minHeight: 14, textAlign: "center" },
});
