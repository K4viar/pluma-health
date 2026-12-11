import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ropeAgeBandSchema,
  ropeInputSchema,
  type RopeInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/schema";

export const ropeFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "ageBand",
    label: "Faixa etária",
    placeholder: "Selecione...",
    options: ropeAgeBandSchema.literals.map((value) => ({
      value,
      label: value === "70-plus" ? "≥70 anos" : `${value} anos`,
    })),
  },
  {
    kind: "yes-no",
    name: "noHypertension",
    label: "Sem história de hipertensão",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "noDiabetes",
    label: "Sem história de diabetes",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "noPriorStrokeOrTia",
    label: "Sem AVC/AIT prévio",
    placeholder: "Selecione...",
  },
  { kind: "yes-no", name: "nonsmoker", label: "Não fumante", placeholder: "Selecione..." },
  {
    kind: "yes-no",
    name: "corticalInfarct",
    label: "Infarto cortical em imagem",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "highRiskPfoFeature",
    label: "PFO com grande shunt ou aneurisma de septo atrial",
    placeholder: "Selecione...",
    helper: "Use o laudo do exame.",
  },
];

export function buildRopeInput(form: SimpleFormState): RopeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, ropeFields, ropeInputSchema);
}
