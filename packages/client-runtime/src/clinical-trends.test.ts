import { expect, test } from "bun:test";
import type { VitalSigns } from "@pluma/contracts/clinical-summary";
import {
  buildLabChartGroups,
  hasLabTrend,
  hasVitalTrend,
  buildTrendSegments,
  buildTrendSlots,
  buildVitalChartGroups,
  computeTrendComparison,
  isAdultAt,
  parseReferenceRange,
  type TrendLabRecord,
} from "./clinical-trends";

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

const lab = (
  id: string,
  measuredAt: string,
  analyte: string,
  value: number,
  unit: string,
  referenceRange: string | null = null,
  consultationId: string | null = null,
): TrendLabRecord => ({
  id,
  patientId: "synthetic",
  consultationId,
  analyte,
  value,
  unit,
  measuredAt,
  revision: 1,
  ...(referenceRange !== null
    ? {
        ocrSource: {
          extracted: { value, unit, collectionDate: measuredAt.slice(0, 10) },
          proposalId: "00000000-0000-4000-8000-000000000001",
          rawLabel: analyte,
          evidence: {
            sourceKind: "lab_result",
            sourceId: "00000000-0000-4000-8000-000000000002",
            page: 1,
            excerpt: referenceRange,
          },
          collectionEvidence: null,
          referenceRange,
          reviewedRevision: "1",
          reviewedAt: "2026-12-01T12:00:00Z",
        },
      }
    : {}),
});

test("a closed chart offers a disclosure exactly when comparable numeric points span two dates", () => {
  const one = lab("sample", "2025-08-04", "glucose", 90, "mg/dL");
  const labs = [
    one,
    lab("same-day", "2025-08-04T10:00:00", "glucose", 91, "mg/dL"),
    lab("other-unit", "2025-08-03", "glucose", 5, "mmol/L"),
    { ...one, value: { kind: "qualitative" as const, text: "negativo" }, measuredAt: "2025-08-03" },
    { ...one, value: Number.NaN, measuredAt: "2025-08-03" },
    { ...one, measuredAt: "not-a-date" },
    { ...one, measuredAt: "2025-08-03" },
  ];
  for (let n = 0; n <= labs.length; n++) {
    const input = labs.slice(0, n);
    expect(hasLabTrend(input)).toBe(buildLabChartGroups(input).length > 0);
    expect(hasLabTrend(input)).toBe(n === labs.length);
  }
  const vitals = [
    vital("1", "2025-08-04T10:00:00", { bloodPressure: "120/80" }),
    vital("2", "2025-08-04T09:00:00", { bloodPressure: "128/80" }),
    vital("3", "2025-08-03T09:00:00", { heartRateBpm: 75, bloodPressure: "ilegível" }),
    vital("4", "not-a-date", { heartRateBpm: 75 }),
    vital("5", "2025-08-02T09:00:00", { bloodPressure: "120 por 80" }),
  ];
  for (let n = 0; n <= vitals.length; n++) {
    const input = vitals.slice(0, n);
    expect(hasVitalTrend(input)).toBe(buildVitalChartGroups(input).length > 0);
    expect(hasVitalTrend(input)).toBe(n === vitals.length);
  }
});

test("parseReferenceRange parses unambiguous numeric bounds and rejects complex or inverted ranges", () => {
  expect(parseReferenceRange("0,60 a 1,20 mg/dL", "mg/dL")).toMatchObject({ low: 0.6, high: 1.2 });
  expect(parseReferenceRange("0.4 - 4.5", "mUI/L")).toMatchObject({ low: 0.4, high: 4.5 });
  expect(parseReferenceRange("< 100 mg/dL", "mg/dL")).toMatchObject({ low: null, high: 100 });
  expect(parseReferenceRange(">= 40", "mg/dL")).toMatchObject({ low: 40, high: null });
  expect(parseReferenceRange("1,2 a 0,6")).toBeNull();
  expect(parseReferenceRange("Homens: 0,7-1,3; Mulheres: 0,6-1,1")).toBeNull();
  expect(parseReferenceRange("Não reagente")).toBeNull();
});

test("adult vital reference bands are applied only when birthDate confirms age >= 18", () => {
  const ref = new Date(2026, 11, 17);
  expect(isAdultAt("2008-12-17", ref)).toBe(true);
  expect(isAdultAt("2008-12-18", ref)).toBe(false);
  expect(isAdultAt(null, ref)).toBe(false);

  const records = [
    vital("v1", "2026-10-01T10:00:00Z", {
      bloodPressure: "120/80",
      heartRateBpm: 72,
      weightKg: 70,
      bmi: 24.2,
    }),
    vital("v2", "2026-11-01T10:00:00Z", {
      bloodPressure: "134/86",
      heartRateBpm: 78,
      weightKg: 71.5,
      bmi: 24.7,
    }),
  ];
  const adultGroups = buildVitalChartGroups(records, {
    birthDate: "1985-05-10",
    referenceDate: ref,
  });
  expect(adultGroups[0]).toMatchObject({
    id: "PA",
    pairedRange: true,
    unit: "mmHg",
  });
  expect(adultGroups[0]?.series.map((s) => s.id)).toEqual(["PAS", "PAD"]);
  expect(adultGroups[0]?.referenceBand).not.toBeNull();
  expect(adultGroups.find((g) => g.id === "Peso")?.referenceBand).toBeNull();
  expect(adultGroups.find((g) => g.id === "IMC")?.unit).toBe("kg/m²");

  const childGroups = buildVitalChartGroups(records, {
    birthDate: "2016-05-10",
    referenceDate: ref,
  });
  expect(childGroups.every((g) => g.referenceBand === null)).toBe(true);

  const unknownGroups = buildVitalChartGroups(records, { referenceDate: ref });
  expect(unknownGroups.every((g) => g.referenceBand === null)).toBe(true);
});

test("buildLabChartGroups separates incompatible units, groups matching-unit lipids, and keeps reference ranges honest", () => {
  const groups = buildLabChartGroups([
    lab("c1", "2026-09-01", "creatinine", 0.9, "mg/dL", "0,60 a 1,20", "enc-1"),
    lab("c2", "2026-11-01", "creatinine", 1.1, "mg/dL", "0,60 a 1,20", "enc-2"),
    lab("cu1", "2026-09-01", "creatinine", 80, "µmol/L", "53 a 106"),
    lab("cu2", "2026-11-01", "creatinine", 97, "µmol/L", "60 a 115"),
    lab("ldl1", "2026-09-01", "ldl", 140, "mg/dL", "< 100"),
    lab("ldl2", "2026-11-01", "ldl", 110, "mg/dL", "< 100"),
    lab("hdl1", "2026-09-01", "hdl", 45, "mg/dL", ">= 40"),
    lab("hdl2", "2026-11-01", "hdl", 52, "mg/dL", ">= 40"),
    lab("tg1", "2026-09-01", "triglycerides", 1.8, "mmol/L"),
    lab("tg2", "2026-11-01", "triglycerides", 1.5, "mmol/L"),
  ]);
  const mgCreat = groups.find((g) => g.label === "Creatinina sérica" && g.unit === "mg/dL");
  expect(mgCreat?.referenceBand).toMatchObject({ low: 0.6, high: 1.2 });
  expect(mgCreat?.series[0]?.points[0]?.consultationId).toBe("enc-1");

  const umolCreat = groups.find((g) => g.label === "Creatinina sérica" && g.unit === "µmol/L");
  expect(umolCreat?.referenceBand).toBeNull();
  expect(umolCreat?.series[0]?.points[0]?.referenceText).toBe("53 a 106");
  expect(umolCreat?.series[0]?.points[1]?.referenceText).toBe("60 a 115");

  const lipids = groups.find((g) => g.label === "Perfil lipídico");
  expect(lipids?.unit).toBe("mg/dL");
  expect(lipids?.series.map((s) => s.label)).toEqual(["Colesterol LDL", "Colesterol HDL"]);
});

test("buildTrendSegments omits segments across ambiguous same-day observations and preserves ordered timestamps", () => {
  const ambiguous = buildTrendSegments([
    { id: "1", recordId: "1", date: "2026-10-01", day: "2026-10-01", value: 1.0 },
    { id: "2", recordId: "2", date: "2026-10-01", day: "2026-10-01", value: 1.4 },
    { id: "3", recordId: "3", date: "2026-10-10", day: "2026-10-10", value: 1.2 },
  ]);
  expect(ambiguous.map((s) => [s.from.id, s.to.id])).toEqual([["2", "3"]]);

  const ordered = buildTrendSegments([
    { id: "1", recordId: "1", date: "2026-10-01T08:00:00Z", day: "2026-10-01", value: 70 },
    { id: "2", recordId: "2", date: "2026-10-01T14:00:00Z", day: "2026-10-01", value: 76 },
    { id: "3", recordId: "3", date: "2026-10-05T08:00:00Z", day: "2026-10-05", value: 68 },
  ]);
  expect(ordered.map((s) => [s.from.id, s.to.id])).toEqual([
    ["1", "2"],
    ["2", "3"],
  ]);
});

test("computeTrendComparison computes deltas and avoids NaN on zero baseline", () => {
  const [group] = buildLabChartGroups([
    lab("a", "2026-10-01", "tsh", 0, "mUI/L"),
    lab("b", "2026-10-31", "tsh", 2.5, "mUI/L"),
  ]);
  const slots = buildTrendSlots(group!);
  const comparison = computeTrendComparison(group!, slots[0], slots[1]);
  expect(comparison).toMatchObject({ daysApart: 30 });
  expect(comparison?.entries[0]).toMatchObject({ from: 0, to: 2.5, delta: 2.5, percent: null });
});

test("canonical units and unitless INR retain exact zero without turning a lab bound into a trend point", () => {
  const a = lab("zero", "2026-12-01", "RNI", 0, "");
  const b = { ...a, id: "value", analyte: "inr", unit: null, value: 1.5, measuredAt: "2026-12-03" };
  const bounds = [
    {
      ...b,
      id: "bounded",
      value: { kind: "censored", operator: "≤", threshold: 5 } as const,
      measuredAt: "2026-12-02",
    },
    {
      ...b,
      id: "qualitative",
      value: { kind: "qualitative", text: "Não detectado" } as const,
      measuredAt: "2026-12-02",
    },
  ];
  expect(hasLabTrend([a, ...bounds])).toBe(false);
  expect(hasLabTrend([a, ...bounds, b])).toBe(true);
  const groups = buildLabChartGroups([b, ...bounds, a]);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.series[0]?.unit).toBeNull();
  expect(groups[0]?.series[0]?.points.map(({ value }) => value)).toEqual([0, 1.5]);
  const first = lab("first", "2026-12-22", "Glicemia", 75, "mg/dl");
  const second = {
    ...first,
    id: "tied",
    analyte: "glucose",
    unit: "mg/dL",
    measuredAt: "2026-12-23T01:00:00Z",
  };
  const third = { ...second, id: "next", measuredAt: "2026-12-24" };
  expect(hasLabTrend([first, second])).toBe(false);
  const [group] = buildLabChartGroups([first, second, third]);
  expect(group?.series[0]?.points.map((p) => p.day)).toEqual([
    "2026-12-22",
    "2026-12-22",
    "2026-12-24",
  ]);
  const slots = buildTrendSlots(group!);
  expect(computeTrendComparison(group!, slots[0], slots[1])).toBeNull();
});
