import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import type { VitalSigns } from "@pluma/contracts/clinical-summary";
import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";

type Lab = PatientLongitudinalContext["labs"][number];

const day = (value: string) => (value.length === 10 ? value : localCalendarDay(new Date(value)));

// Date-only observations carry no time of day; retain same-day values when their order is unknown.
export function latestMeasurements(labs: readonly Lab[]): Lab[] {
  const sorted = labs.toSorted(
    (a, b) =>
      day(b.measuredAt).localeCompare(day(a.measuredAt)) ||
      Date.parse(b.measuredAt) - Date.parse(a.measuredAt),
  );
  const groups = new Map<string, Lab[]>();
  for (const lab of sorted) {
    const key = JSON.stringify([lab.analyte, lab.unit]);
    const group = groups.get(key);
    if (!group) groups.set(key, [lab]);
    else if (group[0] && day(group[0].measuredAt) === day(lab.measuredAt)) group.push(lab);
  }
  const visible = new Set<string>();
  for (const group of groups.values()) {
    const latest = group[0];
    if (!latest) continue;
    if (group.some((lab) => lab.measuredAt.length === 10)) {
      for (const lab of group) visible.add(lab.id);
    } else {
      for (const lab of group) {
        if (Date.parse(lab.measuredAt) === Date.parse(latest.measuredAt)) visible.add(lab.id);
      }
    }
  }
  return sorted.filter((lab) => visible.has(lab.id));
}

const metric = (value: number | null | undefined, unit: string) =>
  value == null ? null : `${value.toLocaleString("pt-BR")} ${unit}`;

const vitalFields = [
  ["PA", (item: VitalSigns) => (item.bloodPressure.trim() ? `${item.bloodPressure} mmHg` : null)],
  ["FC", (item: VitalSigns) => metric(item.heartRateBpm, "bpm")],
  ["FR", (item: VitalSigns) => metric(item.respiratoryRateBpm, "irpm")],
  [
    "SpO₂",
    (item: VitalSigns) =>
      item.oxygenSaturationPercent == null
        ? null
        : `${item.oxygenSaturationPercent.toLocaleString("pt-BR")}%`,
  ],
  ["Peso", (item: VitalSigns) => metric(item.weightKg, "kg")],
  ["Altura", (item: VitalSigns) => metric(item.heightCm, "cm")],
  ["IMC", (item: VitalSigns) => metric(item.bmi, "kg/m²")],
  ["Temperatura", (item: VitalSigns) => metric(item.temperatureC, "°C")],
] as const;

export function latestVitalValues(records: readonly VitalSigns[]) {
  const sorted = records.toSorted((a, b) => Date.parse(b.takenAt) - Date.parse(a.takenAt));
  return vitalFields.flatMap(([label, read]) => {
    const latest = sorted.find((item) => read(item) !== null);
    if (!latest) return [];
    const values = new Set(
      sorted
        .filter((item) => Date.parse(item.takenAt) === Date.parse(latest.takenAt))
        .flatMap((item) => {
          const value = read(item);
          return value === null ? [] : [value];
        }),
    );
    return [{ label, values: [...values], takenAt: latest.takenAt }];
  });
}

export { labTrends, vitalTrends } from "@pluma/client-runtime/clinical-trends";
