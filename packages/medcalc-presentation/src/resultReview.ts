import { parseFiniteNumber } from "@pluma/medcalc-core/shared/lib/numbers";
import type { SimpleCalculatorField } from "./fields";
import { readFormString, type SimpleFormState } from "./simpleForm";

export interface CalculatorInputReviewItem {
  label: string;
  value: string | number;
  unit?: string | undefined;
}

export function parseScoreScaleValue(value: string | number | undefined): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^-?\d+(?:[.,]\d+)?$/.test(trimmed)) return null;
  return parseFiniteNumber(trimmed);
}

export function reviewSimpleFormInputs(
  activeFields: readonly SimpleCalculatorField[],
  form: SimpleFormState,
) {
  return activeFields.flatMap<CalculatorInputReviewItem>((field) => {
    const raw = form[field.name];
    if (raw === undefined || raw === "") {
      if (
        (field.kind === "checkbox" || field.kind === "yes-no") &&
        field.booleanPolicy === "optional-unknown"
      ) {
        return [{ label: field.label, value: "Não informado" }];
      }
      return [];
    }
    let value: string | number = String(raw);
    if (field.kind === "number" || field.kind === "integer") {
      const numericValue = parseFiniteNumber(String(raw));
      if (numericValue === null) return [];
      value = numericValue;
    }
    if (field.kind === "checkbox") value = raw === true ? "Sim" : "Não";
    if (field.kind === "yes-no") value = raw === "yes" ? "Sim" : "Não";
    if (field.kind === "select")
      value = field.options.find((option) => option.value === raw)?.label ?? value;
    const unit =
      "unitBy" in field && field.unitBy
        ? field.unitBy.values[readFormString(form, field.unitBy.field)]
        : "unit" in field
          ? field.unit
          : undefined;
    return [{ label: field.label, value, unit }];
  });
}
