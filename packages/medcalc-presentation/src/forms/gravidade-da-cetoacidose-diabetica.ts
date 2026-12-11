import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  dkaSeverityInputSchema,
  type DkaSeverityInput,
} from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/gravidade-da-cetoacidose-diabetica/schema";

export const INITIAL_DKA_SEVERITY_FORM_STATE: Record<keyof DkaSeverityInput, string> = {
  isAdult: "",
  hasKnownDiabetes: "",
  glucoseMgDl: "",
  betaHydroxybutyrateMmolL: "",
  venousPh: "",
  bicarbonateMmolL: "",
  mentalStatus: "",
};

const dkaMentalStatusOptions = [
  { value: "alert", label: "Alerta" },
  { value: "drowsy", label: "Sonolento" },
  { value: "stupor-coma", label: "Estupor/coma" },
];

export const dkaSeverityFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente adulto",
    helper:
      "Esta tabela de gravidade é validada para adultos; não aplique os cortes à cetoacidose pediátrica.",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasKnownDiabetes",
    label: "Diabetes previamente conhecido",
    placeholder: "Selecione...",
  },
  {
    kind: "number",
    name: "glucoseMgDl",
    label: "Glicemia plasmática",
    helper:
      "Pode ficar em branco apenas se houver diabetes previamente conhecido (critério D); ainda obtenha e interprete a glicemia no atendimento.",
    min: 0,
    max: 2000,
    step: 1,
    unit: "mg/dL",
  },
  {
    kind: "number",
    name: "betaHydroxybutyrateMmolL",
    label: "β-hidroxibutirato",
    helper:
      "Use cetonemia sanguínea (venosa ou capilar) em mmol/L; cetonúria não é equivalente para esta via.",
    min: 0,
    max: 20,
    step: 0.1,
    unit: "mmol/L",
  },
  { kind: "number", name: "venousPh", label: "pH venoso", min: 6.5, max: 7.8, step: 0.01 },
  {
    kind: "number",
    name: "bicarbonateMmolL",
    label: "Bicarbonato",
    min: 0,
    max: 40,
    step: 0.1,
    unit: "mmol/L",
  },
  {
    kind: "select",
    name: "mentalStatus",
    label: "Estado mental",
    placeholder: "Selecione...",
    options: dkaMentalStatusOptions,
  },
];

export function buildDkaSeverityInput(form: SimpleFormState): DkaSeverityInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, dkaSeverityFields, dkaSeverityInputSchema, {
    optionalFields: form["hasKnownDiabetes"] === "yes" ? ["glucoseMgDl"] : [],
    mapInput: ({ glucoseMgDl, ...required }) => ({
      ...required,
      ...(glucoseMgDl === undefined ? {} : { glucoseMgDl }),
    }),
  });
}
