import { useAtomValue } from "@effect/atom-react";
import {
  makeEncounterState,
  encounterTranscriptTimeline,
  type EncounterProposalEvent,
  type RoomPresence,
  type TranscriptFeed,
} from "@pluma/client-runtime";
import type { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";
import { mobileConnectRoutes, prioritizeConnectRoutes } from "@pluma/client-runtime/connection";
import type { TranscriptSpeaker } from "@pluma/contracts/realtime/audio-stream";
import { WaveBars } from "@pluma/ui";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { browserLifecycle, createBrowserWebSocket } from "../../connection/platform";
import { clientRuntime } from "../../connection/runtime";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";
import { getBrowserDeviceKind } from "../../lib/active-encounter-sync";
import {
  clinicalApi,
  connectionRegistry,
  getActiveApiBaseUrl,
  getEnvironment,
  queryKeys,
} from "../../lib/api";

import { encodeQrMatrix, qrMatrixToSvgPath } from "../../lib/qr-svg";
import { loadRoutePreference } from "../../lib/saved-routes";
import { copyText } from "../settings/copy-text";
import { formatDateTime } from "./helpers";

export type { EncounterProposalEvent };

export function useEncounterLive(encounterId: string, patientId: string) {
  const access = useAccessScope();
  const authorizedEpoch = access.identity && !access.blocked ? access.epoch : null;
  const encounter = useMemo(
    () => makeEncounterState({ encounterId, patientId, registry: clientRuntime.atoms }),
    [encounterId, patientId],
  );
  const snapshot = useAtomValue(encounter.live);
  useEffect(() => {
    if (authorizedEpoch === null || getAccessEpoch() !== authorizedEpoch) return undefined;
    return encounter.attach(
      {
        baseUrl: connectionRegistry.getActive()?.wsBaseUrl ?? getActiveApiBaseUrl(),
        deviceKind: getBrowserDeviceKind(),
        createWebSocket: createBrowserWebSocket,
        http: clientRuntime.http,
      },
      browserLifecycle,
    );
  }, [encounter, authorizedEpoch]);
  return { ...snapshot, receiveProposal: encounter.receiveProposal };
}

const speakerLabels = {
  clinician: "Médico",
  patient: "Paciente",
  companion: "Acompanhante",
  other: "Outro",
  unknown: "Falante não identificado",
} satisfies Record<TranscriptSpeaker, string>;
const speakers: readonly TranscriptSpeaker[] = [
  "unknown",
  "clinician",
  "patient",
  "companion",
  "other",
];
const emptyPeers: readonly RoomPresence[] = [];

export function EncounterTranscripts({
  encounterId,
  recording,
  remoteMicrophones = emptyPeers,
  remoteRecorder,
  hidePairing = false,
  canWrite,
  connected,
  finals,
  interims,
}: {
  encounterId: string;
  recording: boolean;
  remoteMicrophones?: readonly RoomPresence[];
  remoteRecorder?: RoomPresence | undefined;
  hidePairing?: boolean;
  canWrite: boolean;
  connected: boolean;
} & Pick<TranscriptFeed, "finals" | "interims">) {
  const client = useQueryClient();
  const transcriptKey = queryKeys.encounterTranscripts(encounterId);
  const turns = useQuery({
    queryKey: transcriptKey,
    queryFn: () => clinicalApi.listEncounterTranscripts(encounterId),
  });
  const updateSpeaker = useMutation({
    mutationFn: ({ turnId, speaker }: { turnId: string; speaker: TranscriptSpeaker }) =>
      clinicalApi.updateTranscriptSpeaker(encounterId, turnId, { speaker }),
    onSuccess: async (saved) => {
      if (getAccessEpoch() !== transcriptKey[1]) return;
      client.setQueryData<readonly EncounterTranscript[]>(transcriptKey, (current = []) => [
        ...current.filter((turn) => turn.turnId !== saved.turnId),
        saved,
      ]);
      await client.invalidateQueries({ queryKey: transcriptKey });
    },
  });
  const ordered = useMemo(
    () => encounterTranscriptTimeline(finals, turns.data ?? []),
    [finals, turns.data],
  );
  return (
    <Panel>
      <SectionHeader
        title="Áudio e transcrição"
        action={
          canWrite ? (
            <div className="flex flex-wrap items-center gap-2">
              {!hidePairing && <MobileCapturePairing encounterId={encounterId} />}
              <Link
                className="rounded-md border border-clinical-border-strong px-3 py-2 text-sm font-medium text-clinical-primary"
                to="/capture/$encounterId"
                params={{ encounterId }}
                target="_blank"
                rel="noopener noreferrer"
              >
                Abrir captura de áudio
              </Link>
            </div>
          ) : null
        }
      />
      <div className="grid gap-3" data-testid="live-transcript-feed">
        <output className="block" data-testid="live-recording-indicator" data-recording={recording}>
          <Badge tone={recording ? "red" : remoteMicrophones.length > 0 ? "green" : "slate"}>
            <span className="inline-flex items-center gap-1.5">
              {recording ? (
                <WaveBars
                  animation={
                    remoteRecorder?.recordingPhase === "starting"
                      ? "ping"
                      : remoteRecorder?.recordingPhase === "stopping"
                        ? "upload"
                        : "think"
                  }
                  size={15}
                  decorative
                  className="text-current"
                />
              ) : null}
              <span>
                {recording
                  ? remoteRecorder?.deviceKind === "mobile" ||
                    remoteRecorder?.clientRole === "microphone"
                    ? remoteRecorder.recordingPhase === "starting"
                      ? "Preparando gravação pelo celular"
                      : remoteRecorder.recordingPhase === "stopping"
                        ? "Finalizando gravação pelo celular"
                        : "Gravando pelo celular"
                    : "Gravação em andamento"
                  : connected
                    ? remoteMicrophones.length > 0
                      ? "Celular conectado · pronto para gravar"
                      : "Sem gravação ativa"
                    : "Áudio ao vivo desconectado"}
              </span>
            </span>
          </Badge>
        </output>
        {turns.isError ? (
          <div
            className="flex flex-wrap items-center gap-2 text-sm text-clinical-danger-ink"
            role="alert"
          >
            Não foi possível carregar a transcrição salva.
            <Button variant="secondary" onClick={() => void turns.refetch()}>
              Tentar novamente
            </Button>
          </div>
        ) : null}
        {ordered.length > 0 ? (
          <ol className="grid max-h-72 gap-3 overflow-y-auto">
            {ordered.map((turn, index) => (
              <li
                key={turn.turnId}
                className="grid gap-1 border-b border-clinical-border pb-2 text-sm"
              >
                {turn.segment ? (
                  <span className="font-medium">Falante {turn.segment.speakerId}</span>
                ) : null}
                <Select
                  className="w-fit"
                  aria-label={
                    turn.segment
                      ? `Papel clínico do trecho ${index + 1}`
                      : `Falante do trecho ${index + 1}`
                  }
                  disabled={!canWrite || updateSpeaker.isPending}
                  value={
                    updateSpeaker.isPending && updateSpeaker.variables?.turnId === turn.turnId
                      ? updateSpeaker.variables.speaker
                      : turn.speaker
                  }
                  onChange={(event) => {
                    const speaker = speakers.find((item) => item === event.target.value);
                    if (speaker) updateSpeaker.mutate({ turnId: turn.turnId, speaker });
                  }}
                >
                  {speakers.map((speaker) => (
                    <option key={speaker} value={speaker}>
                      {turn.segment && speaker === "unknown"
                        ? "Papel clínico não atribuído"
                        : speakerLabels[speaker]}
                    </option>
                  ))}
                </Select>
                {updateSpeaker.error && updateSpeaker.variables?.turnId === turn.turnId ? (
                  <p className="text-clinical-danger-ink" role="alert">
                    {updateSpeaker.error.message}
                  </p>
                ) : null}
                <p className="whitespace-pre-wrap break-words">{turn.text}</p>
              </li>
            ))}
          </ol>
        ) : !turns.isError ? (
          turns.isFetching ? (
            <LoadingNotice kind="read">Carregando transcrição...</LoadingNotice>
          ) : (
            <p className="text-sm text-clinical-muted">Nenhum trecho transcrito.</p>
          )
        ) : null}
        {Object.entries(interims).map(([key, turn]) => (
          <p
            key={key}
            className="whitespace-pre-wrap break-words text-sm italic text-clinical-muted"
          >
            {turn.segment ? `Falante ${turn.segment.speakerId}` : speakerLabels[turn.speaker]} ·
            Prévia — {turn.text}
          </p>
        ))}
      </div>
    </Panel>
  );
}

export function MobileCapturePairing({ encounterId }: { encounterId: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const [copyMessage, setCopyMessage] = useState("");
  const session = useMutation({
    mutationFn: async () => {
      const environment = await getEnvironment();
      const routes = mobileConnectRoutes(
        environment.endpoints.map((endpoint) => ({
          url: endpoint.httpBaseUrl,
          provider: endpoint.provider,
          label: endpoint.label,
        })),
      );
      const remote =
        routes.find((route) => route.url === window.location.origin) ??
        prioritizeConnectRoutes(routes, loadRoutePreference())[0];
      if (!remote) return null;
      const { token, expiresAt } = await clinicalApi.createCaptureSession(encounterId);
      const url = `${remote.url}/capture/${encounterId}?captureToken=${encodeURIComponent(token)}`;
      return { url, expiresAt, ...qrMatrixToSvgPath(encodeQrMatrix(url)) };
    },
  });
  const generate = () => {
    setCopyMessage("");
    session.mutate();
  };

  const close = () => {
    session.reset();
    setOpen(false);
    document.getElementById(panelId + "-trigger")?.focus();
  };
  const pairing = session.data;
  return (
    <div className="grid justify-items-start gap-2">
      <Button
        id={panelId + "-trigger"}
        variant="secondary"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) close();
          else {
            setOpen(true);
            generate();
          }
        }}
      >
        Parear celular (QR Code)
      </Button>
      {open ? (
        <section
          id={panelId}
          aria-label="Pareamento do celular"
          className="grid gap-2 rounded-md border border-clinical-border-strong p-3"
        >
          {session.isPending ? <LoadingNotice kind="load">Gerando QR Code…</LoadingNotice> : null}
          {session.error ? (
            <p className="text-sm text-clinical-danger-ink" role="alert">
              {session.error.message}
            </p>
          ) : null}
          {session.isSuccess && !pairing ? (
            <output className="text-sm text-clinical-muted">
              Para capturar pelo celular, configure um endereço HTTPS em{" "}
              <Link to="/settings" search={{ section: "access" }} className="underline">
                Acesso local e Tailscale
              </Link>
              .
            </output>
          ) : null}
          {pairing ? (
            <>
              {/* eslint-disable jsx-a11y/prefer-tag-over-role -- The pairing QR is inline SVG geometry; its image role and accessible name describe the generated code. */}
              <svg
                role="img"
                aria-label="QR Code de pareamento do celular"
                data-testid="mobile-capture-qr"
                viewBox={`0 0 ${pairing.size} ${pairing.size}`}
                shapeRendering="crispEdges"
                className="size-52 max-w-full"
              >
                <rect width={pairing.size} height={pairing.size} fill="#fff" />
                <path d={pairing.path} fill="#000" />
              </svg>
              {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
              <p className="text-sm">Expira em {formatDateTime(pairing.expiresAt)}.</p>
              <Field label="Link de captura">
                <Input readOnly value={pairing.url} />
              </Field>
              <Button
                variant="secondary"
                onClick={async () => {
                  try {
                    await copyText(pairing.url);
                    setCopyMessage("Link copiado.");
                  } catch {
                    setCopyMessage(
                      "Não foi possível copiar automaticamente. Selecione o link para copiá-lo.",
                    );
                  }
                }}
              >
                Copiar link
              </Button>
              <output className="block text-sm">{copyMessage}</output>
            </>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={session.isPending} onClick={generate}>
              {pairing ? "Gerar novo QR Code" : "Tentar novamente"}
            </Button>
            <Button variant="ghost" onClick={close}>
              Fechar
            </Button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
