import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { ciwaArInputSchema } from "@pluma/medcalc-core/apps/critical-care-sepsis/ciwa-ar/schema";

const safety = [
  ["canCommunicate", "O paciente consegue responder de forma confiável?"],
  ["delirium", "Delirium presente?"],
  ["seizure", "Convulsão neste episódio?"],
  ["newHallucinations", "Alucinações de início recente?"],
] satisfies [string, string][];

const items = [
  ["nausea", "Náusea e vômito", 7],
  ["tremor", "Tremor", 7],
  ["sweating", "Sudorese paroxística", 7],
  ["anxiety", "Ansiedade", 7],
  ["agitation", "Agitação", 7],
  ["tactile", "Alterações táteis", 7],
  ["auditory", "Alterações auditivas", 7],
  ["visual", "Alterações visuais", 7],
  ["headache", "Cefaleia ou plenitude cefálica", 7],
  ["orientation", "Orientação e consciência", 4],
] satisfies [string, string, number][];

const safetyFields = safety.map(([name, label]): SimpleCalculatorField => ({
  kind: "yes-no",
  name,
  label,
  booleanPolicy: "optional-unknown",
  section: "Aplicabilidade e sinais de alerta",
}));

const itemFields = items.map(([name, label, max]): SimpleCalculatorField => ({
  kind: "select",
  name,
  label,
  section: "Itens CIWA-Ar",
  options: Array.from({ length: max + 1 }, (_, points) => ({
    value: String(points),
    label: String(points),
  })),
}));

export const fields = [...safetyFields, ...itemFields];

export function parseInput(form: SimpleFormState) {
  const activeFields =
    form["delirium"] === "yes" || form["canCommunicate"] === "no" ? safetyFields : fields;
  const activeFieldNames = activeFields.map((field) => field.name);
  const numericSelects = items.map(([name]) => name);
  const parsed = parseSchemaForm(form, activeFields, ciwaArInputSchema, {
    optionalFields: activeFieldNames,
    numericSelects,
  });
  if (!parsed.input) return { ...parsed, activeFieldNames };

  const input = parsed.input;
  const isComplete =
    input.canCommunicate === true &&
    input.delirium === false &&
    itemFields.every((field) => form[field.name] !== undefined && form[field.name] !== "");
  const hasAnswers = Object.values(input).some((value) => value !== undefined);
  if (!hasAnswers)
    return { ...parsed, status: "incomplete" as const, input: null, activeFieldNames };
  return {
    ...parsed,
    status: isComplete ? ("valid" as const) : ("partial" as const),
    activeFieldNames,
  };
}
