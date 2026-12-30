import {
  disputedLabAnalytes,
  normalizeLabAnalyte,
  normalizeLabUnit,
} from "@pluma/contracts/clinical/lab-measurement";
import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import type { VitalSigns, vitalSignsViewSchema } from "@pluma/contracts/clinical-summary";
import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";

type Lab = PatientLongitudinalContext["labs"][number];

const day = (value: string) => (value.length === 10 ? value : localCalendarDay(new Date(value)));

// Date-only observations carry no time of day; retain same-day values when their order is unknown.
export function latestMeasurements(labs: readonly Lab[]): Lab[] {
  type Sample = { lab: Lab; day: string; time: number; index: number };
  type Group = { day: string; latestTime: number; dateOnly: boolean; samples: Sample[] };
  const groups = new Map<string, Group>();
  const disputed = disputedLabAnalytes(labs);
  labs.forEach((lab, index) => {
    if (disputed.has(normalizeLabAnalyte(lab.analyte))) return;
    const key = JSON.stringify([normalizeLabAnalyte(lab.analyte), normalizeLabUnit(lab.unit)]);
    const collectionDay = day(lab.measuredAt);
    let group = groups.get(key);
    if (group && collectionDay < group.day) return;
    const time = Date.parse(lab.measuredAt);
    if (!group || collectionDay > group.day) {
      group = { day: collectionDay, latestTime: time, dateOnly: false, samples: [] };
      groups.set(key, group);
    }
    group.latestTime = Math.max(group.latestTime, time);
    group.dateOnly ||= lab.measuredAt.length === 10;
    group.samples.push({ lab, day: collectionDay, time, index });
  });
  const visible: Sample[] = [];
  for (const group of groups.values()) {
    for (const sample of group.samples) {
      if (group.dateOnly || sample.time === group.latestTime) visible.push(sample);
    }
  }
  return visible
    .toSorted((a, b) => b.day.localeCompare(a.day) || b.time - a.time || a.index - b.index)
    .map(({ lab }) => lab);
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

// Retifications preserve the identity and usually the timestamp. Older hubs may
// omit the revision, so retain the actual values in that case rather than guess.
export function vitalSummarySourceVersion(records: readonly (typeof vitalSignsViewSchema.Type)[]) {
  return records.map((record) => [record.id, record.takenAt, record.revision ?? record]);
}

export { labTrends, vitalTrends } from "@pluma/client-runtime/clinical-trends";
