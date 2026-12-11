import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  urineProteinCreatinineInputSchema,
  type UrineProteinCreatinineInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/schema";

export function buildUrineProteinCreatinineInput(
  form: SimpleFormState,
): UrineProteinCreatinineInput | null {
  return parseInput(form).input;
}

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente adulto",
    helper:
      "A faixa nefrótica exibida segue referências de adultos; a via pediátrica tem outro limiar.",
  },
  {
    kind: "yes-no",
    name: "isPregnant",
    label: "Gestação atual",
    helper:
      "A FEBRASGO usa relação P/C >=0,3 no contexto de pré-eclâmpsia; essa via obstétrica não é calculada aqui.",
  },
  {
    kind: "number",
    name: "urineProteinMgDl",
    label: "Proteína urinária",
    unit: "mg/dL",
    placeholder: "20",
    min: 0,
  },
  {
    kind: "number",
    name: "urineCreatinineMgDl",
    label: "Creatinina urinária",
    unit: "mg/dL",
    placeholder: "100",
    min: 0.1,
  },
];

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, urineProteinCreatinineInputSchema);
}
