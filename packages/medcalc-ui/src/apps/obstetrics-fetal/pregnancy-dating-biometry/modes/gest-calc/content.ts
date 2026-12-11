import type { GestCalcInput } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";

export const INITIAL_INPUT: GestCalcInput = {
  mode: "DUM",
  dumDate: null,
  usgDate: null,
  usgWeeks: 0,
  usgDays: 0,
  manualWeeks: 0,
  manualDays: 0,
  isFirstUltrasound: null,
  referenceDate: "1970-01-01",
};

export const MODE_OPTIONS = [
  { value: "DUM", label: "DUM" },
  { value: "USG", label: "USG" },
  { value: "IG_MANUAL", label: "Manual" },
] satisfies {
  value: GestCalcInput["mode"];
  label: string;
}[];

export const FIELD_LABELS = {
  dumDate: "Data da Última Menstruação",
  usgDate: "Data do Ultrassom",
  usgWeeks: "Semanas no USG",
  usgDays: "Dias no USG",
  manualWeeks: "Semanas informadas",
  manualDays: "Dias informados",
  isFirstUltrasound: "Primeiro ultrassom da gestação",
  referenceDate: "Data de referência",
};
