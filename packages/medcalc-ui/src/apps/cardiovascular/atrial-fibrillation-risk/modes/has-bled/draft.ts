import { Option, Schema } from "effect";
import {
  hasBledInputSchema,
  type HasBledInput,
} from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/schema";

export type HasBledDraft = {
  [TKey in keyof HasBledInput]: HasBledInput[TKey] | null;
};

export function createEmptyHasBledDraft(): HasBledDraft {
  return {
    hypertension: null,
    abnormalRenalFunction: null,
    abnormalLiverFunction: null,
    priorStroke: null,
    bleedingHistoryOrPredisposition: null,
    labileInr: null,
    ageOver65: null,
    drugsPredisposingBleeding: null,
    alcoholUse: null,
  };
}

export function hasUnconfirmedHasBledFactors(draft: HasBledDraft): boolean {
  return Object.values(draft).some((value) => value === null);
}

export function confirmAbsentHasBledFactors(draft: HasBledDraft): HasBledDraft {
  return {
    hypertension: draft.hypertension ?? false,
    abnormalRenalFunction: draft.abnormalRenalFunction ?? false,
    abnormalLiverFunction: draft.abnormalLiverFunction ?? false,
    priorStroke: draft.priorStroke ?? false,
    bleedingHistoryOrPredisposition: draft.bleedingHistoryOrPredisposition ?? false,
    labileInr: draft.labileInr ?? false,
    ageOver65: draft.ageOver65 ?? false,
    drugsPredisposingBleeding: draft.drugsPredisposingBleeding ?? false,
    alcoholUse: draft.alcoholUse ?? false,
  };
}

export function buildHasBledInput(draft: HasBledDraft): HasBledInput | null {
  const parsed = Schema.decodeUnknownOption(hasBledInputSchema)(draft);
  return Option.isSome(parsed) ? parsed.value : null;
}
