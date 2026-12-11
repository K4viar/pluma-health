import { Option, Schema } from "effect";
import {
  heartScoreInputSchema,
  type HeartScoreInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";

export type HeartScoreDraft = {
  [TKey in keyof HeartScoreInput]: HeartScoreInput[TKey] | null;
};

export function createEmptyHeartScoreDraft(): HeartScoreDraft {
  return {
    history: null,
    ecg: null,
    age: null,
    riskFactors: null,
    troponin: null,
  };
}

export function buildHeartScoreInput(draft: HeartScoreDraft): HeartScoreInput | null {
  const parsed = Schema.decodeUnknownOption(heartScoreInputSchema)(draft);
  return Option.isSome(parsed) ? parsed.value : null;
}
