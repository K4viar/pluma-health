import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  graceInputSchema,
  type GraceInput,
} from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/grace-escore-infarto-do-miocardio/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    label: "Idade",
    placeholder: "72",
    min: 18,
    max: 120,
    step: 1,
    unit: "anos",
  },
  {
    kind: "number",
    name: "heartRateBpm",
    label: "Frequência cardíaca",
    placeholder: "110",
    min: 20,
    max: 260,
    step: 1,
    unit: "bpm",
  },
  {
    kind: "number",
    name: "systolicBpMmHg",
    label: "Pressão arterial sistólica",
    placeholder: "95",
    min: 40,
    max: 260,
    step: 1,
    unit: "mmHg",
  },
  {
    kind: "number",
    name: "creatinineMgDl",
    label: "Creatinina",
    placeholder: "1,6",
    min: 0,
    max: 20,
    step: 0.1,
    unit: "mg/dL",
  },
  {
    kind: "select",
    name: "killipClass",
    label: "Killip",
    placeholder: "Selecione a classe",
    options: [
      { value: "1", label: "I - sem insuficiência cardíaca" },
      { value: "2", label: "II - estertores/B3/JVP elevada" },
      { value: "3", label: "III - edema agudo de pulmão" },
      { value: "4", label: "IV - choque cardiogênico" },
    ],
  },
  { kind: "yes-no", name: "hasCardiacArrestAtAdmission", label: "Parada cardíaca na admissão" },
  { kind: "yes-no", name: "hasStSegmentDeviation", label: "Desvio do segmento ST" },
  { kind: "yes-no", name: "hasElevatedCardiacMarkers", label: "Marcadores cardíacos elevados" },
];

export function buildInput(form: SimpleFormState): GraceInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, graceInputSchema, { numericSelects: ["killipClass"] });
}
