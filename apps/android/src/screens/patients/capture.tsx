import { consultationAllowsAi } from "@medsuite/contracts/consultation";
import {
  idleVoiceCaptureAtom,
  type VoiceCapture,
  type VoiceCapturePlatform,
} from "@medsuite/client-runtime";
import {
  createEncounterRealtimeClient,
  encounterTranscriptTimeline,
  initialTranscriptFeed,
  summarizeEncounterPeers,
  updateTranscriptFeed,
  type EncounterConnectionState,
  type EncounterRealtimeClient,
  type RoomPresence,
  type TranscriptFeed,
} from "@medsuite/client-runtime/realtime";
import { roleHasPermission } from "@medsuite/contracts/permissions";
import type { TranscriptSpeaker } from "@medsuite/contracts/realtime/audio-stream";
import type { EncounterClientRole } from "@medsuite/contracts/realtime/protocol";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import {
  AppState,
  DeviceEventEmitter,
  NativeModules,
  PermissionsAndroid,
  ScrollView,
} from "react-native";
import type { Hub } from "../../hub";
import type { ScreenProps } from "../../navigation";
import { Action, Badge, Message, Screen, Section } from "../../ui";
import { appendNoteBlock } from "./note-edit";
import { SharedNote } from "./shared-note";

export const nativeCapturePrint: {
  startCapture(): Promise<void>;
  stopCapture(): void;
  print(title: string, text: string): Promise<void>;
  cancelPrint(): void;
} = NativeModules.PepCapturePrint;

const openNativeMicrophone: VoiceCapturePlatform["openMicrophone"] = async ({
  signal,
  onFrame,
  onError,
}) => {
  const permission = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  signal.throwIfAborted();
  if (permission !== PermissionsAndroid.RESULTS.GRANTED)
    throw new Error("Permita o uso do microfone nas configurações do Android.");
  let startPending: Promise<void> | undefined;
  let closed = false;
  const frames = DeviceEventEmitter.addListener("pep.capture.pcm", (frame: unknown) => {
    if (closed || signal.aborted || typeof frame !== "string") return;
    const pcm = Uint8Array.from(atob(frame), (character) => character.charCodeAt(0));
    onFrame(pcm);
    pcm.fill(0);
  });
  const errors = DeviceEventEmitter.addListener("pep.capture.error", (message: unknown) => {
    if (!closed && !signal.aborted && typeof message === "string") onError(message);
  });
  return {
    start() {
      if (closed || signal.aborted) return;
      startPending = nativeCapturePrint.startCapture();
      void startPending.catch((error: unknown) => {
        if (!closed && !signal.aborted)
          onError(error instanceof Error ? error.message : "Não foi possível abrir o microfone.");
      });
    },
    async stop() {
      if (closed) return;
      closed = true;
      frames.remove();
      errors.remove();
      await startPending?.catch(() => undefined);
      nativeCapturePrint.stopCapture();
    },
  };
};

type EncounterLinkState = {
  client: EncounterRealtimeClient | undefined;
  voice: VoiceCapture | undefined;
  connection: EncounterConnectionState;
  feed: TranscriptFeed;
  peers: readonly RoomPresence[];
  remoteMicrophones: readonly RoomPresence[];
  remoteRecorder: RoomPresence | undefined;
  recording: boolean;
  error: string;
};

const idleEncounterLink: EncounterLinkState = {
  client: undefined,
  voice: undefined,
  connection: "idle",
  feed: initialTranscriptFeed,
  peers: [],
  remoteMicrophones: [],
  remoteRecorder: undefined,
  recording: false,
  error: "",
};

function createEncounterLinkStore(
  hub: Hub,
  encounterId: string,
  enabled: boolean,
  enableAudio: boolean,
  captureToken?: string,
  clientRole?: EncounterClientRole,
) {
  let value = idleEncounterLink;
  let stop: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const publish = (next: EncounterLinkState) => {
    value = next;
    for (const listener of listeners) listener();
  };
  const start = () => {
    const role: EncounterClientRole = clientRole ?? (enableAudio ? "microphone" : "workspace");
    const realtime = createEncounterRealtimeClient({
      baseUrl: hub.origin,
      http: hub.http,
      encounterId,
      deviceKind: "mobile",
      clientRole: role,
      ...(captureToken !== undefined && { captureToken }),
    });
    const capture = enableAudio
      ? hub.makeVoiceCapture(realtime, { openMicrophone: openNativeMicrophone })
      : undefined;
    publish({ ...idleEncounterLink, client: realtime, voice: capture });
    const peerMap = new Map<number, RoomPresence>();
    const syncPeers = () => {
      const summary = summarizeEncounterPeers([...peerMap.values()]);
      publish({ ...value, ...summary });
    };
    const presence = realtime.onPresence((peer) => {
      if (peer.clientId === realtime.doc.clientID) return;
      if (peer.status === "disconnected") peerMap.delete(peer.clientId);
      else peerMap.set(peer.clientId, peer);
      syncPeers();
    });
    const commands = realtime.onMicCommand((command) => {
      if (!capture) return;
      if (command.action === "stop") void capture.stop();
      else if (command.action === "start") void capture.start();
    });
    const state = realtime.onConnectionStateChange((next) => {
      if (next !== "connected") peerMap.clear();
      if (next === "auth-error") {
        publish({
          ...idleEncounterLink,
          connection: next,
          error: "O acesso a este atendimento foi encerrado.",
        });
        void capture?.dispose();
      } else {
        const summary = summarizeEncounterPeers([...peerMap.values()]);
        publish({
          ...value,
          ...summary,
          connection: next,
          feed: next === "connected" ? value.feed : { ...value.feed, interims: {} },
        });
      }
    });
    const transcripts = realtime.onTranscript((event) => {
      if (event.encounterId === encounterId)
        publish({ ...value, feed: updateTranscriptFeed(value.feed, event) });
    });
    const errors = realtime.onError((problem) => publish({ ...value, error: problem.message }));
    const app = AppState.addEventListener("change", (phase) => {
      if (phase !== "active") void capture?.stop();
      else if (captureToken !== undefined) realtime.revalidateCaptureAccess();
    });
    realtime.connect();
    return () => {
      app.remove();
      state();
      presence();
      commands();
      transcripts();
      errors();
      if (capture) void capture.dispose();
      realtime.dispose();
    };
  };
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (enabled && !stop) stop = start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = undefined;
          value = idleEncounterLink;
        }
      };
    },
  };
}

export function useEncounterLink(
  hub: Hub,
  encounterId: string,
  enabled: boolean,
  enableAudio = false,
  captureToken?: string,
  clientRole?: EncounterClientRole,
) {
  const store = useMemo(
    () =>
      createEncounterLinkStore(hub, encounterId, enabled, enableAudio, captureToken, clientRole),
    [hub, encounterId, enabled, enableAudio, captureToken, clientRole],
  );
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

export function appendSharedNote(
  client: EncounterRealtimeClient,
  value: string,
  format: "paragraph" | "heading" | "blockquote" = "paragraph",
) {
  appendNoteBlock(
    client.doc.getXmlFragment("default"),
    value,
    format === "heading" ? "heading1" : format,
  );
}

export { SharedNote } from "./shared-note";

const speakerLabels = {
  clinician: "Profissional",
  patient: "Paciente",
  companion: "Acompanhante",
  other: "Outro",
  unknown: "Papel clínico não atribuído",
} satisfies Record<TranscriptSpeaker, string>;
const speakers = ["unknown", "clinician", "patient", "companion", "other"] as const;

function EncounterTranscripts({
  hub,
  patientId,
  encounterId,
  feed,
  editable,
}: {
  hub: Hub;
  patientId: string;
  encounterId: string;
  feed: TranscriptFeed;
  editable: boolean;
}) {
  const key = ["chart", patientId, "transcripts", encounterId];
  const queries = useQueryClient();
  const transcripts = useQuery({
    queryKey: key,
    queryFn: () => hub.clinical.listEncounterTranscripts(encounterId),
  });
  const [selection, setSelection] = useState<string>();
  const update = useMutation({
    mutationFn: ({ turnId, speaker }: { turnId: string; speaker: TranscriptSpeaker }) =>
      hub.clinical.updateTranscriptSpeaker(encounterId, turnId, { speaker }),
    onSuccess: async () => {
      setSelection(undefined);
      await queries.invalidateQueries({ queryKey: key });
    },
  });
  const rows = encounterTranscriptTimeline(feed.finals, transcripts.data ?? []).filter(
    (item) => item.patientId === patientId && item.encounterId === encounterId,
  );
  return (
    <Section title="Transcrição">
      {transcripts.error && <Message error>{transcripts.error.message}</Message>}
      {rows.map((item) => (
        <Section key={item.turnId}>
          <Message>{speakerLabels[item.speaker]}</Message>
          <Message>{item.text}</Message>
          {editable && (
            <Action
              label={selection === item.turnId ? "Cancelar atribuição" : "Definir papel clínico"}
              secondary
              disabled={update.isPending}
              onPress={() => setSelection(selection === item.turnId ? undefined : item.turnId)}
            />
          )}
          {selection === item.turnId && (
            <ScrollView
              horizontal
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: 8 }}
            >
              {speakers.map((speaker) => (
                <Action
                  key={speaker}
                  label={speakerLabels[speaker]}
                  secondary={speaker !== item.speaker}
                  disabled={update.isPending}
                  onPress={() => update.mutate({ turnId: item.turnId, speaker })}
                />
              ))}
            </ScrollView>
          )}
        </Section>
      ))}
      {Object.entries(feed.interims)
        .filter(([, value]) => value.patientId === patientId && value.encounterId === encounterId)
        .map(([keyLocal, value]) => (
          <Message key={keyLocal}>{value.text}</Message>
        ))}
      {rows.length === 0 && Object.keys(feed.interims).length === 0 && !transcripts.error && (
        <Message>Aguardando transcrição.</Message>
      )}
      {update.error && <Message error>{update.error.message}</Message>}
    </Section>
  );
}

type CaptureProps = ScreenProps & { encounterId: string; patientId: string };

export function CaptureScreen(props: CaptureProps) {
  return <CaptureWorkspace key={`${props.patientId}:${props.encounterId}`} {...props} />;
}

function CaptureWorkspace({ hub, user, encounterId, patientId, back }: CaptureProps) {
  const allowedRole = roleHasPermission(user.role, "clinical:write");
  const records = useQuery({
    queryKey: ["chart", patientId, "consultations"],
    enabled: allowedRole,
    queryFn: () => hub.consultations.listConsultations(patientId),
  });
  const encounter = records.data?.consultations.find(
    (item) => item.patientId === patientId && item.id === encounterId,
  );
  const manual = !consultationAllowsAi(encounter?.aiPreference);
  const allowed = !manual && allowedRole && encounter?.status === "in_progress";
  const { client, voice, connection, feed, error } = useEncounterLink(
    hub,
    encounterId,
    allowed,
    true,
  );
  const stateAtom = voice?.state ?? idleVoiceCaptureAtom;
  const subscribe = useCallback(
    (notify: () => void) => hub.atoms.subscribe(stateAtom, notify),
    [hub, stateAtom],
  );
  const snapshot = useCallback(() => hub.atoms.get(stateAtom), [hub, stateAtom]);
  const state = useSyncExternalStore(subscribe, snapshot);
  const labels = {
    idle: "Iniciar gravação",
    starting: "Cancelar início",
    recording: "Parar gravação",
    stopping: "Finalizando gravação…",
  };
  const visible = allowed && connection === "connected";
  return (
    <Screen title="Captura móvel" icon="mic" subtitle="Áudio e transcrição do atendimento ativo.">
      <Action icon="arrow-left" label="Voltar ao atendimento" secondary onPress={back} />

      {records.isPending && allowedRole && (
        <Message activity="ping">Verificando acesso ao atendimento…</Message>
      )}
      {!allowed && (!allowedRole || !records.isPending) && (
        <Message error>
          {manual
            ? "Este atendimento está no modo sem IA. Continue na evolução manual."
            : (records.error?.message ?? "A captura exige um atendimento ativo e acesso clínico.")}
        </Message>
      )}
      {allowed && (
        <Section title="Gravação de áudio" icon="mic">
          <Badge
            dot
            activity={
              connection === "connected" || connection === "auth-error" ? undefined : "ping"
            }
            tone={
              connection === "connected" ? "green" : connection === "auth-error" ? "red" : "amber"
            }
          >
            {connection === "connected"
              ? "Conectado"
              : connection === "auth-error"
                ? "Acesso encerrado"
                : "Aguardando conexão"}
          </Badge>
          {error && <Message error>{error}</Message>}
          {state.error && <Message error>{state.error}</Message>}
          {state.warning && <Message>{state.warning}</Message>}
          {state.phase === "starting" && (
            <Message activity="wave-ping">
              Preparando microfone e motor de transcrição. Aguarde para falar.
            </Message>
          )}
          {state.phase === "recording" && (
            <Message activity="wave">Motor pronto · Gravando</Message>
          )}
          {state.phase === "stopping" && (
            <Message activity="wave-upload">Finalizando gravação…</Message>
          )}
          {state.phase === "recording" && (
            <Message>{`${state.elapsed} segundos · ${state.queued} quadros pendentes`}</Message>
          )}
          <Action
            label={labels[state.phase]}
            icon={state.phase === "idle" ? "mic" : "square"}
            variant={state.phase === "idle" ? "primary" : "danger"}
            disabled={!voice || state.phase === "stopping" || (state.phase === "idle" && !visible)}
            onPress={() => {
              if (state.phase === "idle") void voice?.start();
              else void voice?.stop();
            }}
          />
        </Section>
      )}
      {visible && client && <SharedNote client={client} editable />}
      {visible && (
        <EncounterTranscripts
          hub={hub}
          patientId={patientId}
          encounterId={encounterId}
          feed={feed}
          editable
        />
      )}
    </Screen>
  );
}
