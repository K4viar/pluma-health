import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  issInputSchema,
  type IssInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/iss-gravidade-no-trauma/schema";

const aisSeverityOptions: { value: string; label: string }[] = [
  { value: "0", label: "0 - sem lesão" },
  { value: "1", label: "1 - menor" },
  { value: "2", label: "2 - moderada" },
  { value: "3", label: "3 - séria" },
  { value: "4", label: "4 - grave" },
  { value: "5", label: "5 - crítica" },
  { value: "6", label: "6 - máxima (AIS 6)" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "headNeckAis",
    label: "Cabeça/pescoço",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
  {
    kind: "select",
    name: "faceAis",
    label: "Face",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
  {
    kind: "select",
    name: "chestAis",
    label: "Tórax",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
  {
    kind: "select",
    name: "abdomenPelvisAis",
    label: "Abdome/pelve",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
  {
    kind: "select",
    name: "extremitiesPelvicGirdleAis",
    label: "Extremidades/cintura pélvica",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
  {
    kind: "select",
    name: "externalAis",
    label: "Externo",
    placeholder: "Selecione o AIS",
    helper: "Maior AIS codificado nesta região; 0 significa ausência de lesão.",
    options: aisSeverityOptions,
  },
];

export function buildInput(form: SimpleFormState): IssInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, issInputSchema, {
    numericSelects: [
      "headNeckAis",
      "faceAis",
      "chestAis",
      "abdomenPelvisAis",
      "extremitiesPelvicGirdleAis",
      "externalAis",
    ],
  });
}
