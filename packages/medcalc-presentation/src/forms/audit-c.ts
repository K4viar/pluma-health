import type { SimpleFormState } from "../index";
import { parseLeanQuestionnaire, type LeanQuestionnaireField } from "../index";

import { auditCInputSchema } from "@pluma/medcalc-core/apps/habits-screening-prevention/audit-c/schema";

export function parseInput(form: SimpleFormState, fields: readonly LeanQuestionnaireField[]) {
  const neverDrinks = form["frequency"] === "0";
  const active = neverDrinks
    ? fields.filter(({ name }) => name !== "quantity" && name !== "heavyDrinking")
    : fields;

  return {
    ...parseLeanQuestionnaire(form, active, auditCInputSchema, { optionalFields: ["sex"] }),
    activeFieldNames: active.map(({ name }) => name),
  };
}
