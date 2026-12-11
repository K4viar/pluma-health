import type { BmiGrowthChart } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import type { ThresholdChartPoint } from "./neonatal-bilirubin/lib/chartModel";

const rose = "rgb(225 29 72)";
const amber = "rgb(183 121 31)";
const orange = "rgb(217 119 6)";

export const growthCurveColors = {
  [-3]: "rgb(220 53 69)",
  [-2]: rose,
  [-1]: amber,
  0: "rgb(5 150 105)",
  1: amber,
  2: orange,
  3: "rgb(184 107 22)",
} satisfies Record<BmiGrowthChart["curves"][number]["styleKey"], string>;

export const bilirubinCurveColors = {
  percentile40: amber,
  percentile75: orange,
  percentile95: rose,
  exchange: rose,
  currentValue: "rgb(99 102 241)",
  phototherapy: "rgb(2 132 199)",
} satisfies Record<Exclude<keyof ThresholdChartPoint, "hour">, string>;
