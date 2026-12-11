import { firstBhutaniSample } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/adapters";
import type { BilirubinMeasurement } from "@pluma/medcalc-presentation/resultCharts";
import {
  parseFiniteNumber,
  isAmbiguousThousandsGrouping,
} from "@pluma/medcalc-core/shared/lib/numbers";
import type { Draft } from "./form";

export interface MeasurementRecord {
  sample: BilirubinMeasurement;
  draft: Draft | null;
}

export function precedingBhutaniSample(
  records: readonly MeasurementRecord[],
  editingId: string | null,
  input: Readonly<Record<string, unknown>> | null,
) {
  if (
    input?.protocol !== "bhutani" ||
    typeof input.ageHours !== "number" ||
    typeof input.bilirubinTotal !== "number"
  )
    return null;
  const candidate = { type: "bst", ageHours: input.ageHours, value: input.bilirubinTotal };
  const samples = records.map(({ sample }) => (sample.id === editingId ? candidate : sample));
  const first = firstBhutaniSample([...samples, candidate]);
  return first && (first.ageHours !== candidate.ageHours || first.value !== candidate.value)
    ? first
    : null;
}

export function replaceMeasurement(
  draft: Draft,
  paths: readonly string[],
  sample: { ageHours: number; value: number } | null,
): Draft {
  const next = { ...draft };
  for (const path of paths) {
    if (path.endsWith("/cohortConfirmed")) delete next[path];
    if (path.endsWith("/ageHours") || path.endsWith("/bilirubinTotal")) {
      if (sample) next[path] = String(path.endsWith("/ageHours") ? sample.ageHours : sample.value);
      else delete next[path];
    }
  }
  return next;
}

export interface TrendDraft {
  id: string;
  age: string;
  value: string;
  type: BilirubinMeasurement["type"] | null;
}

export function readTrend(draft: TrendDraft | null): BilirubinMeasurement | null {
  if (
    !draft?.type ||
    isAmbiguousThousandsGrouping(draft.age) ||
    isAmbiguousThousandsGrouping(draft.value)
  )
    return null;
  const ageHours = parseFiniteNumber(draft.age);
  const value = parseFiniteNumber(draft.value);
  if (ageHours === null || value === null || ageHours < 0 || value < 0) return null;
  return { id: draft.id, ageHours, value, unit: "mg/dL", type: draft.type };
}
