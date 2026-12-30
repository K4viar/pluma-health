import { Atom, type AtomRegistry } from "effect/reactivity";
import { accessScopeAtom } from "../authorization/access-scope";
import type { Lifecycle } from "../platform/lifecycle";
import {
  createEncounterRealtimeClient,
  type EncounterConnectionState,
  type EncounterRealtimeClient,
  type EncounterRealtimeOptions,
} from "./encounter";
import { initialTranscriptFeed, updateTranscriptFeed, type TranscriptFeed } from "./transcripts";

type Received<T> = T extends (handler: (event: infer E) => void) => unknown ? E : never;
type Presence = Received<EncounterRealtimeClient["onPresence"]>;
export type EncounterProposalEvent = Received<EncounterRealtimeClient["onProposal"]>;
export type EncounterProposalGeneration = Received<EncounterRealtimeClient["onProposalGeneration"]>;

export const encounterProposalGenerationLabel: Record<
  EncounterProposalGeneration["status"],
  string
> = {
  generating: "Preparando propostas a partir da transcrição…",
  ready: "Propostas prontas para revisão.",
  empty: "Nenhuma proposta foi encontrada para este atendimento.",
  partial: "Há propostas para revisar. Parte da geração falhou.",
  failed: "A geração automática falhou. Gere novamente em Propostas IA.",
  unconfigured: "Configure os recursos locais de IA para gerar propostas automaticamente.",
  no_transcript: "Nenhuma fala foi transcrita nesta gravação.",
  transcription_failed: "O áudio foi salvo, mas a transcrição não foi concluída.",
};

export function isPeerRecording(peer: Presence): boolean {
  return (
    peer.status !== "disconnected" &&
    (peer.isRecordingAudio ||
      peer.recordingPhase === "starting" ||
      peer.recordingPhase === "recording" ||
      peer.recordingPhase === "stopping")
  );
}

export function isRemoteMicrophonePeer(peer: Presence): boolean {
  return peer.status !== "disconnected" && peer.clientRole === "microphone";
}

export function summarizeEncounterPeers(peers: readonly Presence[], clientId: number | undefined) {
  const self = peers.find((peer) => peer.clientId === clientId && peer.status !== "disconnected");
  const active = peers.filter(
    (peer) => peer.clientId !== clientId && peer.status !== "disconnected",
  );
  const remoteMicrophones = active.filter(
    (peer) => peer.clinicianId === self?.clinicianId && isRemoteMicrophonePeer(peer),
  );
  const remoteRecorder = active.find(isPeerRecording);
  return {
    peers: active,
    remoteMicrophones,
    remoteRecorder,
    canStopRemote: Boolean(self && remoteRecorder?.clinicianId === self.clinicianId),
    recording: Boolean(remoteRecorder),
  };
}

// Interim transcript tokens update several times per second while recording.
// They live in their own atom so subscribers of the encounter workspace
// (connection, peers, finals, proposals) do not re-render per interim token;
// only the transcript feed subscribes to interims.
interface EncounterState extends Omit<TranscriptFeed, "interims"> {
  readonly client: EncounterRealtimeClient | undefined;
  readonly connection: EncounterConnectionState;
  readonly hasSynced: boolean;
  readonly peers: Readonly<Record<number, Presence>>;
  readonly proposals: Readonly<Record<string, EncounterProposalEvent>>;
  readonly proposalGeneration: EncounterProposalGeneration["status"] | undefined;
}

const initialFeed = {
  lastFinalSequence: initialTranscriptFeed.lastFinalSequence,
  finals: initialTranscriptFeed.finals,
};
const initial: EncounterState = {
  client: undefined,
  connection: "idle",
  hasSynced: false,
  peers: {},
  ...initialFeed,
  proposals: {},
  proposalGeneration: undefined,
};
const initialInterims: TranscriptFeed["interims"] = {};

export function makeEncounterState({
  registry,
  encounterId,
  patientId,
}: {
  registry: AtomRegistry.AtomRegistry;
  encounterId: string;
  patientId: string;
}) {
  const state = Atom.make(initial);
  const interims = Atom.make(initialInterims);
  const live = Atom.make((get) => {
    const { peers, ...snapshot } = get(state);
    return {
      ...snapshot,
      ...summarizeEncounterPeers(Object.values(peers), snapshot.client?.doc.clientID),
    };
  });

  let choiceAt: string | null | undefined;
  function resetAiChoice(next: string | null) {
    if (choiceAt === next) return;
    choiceAt = next;
    registry.set(interims, initialInterims);
    registry.update(state, (current) => ({
      ...current,
      proposals: {},
      proposalGeneration: undefined,
    }));
  }

  function receiveProposal(event: EncounterProposalEvent, expectedChoiceAt = choiceAt) {
    if (
      expectedChoiceAt !== choiceAt ||
      (choiceAt !== undefined && event.kind === "scribe" && event.proposal.aiChoiceAt !== choiceAt)
    )
      return;
    const { proposal } = event;
    if (proposal.encounterId !== encounterId || proposal.patientId !== patientId) return;
    registry.update(state, (current) =>
      !current.client || Object.hasOwn(current.proposals, proposal.proposalId)
        ? current
        : {
            ...current,
            proposals: { ...current.proposals, [proposal.proposalId]: event },
          },
    );
  }

  function attach(
    options: Omit<EncounterRealtimeOptions, "encounterId" | "captureToken">,
    lifecycle: Lifecycle,
  ) {
    const room = createEncounterRealtimeClient({ ...options, encounterId });
    const unmount = registry.mount(state);
    const unmountInterims = registry.mount(interims);
    const epoch = registry.get(accessScopeAtom).epoch;
    registry.set(state, { ...initial, client: room });
    registry.set(interims, initialInterims);
    const subscriptions = [
      room.onConnectionStateChange((connection) => {
        if (connection === "disposed") return;
        if (connection === "auth-error") {
          dispose();
          registry.set(state, { ...initial, connection });
          registry.set(interims, initialInterims);
          return;
        }
        if (connection !== "connected") registry.set(interims, initialInterims);
        registry.update(state, (current) =>
          connection === "connected"
            ? { ...current, connection, hasSynced: true }
            : { ...current, connection, peers: {} },
        );
      }),
      room.onPresence((peer) => {
        registry.update(state, (current) => {
          const peers = { ...current.peers };
          if (peer.status === "disconnected") delete peers[peer.clientId];
          else peers[peer.clientId] = peer;
          return { ...current, peers };
        });
      }),
      room.onTranscript((event) => {
        if (event.encounterId !== encounterId || event.patientId !== patientId) return;
        const current = registry.get(state);
        const currentInterims = registry.get(interims);
        const feed = updateTranscriptFeed({ ...current, interims: currentInterims }, event);
        if (feed.interims !== currentInterims) registry.set(interims, feed.interims);
        if (feed.finals !== current.finals || feed.lastFinalSequence !== current.lastFinalSequence)
          registry.update(state, (latest) => ({
            ...latest,
            finals: feed.finals,
            lastFinalSequence: feed.lastFinalSequence,
          }));
      }),
      room.onProposal(receiveProposal),
      room.onProposalGeneration((event) => {
        if (event.encounterId === encounterId && event.patientId === patientId)
          registry.update(state, (current) => ({ ...current, proposalGeneration: event.status }));
      }),
      lifecycle.subscribe(publishPresence),
      registry.subscribe(accessScopeAtom, (scope) => {
        if (scope.epoch !== epoch) dispose();
      }),
    ];
    function publishPresence() {
      room.updatePresence({ status: lifecycle.isActive() ? "active" : "idle" });
    }
    let disposed = false;
    function dispose() {
      if (disposed) return;
      disposed = true;
      for (const unsubscribe of subscriptions) unsubscribe();
      room.dispose();
      registry.set(state, initial);
      registry.set(interims, initialInterims);
      unmountInterims();
      unmount();
    }
    publishPresence();
    room.connect();
    return dispose;
  }

  return { live, interims, attach, resetAiChoice, receiveProposal };
}
