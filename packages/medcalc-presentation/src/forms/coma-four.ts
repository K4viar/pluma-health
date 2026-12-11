import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  fourInputSchema,
  type FourInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/coma-four/schema";

const notTestable = { value: "not-testable", label: "NT — não testável; documentar o impedimento" };
const fourFieldOptions = {
  eye: [
    {
      value: "tracking",
      label: "Pálpebras abertas ou abertas pelo examinador; rastreia ou pisca ao comando",
    },
    { value: "openNoTracking", label: "Pálpebras abertas, sem rastrear" },
    { value: "opensToVoice", label: "Abre os olhos ao chamado alto" },
    { value: "opensToPain", label: "Abre os olhos à dor" },
    { value: "none", label: "Sem abertura ocular" },
    notTestable,
  ],
  motor: [
    { value: "command", label: "Faz polegar para cima, punho fechado ou sinal de paz ao comando" },
    { value: "localizes", label: "Localiza dor" },
    { value: "flexion", label: "Resposta em flexão à dor" },
    { value: "extension", label: "Resposta em extensão à dor" },
    { value: "none", label: "Sem resposta motora à dor ou estado mioclônico generalizado" },
    notTestable,
  ],
  brainstem: [
    { value: "allPresent", label: "Reflexos pupilar e corneano presentes" },
    { value: "onePupilFixed", label: "Uma pupila dilatada e fixa" },
    { value: "pupilOrCornealAbsent", label: "Reflexo pupilar ou corneano ausente" },
    { value: "pupilAndCornealAbsent", label: "Reflexos pupilar e corneano ausentes" },
    { value: "absentReflexes", label: "Reflexos pupilar, corneano e tosse ausentes" },
    notTestable,
  ],
  respiration: [
    { value: "regularNotIntubated", label: "Não intubado, respiração regular" },
    { value: "cheyneStokes", label: "Não intubado, Cheyne-Stokes" },
    { value: "irregularNotIntubated", label: "Não intubado, respiração irregular" },
    { value: "aboveVentilatorRate", label: "Intubado, respira acima da frequência do ventilador" },
    {
      value: "atVentilatorRateOrApnea",
      label: "Respira na frequência do ventilador ou está em apneia",
    },
    notTestable,
  ],
};

export const fourFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "eye",
    label: "Olhos",
    placeholder: "Selecione resposta ocular...",
    options: fourFieldOptions.eye,
    helper:
      "Escolha NT quando trauma local ou outro fator impedir a avaliação; o total ficará indisponível.",
  },
  {
    kind: "select",
    name: "motor",
    label: "Motor",
    placeholder: "Selecione resposta motora...",
    options: fourFieldOptions.motor,
    helper: "Sedação ou bloqueio neuromuscular que impeça o exame deve ser registrado como NT.",
  },
  {
    kind: "select",
    name: "brainstem",
    label: "Tronco encefálico",
    placeholder: "Selecione reflexos...",
    options: fourFieldOptions.brainstem,
    helper: "Registre NT se pupilas/córneas não puderem ser avaliadas de modo confiável.",
  },
  {
    kind: "select",
    name: "respiration",
    label: "Respiração",
    placeholder: "Selecione padrão respiratório...",
    options: fourFieldOptions.respiration,
    helper:
      "Intubação é contemplada por R1/R0; use NT apenas se o padrão respiratório não puder ser determinado.",
  },
];

export function buildFourInput(form: SimpleFormState): FourInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fourFields, fourInputSchema);
}
