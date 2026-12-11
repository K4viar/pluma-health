import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  classicFisherSchema,
  modifiedFisherSchema,
  type FisherInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/schema";

const fisherOptions = [
  { value: "1", label: "Fisher 1 - sem sangue subaracnoideo visível" },
  { value: "2", label: "Fisher 2 - sangue difuso ou camada vertical < 1 mm" },
  { value: "3", label: "Fisher 3 - coágulo localizado ou camada vertical >= 1 mm" },
  {
    value: "4",
    label:
      "Fisher 4 - sangue intracerebral/intraventricular com HSA fina, difusa ou ausente, sem coágulo cisternal espesso",
  },
];

export const fisherFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "grade",
    label: "Grau Fisher",
    placeholder: "Selecione o grau Fisher",
    options: fisherOptions,
  },
];

export function buildFisherInput(form: SimpleFormState): FisherInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fisherFields, classicFisherSchema);
}

export const modifiedFisherFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "bloodPattern",
    label: "Sangue subaracnoideo na TC inicial",
    options: [
      { value: "absent", label: "Ausente" },
      { value: "thin", label: "Fino, focal ou difuso" },
      { value: "thick", label: "Espesso, focal ou difuso" },
    ],
  },
  {
    kind: "select",
    name: "ivh",
    label: "Hemorragia intraventricular",
    options: [
      { value: "absent", label: "Ausente" },
      { value: "present", label: "Presente" },
    ],
  },
];

export function parseModifiedInput(form: SimpleFormState) {
  return parseSchemaForm(form, modifiedFisherFields, modifiedFisherSchema, {
    context: { mode: "modified" },
  });
}
