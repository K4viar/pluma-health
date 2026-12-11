import { parseSchemaForm } from "@pluma/medcalc-presentation";
import {
  fetalBiometryInputSchema,
  type FetalBiometryInput,
} from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";

export type FetalBiometryFormInput = {
  gaWeeks: string;
  gaDays: string;
  measurements: Record<string, string>;
};

export const INITIAL_FETAL_BIOMETRY_FORM: FetalBiometryFormInput = {
  gaWeeks: "",
  gaDays: "",
  measurements: {},
};

export function parseFetalBiometryForm(form: FetalBiometryFormInput) {
  return parseSchemaForm(
    { gaWeeks: form.gaWeeks, gaDays: form.gaDays },
    [
      { kind: "integer", name: "gaWeeks", label: "Semanas" },
      { kind: "integer", name: "gaDays", label: "Dias" },
    ],
    fetalBiometryInputSchema,
    {
      digitOnlyFields: ["gaWeeks", "gaDays"],
      context: { measurements: form.measurements },
    },
  );
}

export function buildFetalBiometryInput(form: FetalBiometryFormInput): FetalBiometryInput | null {
  return parseFetalBiometryForm(form).input;
}
