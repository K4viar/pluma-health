import { openAudioReviewPoints } from "@pluma/client-runtime/acoustic-review";
import {
  encounterTranscriptTimeline,
  type EncounterProposalEvent,
  type TranscriptFeed,
} from "@pluma/client-runtime";
import type {
  AcousticUncertainty,
  PendingReviewItem,
} from "@pluma/contracts/realtime/audio-stream";
import type { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";
import { Dialog } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Headphones } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { ActivityIcon, Button, Field, Textarea } from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";
import { getAccessEpoch } from "../../lib/access-scope";

type ReviewDecision =
  | { status: "confirmed_original" | "dismissed" }
  | { status: "edited_manual" | "replaced_with_alternative"; chosenText: string };

export function useEncounterAudioReview(
  encounterId: string,
  canWrite: boolean,
  recording: boolean,
  finals: TranscriptFeed["finals"],
  proposals: Readonly<Record<string, EncounterProposalEvent>>,
) {
  const client = useQueryClient();
  const key = queryKeys.encounterTranscripts(encounterId);
  const turns = useQuery({
    queryKey: key,
    queryFn: () => clinicalApi.listEncounterTranscripts(encounterId),
    enabled: canWrite && !recording,
  });
  const all = encounterTranscriptTimeline(finals, turns.data ?? []);
  const known = new Map<string, { point: AcousticUncertainty; text: string }>();
  for (const turn of all)
    for (const point of turn.uncertainties ?? []) known.set(point.id, { point, text: turn.text });
  const items = Object.values(proposals).flatMap(({ proposal }) => proposal.pendingReview ?? []);
  const points = canWrite && !recording ? openAudioReviewPoints(all, items) : [];
  const [selection, setSelection] = useState<{ id: string; since: number }>();
  const selected = points.find((point) => point.id === selection?.id);
  const resolve = useMutation({
    mutationFn: ({
      id,
      decision,
      since,
    }: {
      id: string;
      decision: ReviewDecision;
      since: number;
    }) =>
      clinicalApi.resolveAcousticUncertainty(encounterId, id, {
        ...decision,
        reviewTimeMs: Math.max(0, Math.round(performance.now() - since)),
      }),
    onSuccess: (point) => {
      if (getAccessEpoch() !== key[1]) return;
      client.setQueryData<readonly EncounterTranscript[]>(key, (current) =>
        current?.map((turn) =>
          turn.uncertainties?.some((other) => other.id === point.id)
            ? {
                ...turn,
                uncertainties: turn.uncertainties.map((other) =>
                  other.id === point.id ? point : other,
                ),
              }
            : turn,
        ),
      );
      setSelection(undefined);
      void client.invalidateQueries({ queryKey: key });
    },
    onError: () => void client.invalidateQueries({ queryKey: key }),
  });
  const open = (id: string) => {
    if (!canWrite || resolve.isPending || recording) return;
    resolve.reset();
    setSelection({ id, since: performance.now() });
  };
  const close = () => {
    if (!resolve.isPending) setSelection(undefined);
  };
  if (recording && selection) setSelection(undefined);
  return {
    encounterId,
    known,
    points,
    selected,
    selection,
    open,
    close,
    resolve,
    available: canWrite && !recording,
    items,
  };
}
export type EncounterAudioReview = ReturnType<typeof useEncounterAudioReview>;

export function ReviewLink({
  item,
  review,
}: {
  item: PendingReviewItem;
  review: EncounterAudioReview;
}) {
  const entry = review.known.get(item.uncertaintyId);
  if (!review.available || !entry || (entry.point.status && entry.point.status !== "open"))
    return null;
  return (
    <button
      type="button"
      data-review-point={item.uncertaintyId}
      aria-label={`Revisar áudio · ${entry.point.surfaceText || "possível omissão"}`}
      className="inline-flex min-h-8 items-center gap-1 rounded-sm border border-clinical-warning/40 bg-clinical-warning-surface px-2 py-1 text-left text-sm text-clinical-warning-ink hover:border-clinical-warning/70 focus-visible:outline-2 focus-visible:outline-clinical-primary"
      onClick={() => review.open(item.uncertaintyId)}
    >
      <Headphones size={14} aria-hidden="true" />
      {entry.point.surfaceText || "Possível omissão"}
    </button>
  );
}

export function EncounterAudioReviewControl({ review }: { review: EncounterAudioReview }) {
  const { points, selected, selection } = review;
  const index = points.findIndex((point) => point.id === selected?.id);
  if (!points.length) return null;
  return (
    <>
      <Button variant="secondary" onClick={() => review.open(points[0]!.id)}>
        <Headphones size={16} aria-hidden="true" />
        {points.length === 1
          ? "1 ponto de áudio para confirmar"
          : `${points.length} pontos de áudio para confirmar`}
      </Button>
      {selected && selection ? (
        <Dialog open title="Revisar ponto de áudio" onClose={review.close}>
          <div className="grid gap-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button
                variant="ghost"
                disabled={points.length < 2 || review.resolve.isPending}
                onClick={() => review.open(points[(index + points.length - 1) % points.length]!.id)}
              >
                Ponto anterior
              </Button>
              <span className="text-sm text-clinical-muted">
                {index + 1} de {points.length}
              </span>
              <Button
                variant="ghost"
                disabled={points.length < 2 || review.resolve.isPending}
                onClick={() => review.open(points[(index + 1) % points.length]!.id)}
              >
                Próximo ponto
              </Button>
            </div>
            <AudioPoint
              key={selected.id}
              point={selected}
              review={review}
              since={selection.since}
            />
          </div>
        </Dialog>
      ) : null}
    </>
  );
}

const reviewDomain = {
  anamnesis: "Anamnese",
  medcalc: "MedCalc",
  prescription: "Prescrição",
} as const;
const focusManualText = (element: HTMLTextAreaElement | null) => element?.focus();

function AudioPoint({
  point,
  review,
  since,
}: {
  point: AcousticUncertainty;
  review: EncounterAudioReview;
  since: number;
}) {
  const [editing, setEditing] = useState(false);
  const [choice, setChoice] = useState(point.surfaceText);
  const busy = review.resolve.isPending;
  const save = (decision: ReviewDecision) =>
    review.resolve.mutate({ id: point.id, decision, since });
  return (
    <>
      <div>
        <h3 className="text-sm text-clinical-muted">Trecho transcrito</h3>
        <p className="text-sm text-clinical-muted">
          Transcrição automática com dúvida acústica. Confira o trecho antes de confirmar.
        </p>
        <p className="break-words text-lg font-medium">{point.surfaceText || "Possível omissão"}</p>
        {review.known.get(point.id)?.text !== point.surfaceText && (
          <p className="mt-1 text-sm text-clinical-muted">{review.known.get(point.id)?.text}</p>
        )}
      </div>
      {[
        ...new Set(
          review.items
            .filter((item) => item.uncertaintyId === point.id)
            .map((item) => reviewDomain[item.targetDomain] + " · " + item.reason),
        ),
      ].map((reason) => (
        <p key={reason} className="text-sm text-clinical-muted">
          {reason}
        </p>
      ))}
      <ClipPlayer encounterId={review.encounterId} point={point} />
      {point.alternatives.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">Alternativa detectada no áudio</h3>
          {point.alternatives.map(({ text }) => (
            <Button
              key={text}
              variant="secondary"
              disabled={busy}
              onClick={() => save({ status: "replaced_with_alternative", chosenText: text })}
            >
              {text ? `Trocar por ${text}` : "Remover trecho"}
            </Button>
          ))}
        </div>
      )}
      {editing ? (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save({ status: "edited_manual", chosenText: choice.trim() });
          }}
        >
          <Field label="Texto revisado">
            <Textarea
              ref={focusManualText}
              disabled={busy}
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
              maxLength={8000}
            />
          </Field>
          <Button disabled={busy} type="submit">
            Salvar edição
          </Button>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => save({ status: "confirmed_original" })}>
          Confirmar original
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => setEditing(!editing)}>
          {editing ? "Cancelar edição" : "Editar manualmente"}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => save({ status: "dismissed" })}>
          Ignorar
        </Button>
      </div>
      {review.resolve.error && <p role="alert">{review.resolve.error.message}</p>}
    </>
  );
}

const captionTime = (ms: number) => new Date(ms).toISOString().slice(11, 23);

function ClipPlayer({ encounterId, point }: { encounterId: string; point: AcousticUncertainty }) {
  const element = useRef<HTMLAudioElement>(null);
  const request = useRef<AbortController | null>(null);
  const url = useRef("");
  const captionUrl = useRef("");
  const [track, setTrack] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const attachAudio = useCallback((audio: HTMLAudioElement | null) => {
    element.current = audio;
    if (!audio) return undefined;
    return () => {
      request.current?.abort();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if (url.current) URL.revokeObjectURL(url.current);
      if (captionUrl.current) URL.revokeObjectURL(captionUrl.current);
      element.current = null;
      url.current = "";
      captionUrl.current = "";
    };
  }, []);
  const play = async () => {
    const audio = element.current;
    if (!audio || busy) return;
    const epoch = getAccessEpoch();
    const abort = new AbortController();
    request.current = abort;
    setBusy(true);
    setError("");
    const startPlayback = async () => {
      if (!url.current) {
        const bytes = await clinicalApi.getAcousticUncertaintyAudio(
          encounterId,
          point.id,
          abort.signal,
        );
        if (abort.signal.aborted || getAccessEpoch() !== epoch) return;
        url.current = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
        const start = Math.min(point.startMs, 500);
        const end = Math.max(start + 1, start + point.endMs - point.startMs);
        const label = (point.surfaceText || "Possível omissão")
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replace(/\s+/gu, " ");
        const caption = `WEBVTT\n\n${captionTime(start)} --> ${captionTime(end)}\n${label}\n`;
        captionUrl.current = URL.createObjectURL(new Blob([caption], { type: "text/vtt" }));
        setTrack(captionUrl.current);
        audio.src = url.current;
        setLoaded(true);
      }
      audio.currentTime = 0;
      await audio.play();
    };
    await startPlayback().catch((e: unknown) => {
      if (!abort.signal.aborted)
        setError(e instanceof Error ? e.message : "Não foi possível ouvir o trecho.");
    });
    if (!abort.signal.aborted) setBusy(false);
  };
  return (
    <div className="grid gap-2">
      <Button variant="secondary" disabled={busy} onClick={() => void play()}>
        {busy ? (
          <>
            <ActivityIcon kind="listen" size={16} />
            <span>Carregando trecho…</span>
          </>
        ) : loaded ? (
          "Ouvir novamente"
        ) : (
          "Ouvir trecho"
        )}
      </Button>
      <audio
        ref={attachAudio}
        controls={loaded}
        aria-label="Áudio do trecho"
        className={loaded ? "max-w-full" : "hidden"}
      >
        <track kind="captions" srcLang="pt-BR" label="Trecho transcrito" src={track} />
      </audio>
      {error && (
        <p role="alert" className="text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
