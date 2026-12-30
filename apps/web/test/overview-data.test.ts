import { expect, test } from "bun:test";
import type { VitalSigns } from "@pluma/contracts/clinical-summary";
import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import {
  latestMeasurements,
  labTrends,
  vitalTrends,
  latestVitalValues,
  vitalSummarySourceVersion,
} from "../src/features/patient-detail/overview-data";

const vital = (id: string, takenAt: string, values: Partial<VitalSigns>): VitalSigns => ({
  id,
  patientId: "synthetic",
  consultationId: null,
  takenAt,
  createdAt: takenAt,
  bloodPressure: "",
  heartRateBpm: null,
  respiratoryRateBpm: null,
  weightKg: null,
  heightCm: null,
  bmi: null,
  temperatureC: null,
  oxygenSaturationPercent: null,
  notes: "",
  ...values,
});
test("the overview keeps older non-missing vital measurements, their times, and same-time disagreements", () => {
  const older = "2026-11-01T12:00:00Z";
  const newer = "2026-12-01T12:00:00Z";
  expect(
    latestVitalValues([
      vital("a", older, { weightKg: 70, bloodPressure: "120/80", heartRateBpm: 70 }),
      vital("b", newer, { heartRateBpm: 80 }),
      vital("c", newer, { heartRateBpm: 84 }),
    ]),
  ).toEqual([
    { label: "PA", values: ["120/80 mmHg"], takenAt: older },
    { label: "FC", values: ["80 bpm", "84 bpm"], takenAt: newer },
    { label: "Peso", values: ["70 kg"], takenAt: older },
  ]);
  expect(latestVitalValues([])).toEqual([]);
});

type Lab = PatientLongitudinalContext["labs"][number];
const lab = (id: string, measuredAt: string, unit: string | null, analyte = "creatinine"): Lab => ({
  id,
  patientId: "synthetic",
  consultationId: null,
  analyte,
  value: 1,
  unit,
  measuredAt,
  revision: 1,
});

test("latest laboratory values preserve distinct units, distinct analytes, and date-only ambiguity", () => {
  const labs = [
    lab("old", "2026-11-01", "mg/dL"),
    lab("date-only", "2026-12-01", "mg/dL"),
    lab("same-day", "2026-12-01T12:00:00", "mg/dL"),
    lab("different-unit", "2026-11-01", "µmol/L"),
    lab("older-other-analyte", "2026-11-01", "mg/dL", "glucose"),
    lab("known-old-time", "2026-12-01T10:00:00", "mmol/L"),
    lab("known-latest-time", "2026-12-01T11:00:00", "mmol/L"),
  ];
  expect(
    latestMeasurements(labs)
      .map(({ id }) => id)
      .toSorted(),
  ).toEqual([
    "date-only",
    "different-unit",
    "known-latest-time",
    "older-other-analyte",
    "same-day",
  ]);
});

test("latest results keep input order across tied series after replacing older candidate days", () => {
  const first = lab("first", "2026-01-12T11:00:00", "mg/dL");
  const sameTime = lab("second", first.measuredAt, null, "glucose");
  const earlier = lab("third", "2026-01-12T08:00:00", "mg/dL");
  const sameTimeAgain = lab("fourth", first.measuredAt, "mg/dL");
  const dateOnly = lab("fifth", "2026-01-12", "mg/dL");
  const input = [
    lab("old", "2025-12-30", null, "glucose"),
    first,
    sameTime,
    earlier,
    sameTimeAgain,
    lab("older", "2026-01-11", "mg/dL"),
    dateOnly,
    lab("oldest", "2024-11-10", "mg/dL"),
  ];
  const winners = [first, sameTime, earlier, sameTimeAgain, dateOnly].toSorted(
    (a, b) => Date.parse(b.measuredAt) - Date.parse(a.measuredAt),
  );
  expect(latestMeasurements(input)).toEqual(winners);
  expect(latestMeasurements(input.filter((entry) => entry !== dateOnly))).toEqual([
    first,
    sameTime,
    sameTimeAgain,
  ]);
});

test("large trends retain original values and separate units and calendar dates", () => {
  const labs = Array.from({ length: 500 }, (_, index) => ({
    ...lab(
      String(index),
      new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10),
      "mg/dL",
    ),
    value: 1 + index / 1000,
  }));
  const series = labTrends([
    ...labs,
    lab("other", "2024-01-01", "µmol/L"),
    lab("unknown", "2024-01-01", null),
  ]);
  expect(series).toHaveLength(1);
  expect(series[0]?.points).toHaveLength(500);
  expect(series[0]?.points.at(-1)?.value).toBe(labs.at(-1)?.value);
  const readings = vitalTrends([
    vital("one", "2026-11-01T12:00:00Z", { bloodPressure: "120/80", weightKg: 70 }),
    vital("two", "2026-12-01T12:00:00Z", { bloodPressure: "130/85", weightKg: 71 }),
  ]);
  expect(readings.map(({ label, points }) => [label, points.map(({ value }) => value)])).toEqual([
    ["PAS", [120, 130]],
    ["PAD", [80, 85]],
    ["Peso", [70, 71]],
  ]);
});

test("summary freshness follows vital corrections, including a hub without exposed revisions", () => {
  const original = vital("same", "2026-12-01T12:00:00Z", { bloodPressure: "180/110" });
  const corrected = { ...original, bloodPressure: "120/80" };
  expect(vitalSummarySourceVersion([{ ...corrected, revision: 2 }])).not.toEqual(
    vitalSummarySourceVersion([{ ...original, revision: 1 }]),
  );
  expect(vitalSummarySourceVersion([corrected])).not.toEqual(vitalSummarySourceVersion([original]));
  expect(vitalSummarySourceVersion([{ ...corrected }])).toEqual(
    vitalSummarySourceVersion([corrected]),
  );
});
