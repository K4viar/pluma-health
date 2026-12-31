import { expect, test } from "bun:test";
import { ageHours, mgPerDl } from "@pluma/medcalc-core/shared/lib/units";
import { buildGrowthChartModel } from "../../../apps/neonatal-pediatrics/bmi-universal/components/growthChartModel";
import { buildThresholdChartModel } from "../../../apps/neonatal-pediatrics/neonatal-bilirubin/lib/chartModel";

test("the pediatric growth chart shows the outlying patient alongside the supplied reference", () => {
  const reference = {
    ageRange: { min: 24, max: 60, label: "Referência sintética", corrected: false },
    curves: [{ dataKey: "P50", percentile: 50, label: "P50", styleKey: 0 as const }],
    chartData: [{ age: 48, P50: 103 }],
  };
  const model = buildGrowthChartModel(reference, 48, "height", 140, "overweight");
  expect(model.chartData).toEqual([{ age: 48, P50: 103 }]);
  expect(model.patientData).toEqual([{ age: 48, value: 140 }]);
  expect(model.valueDomain[0]).toBeLessThanOrEqual(103);
  expect(model.valueDomain[1]).toBeGreaterThan(140);
  expect(model.patientColorKey).toBe("warning");
});

test("bilirubin plots preserve the supplied series and keep an outlying measurement in view", () => {
  const aap = buildThresholdChartModel({
    chartMode: "aap",
    currentAgeHours: 36,
    measurements: [
      { id: "current", ageHours: ageHours(36), value: mgPerDl(23), unit: "mg/dL", type: "bst" },
    ],
    phototherapy: { "24": 10, "48": 12 },
    exchange: { "24": 20, "48": 22 },
  });
  expect(aap.data).toEqual([
    { hour: 24, phototherapy: 10, exchange: 20 },
    { hour: 36, currentValue: 23 },
    { hour: 48, phototherapy: 12, exchange: 22 },
  ]);
  expect(aap.xDomain).toEqual([18, 48]);
  expect(aap.yDomain).toEqual([0, 26]);

  const bhutani = buildThresholdChartModel({
    chartMode: "bhutani",
    currentAgeHours: 36,
    measurements: [],
    bhutaniData: [{ hour: 18, percentile40: 4.5, percentile75: 5.5, percentile95: 7 }],
    phototherapy: { "24": 10 },
  });
  expect(bhutani.data).toEqual([
    { hour: 18, percentile40: 4.5, percentile75: 5.5, percentile95: 7 },
  ]);
});
