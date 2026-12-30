import type {
  LiveTranscriptEvent,
  TranscriptFinal,
  TranscriptInterim,
  TranscriptRefined,
} from "@pluma/contracts/realtime/audio-stream";

import type { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";

export interface TranscriptFeed {
  readonly lastFinalSequence: Readonly<Record<string, number>>;
  readonly finals: Readonly<Record<string, TranscriptFinal | TranscriptRefined>>;
  readonly interims: Readonly<Record<string, TranscriptInterim>>;
}

export const initialTranscriptFeed: TranscriptFeed = {
  lastFinalSequence: {},
  finals: {},
  interims: {},
};

export function updateTranscriptFeed<T extends TranscriptFeed>(
  feed: T,
  update: LiveTranscriptEvent,
): T {
  const event =
    update.kind === "refined" && !update.segment
      ? {
          ...update,
          segment: { id: update.segmentId, speakerId: update.speakerId, revision: update.revision },
        }
      : update;
  const { segment } = event;
  const key = segment ? JSON.stringify([event.streamId, segment.id]) : event.streamId;
  const previous = feed.interims[key];
  const final = feed.finals[key];
  if (
    segment &&
    final &&
    (event.kind !== "refined" ||
      event.turnId !== final.turnId ||
      event.speakerId !== final.segment?.speakerId ||
      event.revision <= (final.segment?.revision ?? -1))
  )
    return feed;
  if (event.kind === "interim") {
    if (!segment && event.sequence <= (feed.lastFinalSequence[event.streamId] ?? -1)) return feed;
    if (
      previous &&
      (segment
        ? segment.revision <= (previous.segment?.revision ?? -1)
        : event.sequence < previous.sequence)
    )
      return feed;
    return { ...feed, interims: { ...feed.interims, [key]: event } };
  }
  const removeInterim =
    Object.hasOwn(feed.interims, key) &&
    Boolean(segment || (previous && previous.sequence <= event.sequence));
  let interims = feed.interims;
  if (removeInterim) {
    const nextInterims = { ...feed.interims };
    delete nextInterims[key];
    interims = nextInterims;
  }
  return {
    ...feed,
    interims,
    lastFinalSequence: segment
      ? feed.lastFinalSequence
      : {
          ...feed.lastFinalSequence,
          [event.streamId]: Math.max(feed.lastFinalSequence[event.streamId] ?? -1, event.sequence),
        },
    finals: { ...feed.finals, [segment ? key : event.turnId]: event },
  };
}

export function encounterTranscriptTimeline(
  finals: TranscriptFeed["finals"],
  saved: readonly EncounterTranscript[],
) {
  const byTurn = new Map<string, TranscriptFeed["finals"][string] | EncounterTranscript>();
  for (const turn of Object.values(finals)) byTurn.set(turn.turnId, turn);
  for (const turn of saved) {
    const live = byTurn.get(turn.turnId);
    if (!live || (turn.segment?.revision ?? 0) >= (live.segment?.revision ?? 0))
      byTurn.set(turn.turnId, turn);
  }
  return [...byTurn.values()].toSorted(
    (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt) || a.startedAtMs - b.startedAtMs,
  );
}
