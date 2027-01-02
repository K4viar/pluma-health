import { useAtomValue } from "@effect/atom-react";
import { idleVoiceCaptureAtom, type VoiceCapture } from "@pluma/client-runtime";
import {
  createEncounterRealtimeClient,
  initialTranscriptFeed,
  summarizeEncounterPeers,
  updateTranscriptFeed,
  type EncounterConnectionState,
  type EncounterRealtimeClient,
  type RoomPresence,
  type TranscriptFeed,
} from "@pluma/client-runtime/realtime";
import { consultationAllowsAi } from "@pluma/contracts/clinical/encounter";
import type { ActiveEncounterState } from "@pluma/contracts/realtime/encounter-api";
import { Atom } from "effect/reactivity";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { clientRuntime } from "../connection/runtime";
import { createBrowserPcmRecorder } from "../features/mobile-capture/pcm-recorder";
import { keepScreenAwake } from "../features/mobile-capture/wake-lock";
import { connectionRegistry, getActiveApiBaseUrl } from "./api/client";

interface MicrophoneSessionState extends TranscriptFeed {
  readonly client: EncounterRealtimeClient | undefined;
  readonly voice: VoiceCapture | undefined;
  readonly connection: EncounterConnectionState;
  readonly error: string | undefined;
  readonly peers: Readonly<Record<number, RoomPresence>>;
  readonly remoteStartRequested: boolean;
}

const initialSession: MicrophoneSessionState = {
  client: undefined,
  voice: undefined,
  connection: "idle",
  error: undefined,
  peers: {},
  remoteStartRequested: false,
  ...initialTranscriptFeed,
};

function getSocketBaseUrl() {
  return connectionRegistry.getActive()?.wsBaseUrl ?? getActiveApiBaseUrl();
}

function createMicrophoneController(input: {
  encounterId: string;
  baseUrl: string;
  accessEpoch: number;
}) {
  const state = Atom.make<MicrophoneSessionState>(initialSession);
  const clearRemoteStart = () => {
    clientRuntime.atoms.update(state, (prev) =>
      prev.remoteStartRequested ? { ...prev, remoteStartRequested: false } : prev,
    );
  };

  function mount() {
    const { atoms } = clientRuntime;
    const unmount = atoms.mount(state);
    const finalizers: (() => void)[] = [];
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      for (const cleanup of finalizers.splice(0).toReversed()) cleanup();
    };
    try {
      if (input.accessEpoch < 0) throw new Error("Sessão indisponível.");
      const client = createEncounterRealtimeClient({
        baseUrl: input.baseUrl,
        encounterId: input.encounterId,
        deviceKind: "mobile",
        clientRole: "microphone",
        http: clientRuntime.http,
      });
      finalizers.push(client.dispose);
      const voice = clientRuntime.makeVoiceCapture(client, {
        openMicrophone: createBrowserPcmRecorder,
        ...(navigator.wakeLock === undefined ? {} : { keepScreenAwake }),
      });
      finalizers.push(() => {
        void voice.stop().finally(() => voice.dispose());
      });
      const unsubConnection = client.onConnectionStateChange((connection) => {
        if (connection === "auth-error") {
          release();
          atoms.set(state, {
            ...initialSession,
            connection,
            error: "O acesso ao atendimento foi encerrado.",
          });
          return;
        }
        atoms.update(state, (prev) => ({
          ...prev,
          connection,
          peers: connection === "connected" ? prev.peers : {},
          interims: connection === "connected" ? prev.interims : {},
        }));
      });
      const unsubPresence = client.onPresence((peer) => {
        atoms.update(state, (prev) => {
          const peers = { ...prev.peers };
          if (peer.status === "disconnected") delete peers[peer.clientId];
          else peers[peer.clientId] = peer;
          return { ...prev, peers };
        });
      });
      const unsubTranscript = client.onTranscript((event) => {
        if (event.encounterId !== input.encounterId) return;
        atoms.update(state, (prev) => updateTranscriptFeed(prev, event));
      });
      const unsubError = client.onError((problem) => {
        atoms.update(state, (prev) => ({ ...prev, error: problem.message }));
      });
      const unsubCommand = client.onMicCommand((command) => {
        if (command.action === "stop") {
          clearRemoteStart();
          void voice.stop();
          return;
        }
        if (command.action === "start") {
          const currentPhase = atoms.get(voice.state).phase;
          if (currentPhase !== "idle") return;
          void (async () => {
            await voice.start();
            if (!released && atoms.get(voice.state).phase === "idle") {
              atoms.update(state, (prev) => ({ ...prev, remoteStartRequested: true }));
            }
          })();
        }
      });
      finalizers.push(unsubConnection, unsubPresence, unsubTranscript, unsubError, unsubCommand);
      atoms.set(state, { ...initialSession, client, voice });
      client.connect();
    } catch (failure) {
      release();
      atoms.set(state, {
        ...initialSession,
        error:
          failure instanceof Error ? failure.message : "Não foi possível conectar o microfone.",
      });
    }
    return () => {
      release();
      atoms.set(state, initialSession);
      unmount();
    };
  }

  return { state, mount, clearRemoteStart };
}

const emptySessionAtom = Atom.make<MicrophoneSessionState>(initialSession);

export function useMicrophoneMode(
  activeState: ActiveEncounterState | undefined,
  canWrite: boolean,
  accessEpoch: number,
) {
  const baseUrl = useSyncExternalStore(connectionRegistry.subscribe, getSocketBaseUrl);
  const [pinnedEncounterId, setPinnedEncounterId] = useState<string | null>(null);
  const [lockedEncounterId, setLockedEncounterId] = useState<string | null>(null);

  const inProgress = activeState?.inProgress ?? [];
  const validPinned =
    pinnedEncounterId && inProgress.some((item) => item.encounterId === pinnedEncounterId)
      ? pinnedEncounterId
      : null;

  const autoTargetId =
    activeState?.focused?.encounterId ??
    (inProgress.length === 1 ? (inProgress[0]?.encounterId ?? null) : null);

  const desiredEncounterId = validPinned ?? autoTargetId;
  const boundEncounterId = lockedEncounterId ?? desiredEncounterId;
  const boundEncounter =
    inProgress.find((item) => item.encounterId === boundEncounterId) ??
    (activeState?.focused?.encounterId === boundEncounterId ? activeState.focused : null);
  const aiBlocked = Boolean(boundEncounter && !consultationAllowsAi(boundEncounter.aiPreference));

  const controller = useMemo(
    () =>
      boundEncounterId && canWrite && (!aiBlocked || lockedEncounterId !== null)
        ? createMicrophoneController({ encounterId: boundEncounterId, baseUrl, accessEpoch })
        : undefined,
    [boundEncounterId, canWrite, aiBlocked, lockedEncounterId, baseUrl, accessEpoch],
  );
  useEffect(() => {
    if (!controller) return undefined;
    return controller.mount();
  }, [controller]);

  const session = useAtomValue(controller?.state ?? emptySessionAtom);
  const voiceStateAtom = session.voice?.state ?? idleVoiceCaptureAtom;
  const voiceState = useAtomValue(voiceStateAtom);
  const localBusy = voiceState.phase !== "idle";

  useEffect(() => {
    const activeId = boundEncounterId;
    return clientRuntime.atoms.subscribe(voiceStateAtom, (next) => {
      if (next.phase !== "idle") {
        setLockedEncounterId((current) => current ?? activeId);
      } else {
        setLockedEncounterId(null);
      }
    });
  }, [voiceStateAtom, boundEncounterId]);

  useEffect(() => {
    if (aiBlocked && localBusy) {
      controller?.clearRemoteStart();
      void session.voice?.stop();
    }
  }, [aiBlocked, localBusy, controller, session.voice]);

  const peerSummary = useMemo(
    () => summarizeEncounterPeers(Object.values(session.peers), session.client?.doc.clientID),
    [session.peers, session.client],
  );

  const pendingSwitch =
    localBusy &&
    !validPinned &&
    activeState?.focused &&
    boundEncounterId &&
    activeState.focused.encounterId !== boundEncounterId
      ? activeState.focused
      : null;

  const isFollowingFocused =
    !validPinned &&
    Boolean(activeState?.focused) &&
    activeState?.focused?.encounterId === boundEncounterId;

  const pinEncounter = useCallback((encounterId: string) => {
    setPinnedEncounterId(encounterId);
  }, []);

  const resumeAutoFollow = useCallback(() => {
    setPinnedEncounterId(null);
  }, []);

  const startLocal = useCallback(() => {
    if (!boundEncounterId) return;
    controller?.clearRemoteStart();
    setLockedEncounterId(boundEncounterId);
    void session.voice?.start();
  }, [boundEncounterId, controller, session.voice]);

  const stopLocal = useCallback(() => {
    controller?.clearRemoteStart();
    void session.voice?.stop();
  }, [controller, session.voice]);

  const stopAndSwitchToPending = useCallback(() => {
    controller?.clearRemoteStart();
    setPinnedEncounterId(null);
    void session.voice?.stop();
  }, [controller, session.voice]);

  return {
    ...session,
    voiceState,
    ...peerSummary,
    localBusy,
    boundEncounterId,
    boundEncounter,
    pendingSwitch,
    isPinned: validPinned !== null,
    isFollowingFocused,
    pinEncounter,
    resumeAutoFollow,
    startLocal,
    stopLocal,
    stopAndSwitchToPending,
  };
}
