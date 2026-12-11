import type { FormInputIssue } from "@pluma/medcalc-presentation";

export type CalculatorReviewState =
  "incomplete" | "invalid" | "awaiting-confirmation" | "calculating" | "current";
export interface CalculatorReviewItem {
  controlId: string;
  label: string;
  kind: "missing" | "invalid";
  onReview?: () => void;
}

export function getFormStatusItems(
  fields: readonly { name: string; label: string }[],
  formId: string,
  issues: readonly FormInputIssue[],
  unconfirmed: readonly string[],
  fieldErrors: Readonly<Record<string, string>> = {},
): CalculatorReviewItem[] {
  return fields.flatMap((field) => {
    const matching = issues.filter(
      (issue) => issue.path.length === 1 && issue.path[0] === field.name,
    );
    const lexical = matching.find(
      (issue) =>
        issue.code === "required" ||
        issue.code === "incomplete_input" ||
        issue.code === "invalid_input",
    );
    const kind = lexical
      ? lexical.code === "required"
        ? "missing"
        : "invalid"
      : unconfirmed.includes(field.name)
        ? "missing"
        : matching.length || fieldErrors[field.name]
          ? "invalid"
          : null;
    return kind ? [{ controlId: `${formId}-${field.name}`, label: field.label, kind }] : [];
  });
}
