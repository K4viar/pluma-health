import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";

import {
  bishopInputSchema,
  type BishopScoreInput,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/schema";

export type BishopScoreFormInput = {
  dilationCm: string;
  effacementPercent: string;
  station: BishopScoreInput["station"] | null;
  consistency: BishopScoreInput["consistency"] | null;
  position: BishopScoreInput["position"] | null;
};

export const INITIAL_BISHOP_FORM_INPUT: BishopScoreFormInput = {
  dilationCm: "",
  effacementPercent: "",
  station: null,
  consistency: null,
  position: null,
};

const bishopFields: SimpleCalculatorField[] = [
  { kind: "number", name: "dilationCm", label: "Dilatação" },
  { kind: "number", name: "effacementPercent", label: "Apagamento" },
  { kind: "number", name: "station", label: "Estação" },
  {
    kind: "select",
    name: "consistency",
    label: "Consistência",
    options: bishopInputSchema.fields.consistency.literals.map((value) => ({
      value,
      label: value,
    })),
  },
  {
    kind: "select",
    name: "position",
    label: "Posição",
    options: bishopInputSchema.fields.position.literals.map((value) => ({ value, label: value })),
  },
];

export function parseBishopScoreForm(input: BishopScoreFormInput) {
  return parseSchemaForm(
    {
      ...input,
      station: input.station === null ? "" : String(input.station),
      consistency: input.consistency ?? "",
      position: input.position ?? "",
    },
    bishopFields,
    bishopInputSchema,
  );
}

export function buildBishopScoreInput(input: BishopScoreFormInput): BishopScoreInput | null {
  return parseBishopScoreForm(input).input;
}
