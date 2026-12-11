import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { revisedGenevaInputSchema } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/revised-geneva/schema";

const criteria = [
  ["previousVte", "TEP ou TVP prévia?"],
  [
    "surgeryOrFracture",
    "Cirurgia sob anestesia geral ou fratura de membro inferior no último mês?",
  ],
  [
    "activeCancer",
    "Neoplasia sólida ou hematológica ativa ou considerada curada há menos de um ano?",
  ],
  ["unilateralLegPain", "Dor unilateral em membro inferior?"],
  ["hemoptysis", "Hemoptise?"],
  ["deepVeinPainAndEdema", "Dor à palpação venosa profunda e edema unilateral?"],
] satisfies [string, string][];

const contextFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "variant",
    label: "Versão do escore",
    defaultValue: "revised",
    options: [
      { value: "revised", label: "Revisado (Le Gal)" },
      { value: "simplified", label: "Simplificado (Klok)" },
    ],
  },
  {
    kind: "yes-no",
    name: "hemodynamicallyUnstable",
    label: "Instabilidade hemodinâmica?",
    helper: "Confirme a ausência de instabilidade para calcular o escore.",
    booleanPolicy: "required-explicit",
  },
];

export const fields: SimpleCalculatorField[] = [
  ...contextFields,
  { kind: "integer", name: "ageYears", label: "Idade", unit: "anos", min: 18 },
  { kind: "integer", name: "heartRateBpm", label: "Frequência cardíaca", unit: "bpm", min: 1 },
  ...criteria.map(([name, label]): SimpleCalculatorField => ({
    kind: "yes-no",
    name,
    label,
    booleanPolicy: "optional-unknown",
    section: "Achados clínicos",
  })),
];

export function parseInput(form: SimpleFormState) {
  const activeFields = form["hemodynamicallyUnstable"] === "yes" ? contextFields : fields;
  return {
    ...parseSchemaForm(form, activeFields, revisedGenevaInputSchema, {
      optionalFields: ["ageYears", "heartRateBpm"],
      integerFields: ["ageYears", "heartRateBpm"],
    }),
    activeFieldNames: activeFields.map((field) => field.name),
  };
}
