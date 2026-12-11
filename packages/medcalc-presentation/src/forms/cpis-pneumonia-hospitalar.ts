import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import type {
  CpisCulture,
  CpisLeukocyte,
  CpisOxygenation,
  CpisRadiograph,
  CpisSecretions,
  CpisTemperature,
} from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/schema";
import {
  cpisInputSchema,
  type CpisInput,
} from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/schema";

const temperatureOptions: { value: CpisTemperature; label: string }[] = [
  { value: "normal", label: "36,5-38,4 °C (0)" },
  { value: "mild-fever", label: "38,5-38,9 °C (1)" },
  { value: "extreme", label: "<=36 ou >=39 °C (2)" },
];

const leukocyteOptions: { value: CpisLeukocyte; label: string }[] = [
  { value: "normal", label: "4.000-11.000/mm3 (0)" },
  { value: "abnormal", label: "<4.000 ou >11.000/mm3 (1)" },
  {
    value: "abnormal-with-bands",
    label: "<4.000 ou >11.000/mm3 e bandas >=500/mm3 (2)",
  },
];

const secretionsOptions: { value: CpisSecretions; label: string }[] = [
  { value: "rare", label: "Menos de 14 cruzes no total de 24 h (0)" },
  { value: "abundant-nonpurulent", label: "14 cruzes ou mais em 24 h, sem purulência (1)" },
  { value: "abundant-purulent", label: "14 cruzes ou mais em 24 h, com purulência (2)" },
];

const radiographOptions: { value: CpisRadiograph; label: string }[] = [
  { value: "no-infiltrate", label: "Sem infiltrado (0)" },
  { value: "diffuse-patchy", label: "Difuso ou em manchas (1)" },
  { value: "localized", label: "Infiltrado localizado (2)" },
];

const cultureOptions: { value: CpisCulture; label: string }[] = [
  { value: "none-or-mild", label: "Sem crescimento ou ≤1+ (0)" },
  { value: "moderate-or-florid", label: "Cultura >1+ sem correspondência >1+ no Gram (1)" },
  { value: "gram-consistent", label: "Cultura >1+ e o mesmo patógeno >1+ no Gram (2)" },
];

const oxygenationOptions: { value: CpisOxygenation; label: string }[] = [
  { value: "pf-over-240-or-ards", label: "P/F >240 ou SARA/ARDS (0)" },
  { value: "pf-240-or-less-no-ards", label: "P/F <=240 sem SARA/ARDS (2)" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente com 18 anos ou mais?",
    helper: "Esta implementação do CPIS é restrita à população adulta.",
  },
  {
    kind: "yes-no",
    name: "isMechanicallyVentilated",
    label: "Paciente está sob ventilação mecânica invasiva?",
    helper: "O CPIS é um escore legado para suspeita de pneumonia associada à ventilação.",
  },
  {
    kind: "yes-no",
    name: "hasSuspectedVapAfter48Hours",
    label: "Há suspeita de PAV após mais de 48 horas de ventilação?",
    helper:
      "O CPIS desta calculadora exige mais de 48 horas. A vigilância da Anvisa conta dias de calendário a partir do D1.",
  },
  {
    kind: "select",
    name: "temperature",
    label: "Temperatura",
    placeholder: "Normal",
    options: temperatureOptions,
  },
  {
    kind: "select",
    name: "leukocytes",
    label: "Leucócitos",
    placeholder: "Normal",
    options: leukocyteOptions,
  },
  {
    kind: "select",
    name: "trachealSecretions",
    label: "Secreções traqueais",
    helper: "Some os graus de volume (0 a 4+) registrados em cada aspiração nas últimas 24 horas.",
    placeholder: "Selecione o volume e a purulência",
    options: secretionsOptions,
  },
  {
    kind: "select",
    name: "radiograph",
    label: "Radiografia",
    placeholder: "Sem infiltrado",
    options: radiographOptions,
  },
  {
    kind: "select",
    name: "culture",
    label: "Cultura aspirado traqueal",
    placeholder: "Nenhuma ou leve",
    options: cultureOptions,
  },
  {
    kind: "select",
    name: "oxygenation",
    label: "Oxigenação",
    placeholder: "P/F >240 ou SARA",
    options: oxygenationOptions,
  },
];

export function buildInput(form: SimpleFormState): CpisInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, cpisInputSchema);
}
