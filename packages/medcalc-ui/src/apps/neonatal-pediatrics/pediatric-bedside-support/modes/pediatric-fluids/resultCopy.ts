import type { CalculatorMetadata } from "../../../../../registry/contracts";
import { formatClinicalResultCopy } from "@pluma/medcalc-presentation";
import type { PediatricFluidsResult } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/schema";

export function formatFluidsResultCopy(
  meta: CalculatorMetadata,
  result: PediatricFluidsResult,
  inputs: readonly { label: string; value: string; unit?: string }[],
): string {
  return formatClinicalResultCopy({
    name: meta.name,
    version: meta.version,
    results: [
      {
        label: "Manutenção horária 4-2-1",
        value: String(result.hourlyMaintenanceMl),
        unit: "mL/h",
      },
      { label: "Holliday-Segar diário", value: String(result.dailyMaintenanceMl), unit: "mL/24 h" },
      {
        label: "Bolus",
        value: result.bolusMl === null ? "Não calculado" : String(result.bolusMl),
        ...(result.bolusMl === null ? {} : { unit: "mL" }),
      },
      {
        label: "Déficit",
        value: result.fluidDeficitMl === null ? "Não calculado" : String(result.fluidDeficitMl),
        ...(result.fluidDeficitMl === null ? {} : { unit: "mL" }),
      },
      { label: "Segmentos", value: result.maintenanceSegments.join(" + ") },
    ],
    inputs,
    interpretation: result.interpretation,
    references: meta.references,
  });
}
