import { Option, Schema } from "effect";
import { readFormInteger, type SimpleFormState } from "@pluma/medcalc-presentation";

import {
  apgarInputSchema,
  type ApgarScoreInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/apgar-score/schema";

type ApgarComponentKey = Exclude<keyof ApgarScoreInput, "timeMinute">;

export type ApgarScoreFormInput = SimpleFormState &
  Record<ApgarComponentKey, string> & {
    timeMinute: string;
  };

export const INITIAL_APGAR_SCORE_FORM: ApgarScoreFormInput = {
  timeMinute: "",
  appearance: "",
  pulse: "",
  grimace: "",
  activity: "",
  respiration: "",
};

export function buildApgarScoreInput(form: ApgarScoreFormInput): ApgarScoreInput | null {
  const parsed = Schema.decodeUnknownOption(apgarInputSchema)({
    timeMinute: readFormInteger(form, "timeMinute"),
    appearance: readFormInteger(form, "appearance"),
    pulse: readFormInteger(form, "pulse"),
    grimace: readFormInteger(form, "grimace"),
    activity: readFormInteger(form, "activity"),
    respiration: readFormInteger(form, "respiration"),
  });

  return Option.isSome(parsed) ? parsed.value : null;
}
