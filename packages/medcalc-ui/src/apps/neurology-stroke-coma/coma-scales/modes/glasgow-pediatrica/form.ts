import { Option, Schema } from "effect";
import {
  readFormInteger,
  readFormSelect,
  type SimpleFormState,
} from "@pluma/medcalc-presentation";

import { pediatricGcsInputSchema } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/schema";
import {
  getPediatricGcsDescriptorSet,
  type PediatricGcsAgeGroups,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/age";
import type { PediatricGcsInput } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/schema";

export {
  PEDIATRIC_GCS_EYE_OPTIONS,
  PEDIATRIC_GCS_OPTIONS_BY_AGE,
  type PediatricGcsOption,
} from "@pluma/medcalc-presentation/instruments/glasgow-pediatrica";
type ComponentValue = number | "intubated" | "not-testable";

function readComponent(form: SimpleFormState, name: string): ComponentValue | null {
  const modifier = readFormSelect(form, name, ["intubated", "not-testable"] as const);
  if (modifier) return modifier;
  return readFormInteger(form, name);
}

export function buildPediatricGcsInput(form: SimpleFormState): PediatricGcsInput | null {
  const ageMonths = readFormInteger(form, "ageMonths");
  const eye = readComponent(form, "eye");
  const verbal = readComponent(form, "verbal");
  const motor = readComponent(form, "motor");

  const parsed = Schema.decodeUnknownOption(pediatricGcsInputSchema)({
    ageMonths,
    eye,
    verbal,
    motor,
  });
  return Option.isSome(parsed) ? parsed.value : null;
}

export function changePediatricGcsAge(
  form: SimpleFormState,
  value: string,
  groups: PediatricGcsAgeGroups,
): SimpleFormState {
  const currentGroup = getPediatricGcsDescriptorSet(readFormInteger(form, "ageMonths"), groups);
  const nextGroup = getPediatricGcsDescriptorSet(
    readFormInteger({ ageMonths: value }, "ageMonths"),
    groups,
  );
  return currentGroup !== nextGroup
    ? { ...form, ageMonths: value, verbal: "", motor: "" }
    : { ...form, ageMonths: value };
}
