import type { ComponentType } from "react";
import type { CalculatorAppProps } from "@pluma/medcalc-core/registry/contracts";
export * from "@pluma/medcalc-core/registry/contracts";
export type CalculatorComponent = ComponentType<CalculatorAppProps>;

export const calculatorIntents = [
  "risk-prognosis",
  "diagnosis-triage",
  "severity-classification",
  "dosing-infusion",
  "conversion",
  "growth-percentiles",
  "laboratory-equation",
  "procedure-support",
  "monitoring-follow-up",
] as const;

export type CalculatorIntent = (typeof calculatorIntents)[number];
