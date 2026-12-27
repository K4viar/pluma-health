import type { EncounterProposalEvent } from "@pluma/client-runtime";
import { amendScribeReview } from "@pluma/client-runtime/acoustic-review";
import {
  scribeClaimsMatchTranscripts,
  scribeSourceChangedMessage,
  transcriptSpeakerStamp,
} from "@pluma/client-runtime/scribe-review";
import { TransportError } from "@pluma/contracts/errors";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Button, LoadingNotice } from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";
import type { EncounterAudioReview } from "./encounter-audio-review";

export function ReviewedEncounterProposal({
  event,
  review,
  regenerate,
  children,
}: {
  event: EncounterProposalEvent;
  review: EncounterAudioReview;
  regenerate: (() => void) | undefined;
  children: (resolved: EncounterProposalEvent) => ReactNode;
}) {
  const { encounterId } = review;
  const transcripts = useQuery({
    queryKey: queryKeys.encounterTranscripts(encounterId),
    queryFn: () => clinicalApi.listEncounterTranscripts(encounterId),
    enabled: event.kind === "scribe" && Boolean(event.proposal.grounding) && review.available,
  });
  const [speakerBaseline, setSpeakerBaseline] = useState<{ id: string; stamp: string } | null>(
    null,
  );
  const currentSpeakerStamp = transcripts.isSuccess
    ? transcriptSpeakerStamp(transcripts.data)
    : null;
  if (
    event.kind === "scribe" &&
    event.proposal.grounding &&
    currentSpeakerStamp !== null &&
    speakerBaseline?.id !== event.proposal.proposalId
  )
    setSpeakerBaseline({ id: event.proposal.proposalId, stamp: currentSpeakerStamp });
  const speakerChanged =
    event.kind === "scribe" &&
    Boolean(event.proposal.grounding) &&
    transcripts.isSuccess &&
    (!scribeClaimsMatchTranscripts(event.proposal, transcripts.data) ||
      (speakerBaseline?.id === event.proposal.proposalId &&
        speakerBaseline.stamp !== currentSpeakerStamp));
  const ids = [...new Set(event.proposal.pendingReview?.map((item) => item.uncertaintyId))];
  const citationsResolved = ids.flatMap((id) => {
    const entry = review.known.get(id);
    return entry?.point.status && entry.point.status !== "open" ? [entry] : [];
  });
  const revisedSources =
    event.kind === "scribe" && event.proposal.grounding
      ? [...review.known.values()].filter(
          ({ point }) =>
            point.resolvedAt && Date.parse(point.resolvedAt) > Date.parse(event.proposal.createdAt),
        )
      : [];
  const resolved = [
    ...new Map([...citationsResolved, ...revisedSources].map((r) => [r.point.id, r])).values(),
  ];
  let amended = event.kind === "scribe" && !revisedSources.length ? event.proposal : undefined;
  for (const { point, text } of resolved) {
    if (!amended) break;
    amended = amendScribeReview(amended, point, text);
  }
  const refresh = resolved.length > 0 && !amended;
  const updated = useQuery({
    queryKey: [
      ...queryKeys.reviewedEncounterProposal(encounterId, event.proposal.proposalId),
      resolved.map(({ point }) => [point.id, point.resolvedAt]),
    ],
    enabled: refresh && review.available,
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<EncounterProposalEvent | null> => {
      if (event.kind === "score")
        return {
          kind: "score",
          proposal: await clinicalApi.recalculateReviewedScore(
            encounterId,
            event.proposal.proposalId,
          ),
        };
      if (event.kind === "scribe")
        return { kind: "scribe", proposal: await clinicalApi.proposeScribe(encounterId) };
      const proposals = await clinicalApi.proposeRx(encounterId);
      const proposal = proposals.find((item) => item.protocolId === event.proposal.protocolId);
      return proposal ? { kind: "rx", proposal } : null;
    },
  });
  if (speakerChanged) {
    return (
      <div role="alert" className="grid gap-2 text-sm">
        <p>{scribeSourceChangedMessage}</p>
        <Button variant="secondary" disabled={!regenerate} onClick={regenerate}>
          Gerar nova proposta
        </Button>
      </div>
    );
  }
  if (refresh) {
    if (!review.available) return null;
    if (updated.isError) {
      const stale =
        updated.error instanceof TransportError &&
        (updated.error.status === 404 || updated.error.status === 409);
      return (
        <div role="alert" className="grid gap-1 text-sm">
          {updated.error.message}
          <Button
            variant="secondary"
            disabled={stale && !regenerate}
            onClick={stale ? regenerate : () => void updated.refetch()}
          >
            {stale ? "Gerar nova proposta" : "Tentar atualizar proposta"}
          </Button>
        </div>
      );
    }
    if (updated.data === undefined)
      return (
        <LoadingNotice
          kind={event.kind === "score" ? "analyze" : "edit"}
          size={16}
          className="text-sm text-clinical-muted"
        >
          {event.kind === "score" ? "Recalculando escore…" : "Atualizando proposta…"}
        </LoadingNotice>
      );
    return updated.data ? (
      children(updated.data)
    ) : (
      <p className="text-sm">A proposta deixou de se aplicar após a revisão do áudio.</p>
    );
  }
  return children(amended ? { kind: "scribe", proposal: amended } : event);
}
