import type { SimpleFormState } from "../index";
import { parseLeanQuestionnaire, type LeanQuestionnaireField } from "../index";

import {
  phq9CompleteInputSchema,
  phq9InputSchema,
} from "@pluma/medcalc-core/apps/habits-screening-prevention/phq-9/schema";

export function parseInput(form: SimpleFormState, fields: readonly LeanQuestionnaireField[]) {
  const complete = parseLeanQuestionnaire(form, fields, phq9CompleteInputSchema, {
    optionalFields: ["functionalImpact"],
  });
  if (complete.status !== "incomplete") return complete;

  const partial = parseLeanQuestionnaire(form, fields, phq9InputSchema, {
    optionalFields: fields.map((field) => field.name),
  });
  return partial.status === "valid"
    ? { ...complete, status: "partial" as const, input: partial.input }
    : complete;
}
