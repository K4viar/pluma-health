import {
  type AcousticUncertainty,
  AudioReviewTelemetry,
} from "@pluma/contracts/realtime/audio-stream";
import { listEncounterTranscriptTurns } from "@pluma/projections/longitudinal";
import { getClinicalRecord } from "@pluma/projections/record";
import type { Vault } from "@pluma/vault-store";
import { Schema } from "effect";

const sameTelemetry = Schema.toEquivalence(AudioReviewTelemetry);
function summarize(turns: readonly { readonly uncertainties?: readonly AcousticUncertainty[] }[]) {
  const counts = {
    funnel1Count: 0,
    funnel2PromotedCount: 0,
    resolvedByNoteCount: 0,
    confirmedOriginalCount: 0,
    replacedCount: 0,
    editedCount: 0,
    dismissedCount: 0,
    avgReviewTimeMs: 0,
  } satisfies AudioReviewTelemetry;
  let elapsed = 0;
  let timedReviews = 0;
  for (const turn of turns) {
    for (const item of turn.uncertainties ?? []) {
      counts.funnel1Count++;
      if (item.promoted) counts.funnel2PromotedCount++;
      switch (item.status) {
        case "resolved_by_note":
          counts.resolvedByNoteCount++;
          continue;
        case "confirmed_original":
          counts.confirmedOriginalCount++;
          break;
        case "replaced_with_alternative":
          counts.replacedCount++;
          break;
        case "edited_manual":
          counts.editedCount++;
          break;
        case "dismissed":
          counts.dismissedCount++;
          break;
        default:
          continue;
      }
      if (item.reviewTimeMs !== undefined) {
        elapsed += item.reviewTimeMs;
        timedReviews++;
      }
    }
  }
  counts.avgReviewTimeMs = timedReviews ? elapsed / timedReviews : 0;
  return counts;
}

export function readAudioReviewTelemetry(vault: Vault, encounterId: string): AudioReviewTelemetry {
  const encounter = getClinicalRecord(vault, "consultation", encounterId);
  return encounter
    ? refreshAudioReviewTelemetry(vault, encounter.entity.patientId, encounterId)
    : summarize([]);
}

export function refreshAudioReviewTelemetry(vault: Vault, patientId: string, encounterId: string) {
  return vault.transaction(() => {
    const turns = listEncounterTranscriptTurns(vault, patientId, encounterId);
    const summary = summarize(turns);
    const existing = vault.readAudioReviewTelemetry(encounterId);
    if (existing ? !sameTelemetry(existing, summary) : summary.funnel1Count > 0) {
      vault.replaceAudioReviewTelemetry(encounterId, summary);
    }
    return summary;
  });
}
