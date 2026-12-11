import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { SORE_THROAT_MODES } from "./soreThroatModes";
import {
  soreThroatInputSchema,
  soreThroatModeSchema,
  type SoreThroatInput,
  type SoreThroatMode,
} from "@pluma/medcalc-core/apps/emergency-trauma/sore-throat/schema";
const ageField: SimpleCalculatorField = {
  kind: "integer",
  name: "ageYears",
  label: "Idade",
  unit: "anos",
  min: 3,
  max: 130,
  helper: "Necessária para conferir a população de aplicação.",
};
const sharedCentorMcisaacFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "tenderAnteriorCervicalNodes",
    label: "Linfonodos cervicais anteriores dolorosos",
  },
  { kind: "yes-no", name: "coughAbsent", label: "Ausência de tosse" },
];
export const soreThroatFields: Record<SoreThroatMode, SimpleCalculatorField[]> = {
  centor: [
    ageField,
    { kind: "yes-no", name: "historyOfTemperatureGt38", label: "História de temperatura > 38 °C" },
    { kind: "yes-no", name: "tonsillarExudate", label: "Exsudato tonsilar" },
    ...sharedCentorMcisaacFields,
  ],
  mcisaac: [
    ageField,
    {
      kind: "yes-no",
      name: "reportedOrMeasuredTemperatureGt38",
      label: "Temperatura > 38 °C relatada ou medida",
    },
    { kind: "yes-no", name: "tonsillarExudateOrSwelling", label: "Exsudato ou edema tonsilar" },
    ...sharedCentorMcisaacFields,
  ],
  feverpain: [
    ageField,
    { kind: "yes-no", name: "feverLast24Hours", label: "Febre nas últimas 24 h" },
    { kind: "yes-no", name: "purulence", label: "Exsudato/pus tonsilar" },
    { kind: "yes-no", name: "attendsRapidlyWithin3Days", label: "Consulta em até 3 dias" },
    { kind: "yes-no", name: "severelyInflamedTonsils", label: "Tonsilas muito inflamadas" },
    { kind: "yes-no", name: "noCoughOrCoryza", label: "Sem tosse ou coriza" },
  ],
};

export function buildSoreThroatInput(
  form: SimpleFormState,
  mode: SoreThroatMode,
): SoreThroatInput | null {
  return parseInput(form, mode).input;
}

const modeSchema = Schema.Struct({ mode: soreThroatModeSchema });
const modeFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "mode",
    label: "Instrumento para dor de garganta",
    options: [...SORE_THROAT_MODES],
  },
];

export function parseInput(form: SimpleFormState, mode: SoreThroatMode) {
  const selection = parseSchemaForm({ mode }, modeFields, modeSchema);
  if (!selection.input) return { ...selection, input: null };
  return parseSchemaForm(form, soreThroatFields[selection.input.mode], soreThroatInputSchema, {
    context: selection.input,
  });
}
