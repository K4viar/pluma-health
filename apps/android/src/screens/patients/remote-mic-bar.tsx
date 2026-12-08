import type { EncounterRealtimeClient, RoomPresence } from "@medsuite/client-runtime/realtime";
import { useEffect, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import type { Hub } from "../../hub";
import { Action, Badge, Message, Section } from "../../ui";
import { VoiceLevelMeter } from "./voice-meter";

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

export function useSyncedDuration(startedAt: string | null | undefined, active: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active || !startedAt) return undefined;
    const sync = () => setNow(Date.now());
    sync();
    const timer = setInterval(sync, 1000);
    return () => clearInterval(timer);
  }, [active, startedAt]);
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
    if (!enabled || !encounterId) return undefined;
    const clientId =
      roomClientId !== null ? `room:${roomClientId}` : `android:${hub.newRequestId()}`;
    let active = true;
    const announce = () => {
      if (!active) return;
      void hub.clinical
        .setActiveEncounter({
          encounterId,
          deviceKind: "mobile",
          clientId,
        })
        .catch(() => undefined);
    };
    announce();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") announce();
    });
    return () => {
      active = false;
      subscription.remove();
      void hub.clinical.clearActiveEncounter({ encounterId, clientId }).catch(() => undefined);
    };
  }, [hub, encounterId, roomClientId, enabled]);
}

export function RemoteMicSyncCard({
  link,
}: {
  link: {
    client: EncounterRealtimeClient | undefined;
    connection: string;
    remoteMicrophones: readonly RoomPresence[];
    remoteRecorder: RoomPresence | undefined;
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
  const primaryMic = remoteMicrophones[0];
  if (!primaryMic && !recordingActive) return null;

  const phase =
    remoteRecorder?.recordingPhase ?? (remoteRecorder?.isRecordingAudio ? "recording" : "idle");
  const deviceLabel = remoteRecorder?.deviceKind === "desktop" ? "computador" : "microfone remoto";

  return (
    <Section subtle title="Microfone sincronizado" icon="mic">
      <View style={styles.row}>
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
          tone={recordingActive ? "red" : "green"}
        >
          {recordingActive
            ? phase === "starting"
              ? `Preparando no ${deviceLabel}`
              : phase === "stopping"
                ? `Finalizando no ${deviceLabel}`
                : `Gravando pelo ${deviceLabel} · ${formatDuration(elapsed)}`
            : "Microfone conectado e pronto"}
        </Badge>
        {recordingActive && phase === "recording" ? (
          <VoiceLevelMeter compact active level={remoteRecorder?.audioLevel ?? 0} />
        ) : null}
      </View>
      <Message muted>
        {recordingActive
          ? "A transcrição ao vivo está sendo sincronizada com este atendimento."
          : "Inicie ou pare a gravação diretamente por aqui ou pelo outro dispositivo."}
      </Message>
      {recordingActive && phase !== "stopping" ? (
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
          onPress={() => client?.sendMicCommand("start", primaryMic.clientId)}
        />
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
