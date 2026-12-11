import type { CalculatorTone } from "../../../../shared/components/calculator/index";
import type { NutritionalStatus } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";

export function getGrowthStatusTone(status: NutritionalStatus): CalculatorTone {
  return growthStatusTones[status];
}

const growthStatusTones: Record<NutritionalStatus, CalculatorTone> = {
  severe_underweight: "danger",
  underweight: "warning",
  normal: "success",
  overweight: "warning",
  obese: "danger",
  unknown: "neutral",
};
