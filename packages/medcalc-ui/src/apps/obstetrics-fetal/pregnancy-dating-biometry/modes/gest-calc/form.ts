import type { SimpleCalculatorField } from "@pluma/medcalc-presentation";
import { parseSchemaForm } from "@pluma/medcalc-presentation";
import {
  gestCalcInputSchema,
  type CalculationMode,
  type GestCalcInput,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

export interface GestCalcFormInput {
  mode: CalculationMode;
  dumDate: string;
  usgDate: string;
  usgWeeks: string;
  usgDays: string;
  manualWeeks: string;
  manualDays: string;
  isFirstUltrasound: boolean | null;
  referenceDate: string;
}

export const INITIAL_GEST_CALC_FORM: GestCalcFormInput = {
  mode: "DUM",
  dumDate: "",
  usgDate: "",
  usgWeeks: "",
  usgDays: "",
  manualWeeks: "",
  manualDays: "",
  isFirstUltrasound: null,
  referenceDate: "",
};

export function parseGestCalcForm(form: GestCalcFormInput) {
  const fields: SimpleCalculatorField[] = [];
  if (form.mode === "DUM" || form.mode === "USG") {
    fields.push({ kind: "date", name: "dumDate", label: "Data da Última Menstruação" });
  }
  if (form.mode === "USG") {
    fields.push(
      { kind: "date", name: "usgDate", label: "Data do Exame" },
      { kind: "integer", name: "usgWeeks", label: "Semanas no ultrassom" },
      { kind: "integer", name: "usgDays", label: "Dias no ultrassom" },
    );
  }
  if (form.mode === "IG_MANUAL") {
    fields.push(
      { kind: "integer", name: "manualWeeks", label: "Semanas atuais" },
      { kind: "integer", name: "manualDays", label: "Dias atuais" },
    );
  }
  return parseSchemaForm(
    { ...form, isFirstUltrasound: form.isFirstUltrasound ?? undefined },
    fields,
    gestCalcInputSchema,
    {
      optionalFields: form.mode === "USG" ? ["dumDate"] : [],
      digitOnlyFields: ["usgWeeks", "usgDays", "manualWeeks", "manualDays"],
      mapInput: (values) => ({
        mode: form.mode,
        dumDate: form.mode === "DUM" || form.mode === "USG" ? (values["dumDate"] ?? null) : null,
        usgDate: form.mode === "USG" ? (values["usgDate"] ?? null) : null,
        usgWeeks: form.mode === "USG" ? values["usgWeeks"] : 0,
        usgDays: form.mode === "USG" ? values["usgDays"] : 0,
        manualWeeks: form.mode === "IG_MANUAL" ? values["manualWeeks"] : 0,
        manualDays: form.mode === "IG_MANUAL" ? values["manualDays"] : 0,
        isFirstUltrasound: form.mode === "USG" ? form.isFirstUltrasound : null,
        referenceDate: form.referenceDate,
      }),
    },
  );
}

export function buildGestCalcInput(form: GestCalcFormInput): GestCalcInput | null {
  return parseGestCalcForm(form).input;
}
