import type { EncounterRealtimeClient, RoomPresence } from "@pluma/client-runtime/realtime";
import { useEffect } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { useDisplayClock } from "../../display-clock";
import type { Hub } from "../../hub";
import { Action, Badge, Message, Section } from "../../ui";
import { VoiceLevelMeter } from "./voice-meter";
import { useTheme } from "../../theme";

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export function useSyncedDuration(startedAt: string | null | undefined, active: boolean): number {
  const now = useDisplayClock(1000, active && !!startedAt);
  if (!active || !startedAt) return 0;
  const parsed = Date.parse(startedAt);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor((now - parsed) / 1000));
}

export function useReportAndroidActiveEncounter(
  hub: Hub,
  encounterId: string | null,
  roomClientId: number | null,
  enabled: boolean,
) {
  useEffect(() => {
    if (!enabled || !encounterId || roomClientId === null) return undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void hub.clinical
        .setActiveEncounter({
          encounterId,
          deviceKind: "mobile",
          clientId: `room:${roomClientId}`,
        })
        .catch(() => undefined);
    });
    return () => subscription.remove();
  }, [hub, encounterId, roomClientId, enabled]);
}

export function RemoteMicSyncCard({
  link,
  needsTranscription,
}: {
  needsTranscription: boolean;
  link: {
    client: EncounterRealtimeClient | undefined;
    connection: string;
    remoteMicrophones: readonly RoomPresence[];
    remoteRecorder: RoomPresence | undefined;
    canStopRemote: boolean;
  };
}) {
  const { client, remoteMicrophones, remoteRecorder } = link;
  const connected = link.connection === "connected";
  const recordingActive = Boolean(remoteRecorder);
  const elapsed = useSyncedDuration(
    remoteRecorder?.recordingStartedAt,
    recordingActive &&
      (remoteRecorder?.isRecordingAudio || remoteRecorder?.recordingPhase === "recording"),
  );
  const { colors } = useTheme();
  const primaryMic = remoteMicrophones[0];
  if (!primaryMic && !recordingActive)
    return (
      <Section subtle title="Microfone sincronizado" icon="mic">
        <Message muted>Nenhum microfone conectado a este atendimento.</Message>
      </Section>
    );

  const phase =
    remoteRecorder?.recordingPhase ?? (remoteRecorder?.isRecordingAudio ? "recording" : "idle");
  const deviceLabel = remoteRecorder?.deviceKind === "desktop" ? "computador" : "microfone remoto";

  return (
    <Section subtle title="Microfone sincronizado" icon="mic">
      <View style={styles.row}>
        {recordingActive || needsTranscription ? (
          <Badge
            dot
            activity={
              recordingActive
                ? phase === "starting"
                  ? "wave-ping"
                  : phase === "stopping"
                    ? "wave-upload"
                    : "wave"
                : undefined
            }
            tone={recordingActive ? "red" : "amber"}
          >
            {recordingActive
              ? phase === "starting"
                ? `Preparando no ${deviceLabel}`
                : phase === "stopping"
                  ? `Finalizando no ${deviceLabel}`
                  : `Gravando pelo ${deviceLabel}`
              : "Microfone conectado · transcrição não configurada"}
          </Badge>
        ) : (
          <Message muted>Microfone conectado e pronto</Message>
        )}
        {recordingActive && phase === "recording" ? (
          <>
            <Text style={[styles.elapsed, { color: colors.text }]}>{formatDuration(elapsed)}</Text>
            <VoiceLevelMeter compact active level={remoteRecorder?.audioLevel ?? 0} />
          </>
        ) : null}
      </View>
      {(!needsTranscription || recordingActive) && (
        <Message muted>
          {recordingActive
            ? "A transcrição ao vivo está sendo sincronizada com este atendimento."
            : "Inicie ou pare a gravação diretamente por aqui ou pelo outro dispositivo."}
        </Message>
      )}
      {recordingActive && link.canStopRemote && phase !== "stopping" ? (
        <Action
          size="sm"
          variant="danger"
          icon="square"
          label={`Parar gravação do ${deviceLabel}`}
          onPress={() => client?.sendMicCommand("stop", remoteRecorder?.clientId)}
        />
      ) : !recordingActive && primaryMic && connected ? (
        <Action
          size="sm"
          variant="secondary"
          icon="mic"
          label="Gravar pelo microfone conectado"
          disabled={needsTranscription}
          onPress={() => client?.sendMicCommand("start", primaryMic.clientId)}
        />
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  elapsed: {
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    minWidth: 44,
    textAlign: "center",
  },
});
