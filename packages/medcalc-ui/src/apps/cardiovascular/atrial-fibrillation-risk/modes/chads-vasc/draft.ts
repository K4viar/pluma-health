import { Option, Schema } from "effect";
import {
  chadsVascInputSchema,
  type ChadsVascInput,
} from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";

export type ChadsVascDraft = {
  [TKey in keyof ChadsVascInput]: ChadsVascInput[TKey] | null;
};

export function createEmptyChadsVascDraft(): ChadsVascDraft {
  return {
    congestiveHeartFailure: null,
    hypertension: null,
    ageGroup: null,
    diabetes: null,
    vascularDisease: null,
    strokeTia: null,
    sex: null,
  };
}

export function hasUnconfirmedChadsVascFactors(draft: ChadsVascDraft): boolean {
  return (
    draft.congestiveHeartFailure === null ||
    draft.hypertension === null ||
    draft.diabetes === null ||
    draft.vascularDisease === null ||
    draft.strokeTia === null
  );
}

export function confirmAbsentChadsVascFactors(draft: ChadsVascDraft): ChadsVascDraft {
  return {
    ...draft,
    congestiveHeartFailure: draft.congestiveHeartFailure ?? false,
    hypertension: draft.hypertension ?? false,
    diabetes: draft.diabetes ?? false,
    vascularDisease: draft.vascularDisease ?? false,
    strokeTia: draft.strokeTia ?? false,
  };
}

export function buildChadsVascInput(draft: ChadsVascDraft): ChadsVascInput | null {
  const parsed = Schema.decodeUnknownOption(chadsVascInputSchema)(draft);
  return Option.isSome(parsed) ? parsed.value : null;
}
