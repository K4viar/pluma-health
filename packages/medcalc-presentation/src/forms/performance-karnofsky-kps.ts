import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  kpsInputSchema,
  type KpsInput,
} from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/performance-karnofsky-kps/schema";

export const kpsOptions = [
  { value: "100", label: "100 - Normal, sem queixas, sem evidências de doença" },
  {
    value: "90",
    label: "90 - Capaz de fazer atividades habituais; mínimos sinais e sintomas da doença",
  },
  {
    value: "80",
    label:
      "80 - Capaz de fazer atividades habituais com esforço; alguns sinais e sintomas da doença",
  },
  {
    value: "70",
    label:
      "70 - Capaz de cuidar de si mesmo; incapaz de fazer atividades habituais ou trabalho ativo",
  },
  {
    value: "60",
    label: "60 - Necessita de assistência ocasional, mas é capaz de cuidar de suas necessidades",
  },
  { value: "50", label: "50 - Assistência considerável e cuidados médicos frequentes" },
  { value: "40", label: "40 - Incapaz; precisa de cuidados especiais e assistência" },
  {
    value: "30",
    label:
      "30 - Gravemente incapacitado; cuidados institucionais/hospitalares/equivalentes; morte não iminente",
  },
  {
    value: "20",
    label:
      "20 - Gravemente doente; cuidados institucionais/hospitalares/equivalentes e suporte ativo",
  },
  { value: "10", label: "10 - Morrendo; processo de morte progredindo rapidamente" },
  { value: "0", label: "0 - Morto" },
];

export const kpsFields: SimpleCalculatorField[] = [
  { kind: "select", name: "score", label: "KPS", placeholder: "Selecione...", options: kpsOptions },
];

export function buildKpsInput(form: SimpleFormState): KpsInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, kpsFields, kpsInputSchema);
}
