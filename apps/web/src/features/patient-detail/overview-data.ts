import { localCalendarDay } from "@medsuite/shared/agenda-calendar";
import type { VitalSigns } from "@medsuite/contracts/clinical-summary";
import type { PatientLongitudinalContext } from "@medsuite/contracts/realtime/encounter-api";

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

type TrendPoint = { id: string; date: string; day: string; value: number };
export type TrendSeries = { id: string; label: string; unit: string | null; points: TrendPoint[] };

function addTrendPoint(
  series: Map<string, TrendSeries>,
  id: string,
  label: string,
  unit: string | null,
  recordId: string,
  date: string,
  value: number | null | undefined,
) {
  if (value == null || !Number.isFinite(value) || !Number.isFinite(Date.parse(date))) return;
  let entry = series.get(id);
  if (!entry) {
    entry = { id, label, unit, points: [] };
    series.set(id, entry);
  }
  entry.points.push({ id: recordId, date, day: day(date), value });
}

function availableTrends(series: Map<string, TrendSeries>) {
  return [...series.values()]
    .filter(({ points }) => new Set(points.map((point) => point.day)).size >= 2)
    .map((entry) => ({
      ...entry,
      points: entry.points.toSorted(
        (a, b) =>
          a.day.localeCompare(b.day) || a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
      ),
    }));
}

export function labTrends(records: readonly Lab[]): TrendSeries[] {
  const series = new Map<string, TrendSeries>();
  for (const lab of records) {
    if (typeof lab.value !== "number" || !lab.unit?.trim()) continue;
    addTrendPoint(
      series,
      JSON.stringify([lab.analyte, lab.unit]),
      lab.analyte,
      lab.unit,
      lab.id,
      lab.measuredAt,
      lab.value,
    );
  }
  return availableTrends(series);
}

export function vitalTrends(records: readonly VitalSigns[]): TrendSeries[] {
  const series = new Map<string, TrendSeries>();
  for (const vital of records) {
    const pressure =
      /^(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:[/x]|por)\s*(\d{1,3}(?:[.,]\d{1,2})?)(?:\s*mmHg)?$/iu.exec(
        vital.bloodPressure.trim(),
      );
    const fields: readonly [string, string, number | null | undefined][] = [
      ["PAS", "mmHg", pressure?.[1] ? Number(pressure[1].replace(",", ".")) : null],
      ["PAD", "mmHg", pressure?.[2] ? Number(pressure[2].replace(",", ".")) : null],
      ["FC", "bpm", vital.heartRateBpm],
      ["FR", "irpm", vital.respiratoryRateBpm],
      ["SpO₂", "%", vital.oxygenSaturationPercent],
      ["Peso", "kg", vital.weightKg],
      ["Altura", "cm", vital.heightCm],
      ["IMC", "kg/m²", vital.bmi],
      ["Temperatura", "°C", vital.temperatureC],
    ];
    for (const [label, unit, value] of fields)
      addTrendPoint(series, label, label, unit, vital.id, vital.takenAt, value);
  }
  return availableTrends(series);
}
