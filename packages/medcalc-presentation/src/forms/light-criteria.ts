import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { lightCriteriaInputSchema } from "@pluma/medcalc-core/apps/respiratory-oxygenation/light-criteria/schema";

const chemistry = "Bioquímica pleural";
const context = "Possível derrame cardíaco";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "pleuralProteinGdl",
    label: "Proteína pleural",
    unit: "g/dL",
    min: 0,
    section: chemistry,
  },
  {
    kind: "number",
    name: "serumProteinGdl",
    label: "Proteína sérica",
    unit: "g/dL",
    min: 0,
    section: chemistry,
  },
  {
    kind: "number",
    name: "pleuralLdhUL",
    label: "LDH pleural",
    unit: "U/L",
    min: 0,
    section: chemistry,
  },
  {
    kind: "number",
    name: "serumLdhUL",
    label: "LDH sérica",
    unit: "U/L",
    min: 0,
    section: chemistry,
  },
  {
    kind: "number",
    name: "serumLdhUlnUL",
    label: "Limite superior da normalidade da LDH sérica",
    unit: "U/L",
    min: 0,
    section: chemistry,
    helper: "Use o limite do laboratório, distinto da LDH sérica medida.",
  },
  {
    kind: "yes-no",
    name: "suspectedHeartFailure",
    label: "Suspeita de insuficiência cardíaca?",
    booleanPolicy: "optional-unknown",
    section: context,
  },
  {
    kind: "yes-no",
    name: "diuretics",
    label: "Uso de diurético?",
    booleanPolicy: "optional-unknown",
    section: context,
  },
  {
    kind: "number",
    name: "serumAlbuminGdl",
    label: "Albumina sérica (opcional)",
    unit: "g/dL",
    min: 0,
    section: context,
  },
  {
    kind: "number",
    name: "pleuralAlbuminGdl",
    label: "Albumina pleural (opcional)",
    unit: "g/dL",
    min: 0,
    section: context,
  },
];

const optionalFields = fields.map((field) => field.name);

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, lightCriteriaInputSchema, { optionalFields });
}
