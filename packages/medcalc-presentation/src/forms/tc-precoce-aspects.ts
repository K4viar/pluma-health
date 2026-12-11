import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  aspectsInputSchema,
  type AspectsInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/tc-precoce-aspects/schema";

const REGION_OPTIONS = [
  { value: "false", label: "Não - sem alteração precoce" },
  { value: "true", label: "Sim - alteração precoce presente" },
];

export const aspectsFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "hasCaudateChange",
    label: "Caudado",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasLentiformChange",
    label: "Núcleo lentiforme",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasInternalCapsuleChange",
    label: "Cápsula interna",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasInsulaChange",
    label: "Ínsula",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM1Change",
    label: "M1",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM2Change",
    label: "M2",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM3Change",
    label: "M3",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM4Change",
    label: "M4",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM5Change",
    label: "M5",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
  {
    kind: "select",
    name: "hasM6Change",
    label: "M6",
    placeholder: "Selecione",
    options: REGION_OPTIONS,
  },
];

export function buildAspectsInput(form: SimpleFormState): AspectsInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, aspectsFields, aspectsInputSchema, {
    mapInput: (values) => ({
      ...values,
      hasCaudateChange: values["hasCaudateChange"] === "true",
      hasLentiformChange: values["hasLentiformChange"] === "true",
      hasInternalCapsuleChange: values["hasInternalCapsuleChange"] === "true",
      hasInsulaChange: values["hasInsulaChange"] === "true",
      hasM1Change: values["hasM1Change"] === "true",
      hasM2Change: values["hasM2Change"] === "true",
      hasM3Change: values["hasM3Change"] === "true",
      hasM4Change: values["hasM4Change"] === "true",
      hasM5Change: values["hasM5Change"] === "true",
      hasM6Change: values["hasM6Change"] === "true",
    }),
  });
}
