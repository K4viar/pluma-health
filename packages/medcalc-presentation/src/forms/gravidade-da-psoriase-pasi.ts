import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  pasiInputSchema,
  type PasiInput,
  type PasiRegionInput,
} from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-psoriase-pasi/schema";

type PasiRegionKey = keyof PasiInput;
type PasiFormField = `${PasiRegionKey}.${keyof PasiRegionInput}`;

const regions: ReadonlyArray<{ key: PasiRegionKey; label: string }> = [
  { key: "head", label: "Cabeça" },
  { key: "upperLimbs", label: "Membros superiores" },
  { key: "trunk", label: "Tronco" },
  { key: "lowerLimbs", label: "Membros inferiores" },
];
const areaOptions = Array.from({ length: 7 }, (_, index) => ({
  value: String(index),
  label: String(index),
}));

const pasiSignHelper =
  "Intensidade: 0 ausente; 1 leve; 2 moderada; 3 acentuada; 4 muito acentuada.";

export const INITIAL_PASI_FORM_STATE: Record<PasiFormField, string> = {
  ["head.erythema"]: "",
  ["head.induration"]: "",
  ["head.scaling"]: "",
  ["head.area"]: "",
  ["upperLimbs.erythema"]: "",
  ["upperLimbs.induration"]: "",
  ["upperLimbs.scaling"]: "",
  ["upperLimbs.area"]: "",
  ["trunk.erythema"]: "",
  ["trunk.induration"]: "",
  ["trunk.scaling"]: "",
  ["trunk.area"]: "",
  ["lowerLimbs.erythema"]: "",
  ["lowerLimbs.induration"]: "",
  ["lowerLimbs.scaling"]: "",
  ["lowerLimbs.area"]: "",
};

export const pasiFields: SimpleCalculatorField[] = regions.flatMap(({ key, label }) => [
  {
    kind: "integer",
    name: `${key}.erythema`,
    label: `${label}: eritema`,
    helper: pasiSignHelper,
    min: 0,
    max: 4,
  },
  {
    kind: "integer",
    name: `${key}.induration`,
    label: `${label}: infiltração/espessura`,
    helper: pasiSignHelper,
    min: 0,
    max: 4,
  },
  {
    kind: "integer",
    name: `${key}.scaling`,
    label: `${label}: descamação`,
    helper: pasiSignHelper,
    min: 0,
    max: 4,
  },
  {
    kind: "select",
    name: `${key}.area`,
    label: `${label}: área acometida`,
    helper: "Escolha a faixa percentual acometida dentro desta região corporal.",
    placeholder: "Selecione a faixa...",
    options: areaOptions,
  },
]);

const numericSelects = regions.map(({ key }) => `${key}.area`);
const fieldPaths = Object.fromEntries(pasiFields.map(({ name }) => [name, name]));

export function buildPasiInput(form: SimpleFormState): PasiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, pasiFields, pasiInputSchema, {
    numericSelects,
    fieldPaths,
    mapInput: (values) =>
      Object.fromEntries(
        regions.map(({ key }) => [
          key,
          {
            erythema: values[`${key}.erythema`],
            induration: values[`${key}.induration`],
            scaling: values[`${key}.scaling`],
            area: values[`${key}.area`],
          },
        ]),
      ),
  });
}
