import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { AppState, BackHandler, View } from "react-native";
import { idleVoiceCaptureAtom } from "@pluma/client-runtime";
import type { Hub } from "./hub";
import { Action, Badge, ClinicalVisibility, Message, Screen, Section } from "./ui";
import { ClinicalAlerts } from "./clinical-alert";
import { SharedNote, useEncounterLink } from "./screens/patients/capture";

export function ScopedCapture({
  hub,
  encounterId,
  captureToken,
  close,
}: {
  hub: Hub;
  encounterId: string;
  captureToken: string;
  close: () => void;
}) {
  const [foreground, setForeground] = useState(AppState.currentState === "active");
  const { client, voice, connection, feed, error } = useEncounterLink(
    hub,
    encounterId,
    true,
    true,
    captureToken,
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setForeground(s === "active"));
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      void hub.afterCapture(close);
      return true;
    });
    return () => {
      back.remove();
      sub.remove();
    };
  }, [close, hub]);
  const atom = voice?.state ?? idleVoiceCaptureAtom;
  const subscribe = useCallback(
    (listener: () => void) => hub.atoms.subscribe(atom, listener),
    [hub, atom],
  );
  const current = useCallback(() => hub.atoms.get(atom), [hub, atom]);
  const audio = useSyncExternalStore(subscribe, current);
  const connected = connection === "connected";
  return (
    <ClinicalVisibility.Provider value={foreground && connected}>
      {!foreground && (
        <Screen title="Gravar atendimento">
          <Message>
            {audio.phase !== "idle"
              ? "Gravação ativa em segundo plano."
              : "Captura oculta em segundo plano."}
          </Message>
        </Screen>
      )}
      <View
        style={{ flex: 1, display: foreground ? "flex" : "none" }}
        importantForAccessibility={foreground ? "auto" : "no-hide-descendants"}
      >
        <Screen title="Gravar atendimento" icon="mic">
          <Section title="Atendimento vinculado pelo QR" icon="link-2">
            <Message>{hub.origin}</Message>
            {connected ? (
              <Message muted>Conectado</Message>
            ) : (
              <Badge
                dot
                activity={connection === "auth-error" ? undefined : "ping"}
                tone={connection === "auth-error" ? "red" : "amber"}
              >
                {connection === "auth-error" ? "Acesso encerrado" : "Aguardando conexão"}
              </Badge>
            )}
            {connection === "auth-error" && (
              <Message error>
                O acesso expirou ou foi revogado. Gere outro QR no computador da clínica.
              </Message>
            )}
            {!!error && <Message error>{error}</Message>}
            {!!audio.error && audio.error !== error && <Message error>{audio.error}</Message>}
            {!!audio.warning && <Message>{audio.warning}</Message>}
            {connected && voice && (
              <>
                <Action
                  label={
                    audio.phase === "idle"
                      ? "Iniciar gravação"
                      : audio.phase === "starting"
                        ? "Cancelar início"
                        : audio.phase === "stopping"
                          ? "Finalizando gravação…"
                          : "Parar gravação"
                  }
                  icon={audio.phase === "idle" ? "mic" : "square"}
                  variant={audio.phase === "idle" ? "primary" : "danger"}
                  disabled={audio.phase === "stopping"}
                  onPress={() => {
                    if (audio.phase === "idle") void voice.start();
                    else void voice.stop();
                  }}
                />
                {audio.phase === "starting" && (
                  <Message activity="wave-ping">Abrindo microfone…</Message>
                )}
                {audio.phase === "recording" && (
                  <Message activity="wave">Gravando · você já pode falar</Message>
                )}
                {audio.phase === "stopping" && (
                  <Message activity="wave-upload">Finalizando gravação…</Message>
                )}
                {audio.phase === "recording" && (
                  <Message>
                    {`Gravando há ${String(Math.floor(audio.elapsed / 60)).padStart(2, "0")}:${String(audio.elapsed % 60).padStart(2, "0")}`}
                    {audio.queued > 0 ? " · enviando áudio…" : ""}
                  </Message>
                )}
              </>
            )}
          </Section>
          {connected && client && (
            <>
              <ClinicalAlerts>
                <SharedNote client={client} editable />
              </ClinicalAlerts>
              <Section title="Transcrição" icon="message-square">
                {Object.entries(feed.finals)
                  .filter(([, v]) => v.encounterId === encounterId)
                  .map(([k, v]) => (
                    <Message key={k}>{v.text}</Message>
                  ))}
                {Object.entries(feed.interims)
                  .filter(([, v]) => v.encounterId === encounterId)
                  .map(([k, v]) => (
                    <Message key={k}>{v.text}</Message>
                  ))}
                {!Object.keys(feed.finals).length && !Object.keys(feed.interims).length && (
                  <Message>Aguardando transcrição.</Message>
                )}
              </Section>
            </>
          )}
          <Action
            secondary
            label="Encerrar captura e sair"
            onPress={() => void hub.afterCapture(close)}
          />
        </Screen>
      </View>
    </ClinicalVisibility.Provider>
  );
}
