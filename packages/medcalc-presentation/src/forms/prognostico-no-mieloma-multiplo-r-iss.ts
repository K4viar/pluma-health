import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  rIssInputSchema,
  type RIssInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/schema";

export const cytogeneticRiskSchema = Schema.Literals(["standard-risk", "high-risk"]);

export type CytogeneticRisk = typeof cytogeneticRiskSchema.Type;

const ldhStatusOptions = [
  { value: "normal", label: "LDH normal (≤ limite superior)" },
  { value: "elevated", label: "LDH elevado (> limite superior)" },
];

const cytogeneticRiskOptions: { value: CytogeneticRisk; label: string }[] = [
  { value: "standard-risk", label: "Sem alto risco R-ISS" },
  { value: "high-risk", label: "Alto risco R-ISS" },
];

export const rIssFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "beta2MicroglobulinMgL",
    label: "β2-microglobulina",
    min: 0.1,
    max: 100,
    step: 0.1,
    unit: "mg/L",
  },
  {
    kind: "number",
    name: "albuminGdl",
    label: "Albumina",
    min: 0.1,
    max: 10,
    step: 0.1,
    unit: "g/dL",
  },
  {
    kind: "select",
    name: "ldhStatus",
    label: "LDH",
    placeholder: "Selecione...",
    helper:
      "O IMWG não especifica a igualdade. Aqui, LDH igual ao limite superior da normalidade conta como normal.",
    options: ldhStatusOptions,
  },
  {
    kind: "select",
    name: "cytogeneticRisk",
    label: "Citogenética por FISH em plasmócitos",
    placeholder: "Selecione...",
    helper:
      "Alto risco R-ISS: del(17p), t(4;14) ou t(14;16); confirme o laudo de FISH em plasmócitos.",
    options: cytogeneticRiskOptions,
  },
];

export function buildRIssInput(form: SimpleFormState): RIssInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, rIssFields, rIssInputSchema, {
    fieldPaths: { hasHighRiskCytogenetics: "cytogeneticRisk" },
    mapInput: (values) => ({
      beta2MicroglobulinMgL: values["beta2MicroglobulinMgL"],
      albuminGdl: values["albuminGdl"],
      ldhStatus: values["ldhStatus"],
      hasHighRiskCytogenetics:
        values["cytogeneticRisk"] === undefined
          ? undefined
          : values["cytogeneticRisk"] === "high-risk",
    }),
  });
}
