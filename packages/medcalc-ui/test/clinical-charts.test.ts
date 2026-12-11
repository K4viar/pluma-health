import { describe, expect, it } from "bun:test";
import { evaluateBmiGrowthChart } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/calculate";
import { loadNeonatalBilirubinChart } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/calculate";
import { ageHours, mgPerDl } from "@pluma/medcalc-core/shared/lib/units";
import { buildGrowthChartModel } from "../src/apps/neonatal-pediatrics/bmi-universal/components/growthChartModel";
import { buildThresholdChartModel } from "../src/apps/neonatal-pediatrics/neonatal-bilirubin/lib/chartModel";

describe("clinical chart models", () => {
  it("plots WHO/CDC growth chart curves and keeps patient measurements within domain", async () => {
    const cdc = await evaluateBmiGrowthChart({
      sex: "M",
      ageMonths: 120,
      population: "standard",
      chartType: "bmi",
      displayMode: "percentile",
    });
    if (!cdc.ok) throw new Error(cdc.reason);
    const model = buildGrowthChartModel(cdc.value, 120, "bmi", 17.8571, "normal");
    expect(model.curves.map((curve) => curve.percentile)).toEqual([3, 5, 10, 50, 85, 95, 97]);
    expect(model.chartData.find((point) => point.age === 120)?.["P95"]).toBeCloseTo(22.105, 2);

    const who = await evaluateBmiGrowthChart({
      sex: "M",
      ageMonths: 18,
      population: "standard",
      chartType: "bmi",
      displayMode: "percentile",
    });
    if (!who.ok) throw new Error(who.reason);
    expect(who.value.ageRange).toMatchObject({ min: 0, max: 23, label: "0-23 meses (WHO)" });

    const height = await evaluateBmiGrowthChart({
      sex: "M",
      ageMonths: 48,
      population: "standard",
      chartType: "height",
      displayMode: "zscore",
    });
    if (!height.ok) throw new Error(height.reason);
    const zModel = buildGrowthChartModel(height.value, 48, "height", 140, "overweight");
    expect(zModel.valueDomain[1]).toBeGreaterThan(140);
    expect(zModel.patientColorKey).toBe("warning");
  });

  it("builds AAP threshold and Bhutani neonatal bilirubin chart models", async () => {
    const aap = buildThresholdChartModel({
      chartMode: "aap",
      currentAgeHours: 36,
      measurements: [
        { id: "current", ageHours: ageHours(36), value: mgPerDl(23), unit: "mg/dL", type: "bst" },
      ],
      phototherapy: { "24": 10, "48": 12 },
      exchange: { "24": 20, "48": 22 },
    });
    expect(aap.xDomain).toEqual([18, 48]);
    expect(aap.yDomain).toEqual([0, 26]);

    const bhutani = await loadNeonatalBilirubinChart({ protocol: "bhutani" });
    if (!bhutani.ok || bhutani.value.protocol !== "bhutani")
      throw new Error("Expected Bhutani curve");
    const model = buildThresholdChartModel({
      chartMode: "bhutani",
      currentAgeHours: 36,
      measurements: [],
      bhutaniData: bhutani.value.bhutaniData.slice(0, 2),
    });
    expect(model.data[0]).toMatchObject({ hour: 18, percentile40: 4.5, percentile95: 7 });
    expect(model.data[0]).not.toHaveProperty("phototherapy");
  });
});
