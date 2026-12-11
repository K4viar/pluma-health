import { Result, Schema } from "effect";
import { formValidationIssues, type FormInputResult } from "@pluma/medcalc-presentation";
import type { NihssAssessmentInput } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import { nihssAssessmentSchema } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import type { NihssScore } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/types";

type NihssScoreItem = Exclude<keyof NihssAssessmentInput, "untestableJustification">;

export type NihssFormAssessment = Record<NihssScoreItem, NihssScore | null> & {
  untestableJustification: string;
};

export const INITIAL_NIHSS_FORM: NihssFormAssessment = {
  item1a: null,
  item1b: null,
  item1c: null,
  item2: null,
  item3: null,
  item4: null,
  item5a: null,
  item5b: null,
  item6a: null,
  item6b: null,
  item7: null,
  item8: null,
  item9: null,
  item10: null,
  item11: null,
  untestableJustification: "",
};

export function parseNihssForm(form: NihssFormAssessment): FormInputResult<NihssAssessmentInput> {
  const parsed = Schema.decodeUnknownResult(nihssAssessmentSchema, {
    errors: "all",
    reportInput: true,
  })({
    ...form,
    untestableJustification: form.untestableJustification.trim() || undefined,
  });
  if (Result.isSuccess(parsed)) return { input: parsed.success, status: "valid", fieldErrors: {} };
  const issues = formValidationIssues(parsed.failure.issue);
  const hasMissingValue =
    Object.values(form).some((value) => value === null) ||
    (form.untestableJustification.trim() === "" &&
      issues.some((issue) => issue.path[0] === "untestableJustification"));
  return {
    input: null,
    status: hasMissingValue ? "incomplete" : "invalid",
    fieldErrors: Object.fromEntries(issues.map((issue) => [String(issue.path[0]), issue.message])),
    issues: issues.map((issue) => ({
      path: issue.path,
      code: issue.code,
      message: issue.message,
    })),
  };
}

export function buildNihssInput(form: NihssFormAssessment): NihssAssessmentInput | null {
  return parseNihssForm(form).input;
}
