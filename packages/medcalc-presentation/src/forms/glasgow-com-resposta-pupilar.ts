import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  gcspInputSchema,
  type GcspInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-com-resposta-pupilar/schema";

export const gcspFields: SimpleCalculatorField[] = [
  {
    kind: "checkbox",
    name: "adultTraumaticBrainInjury",
    label: "Paciente adulto com traumatismo cranioencefálico (população de derivação)",
    helper:
      "Para crianças ou causas não traumáticas, documente GCS e pupilas separadamente; não extrapole o GCS-P.",
  },
  {
    kind: "select",
    name: "eye",
    label: "Abertura ocular",
    placeholder: "Selecione a abertura ocular",
    options: [
      { value: "4", label: "4 - espontânea" },
      { value: "3", label: "3 - ao som" },
      { value: "2", label: "2 - à pressão" },
      { value: "1", label: "1 - nenhuma" },
      { value: "not-testable", label: "NT - não testável; documentar o impedimento" },
    ],
  },
  {
    kind: "select",
    name: "verbal",
    label: "Resposta verbal",
    placeholder: "Selecione a resposta verbal",
    options: [
      { value: "5", label: "5 - orientada" },
      { value: "4", label: "4 - confusa" },
      { value: "3", label: "3 - palavras inapropriadas" },
      { value: "2", label: "2 - sons incompreensíveis" },
      { value: "1", label: "1 - nenhuma" },
      { value: "intubated", label: "NT - intubado/traqueostomizado; documentar" },
      { value: "not-testable", label: "NT - não testável por outro fator; documentar" },
    ],
  },
  {
    kind: "select",
    name: "motor",
    label: "Resposta motora",
    placeholder: "Selecione a resposta motora",
    options: [
      { value: "6", label: "6 - obedece comandos" },
      { value: "5", label: "5 - localiza a pressão" },
      { value: "4", label: "4 - flexão normal à pressão" },
      { value: "3", label: "3 - flexão anormal" },
      { value: "2", label: "2 - extensão" },
      { value: "1", label: "1 - nenhuma" },
      { value: "not-testable", label: "NT - não testável; documentar o impedimento" },
    ],
  },
  {
    kind: "select",
    name: "unreactivePupils",
    label: "Pupilas não reagentes",
    placeholder: "Selecione a reatividade pupilar",
    options: [
      { value: "0", label: "0 - ambas reagentes" },
      { value: "1", label: "1 - uma não reagente" },
      { value: "2", label: "2 - nenhuma reagente" },
      { value: "not-testable", label: "NT - reatividade não testável; documentar o fator" },
    ],
  },
];

export function buildGcspInput(form: SimpleFormState): GcspInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, gcspFields, gcspInputSchema, {
    numericSelects: ["eye", "verbal", "motor", "unreactivePupils"],
    numericSelectSentinels: {
      eye: ["not-testable"],
      verbal: ["not-testable", "intubated"],
      motor: ["not-testable"],
      unreactivePupils: ["not-testable"],
    },
  });
}
