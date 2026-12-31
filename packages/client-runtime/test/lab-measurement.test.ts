import { expect, test } from "bun:test";
import { labCollectionDateLabel, labOutsideReferenceRange } from "../src/lab-review";
import {
  labFormChanges,
  manualLabForm,
  readLabForm,
  selectLabDateKind,
} from "../src/lab-measurement";
import {
  parseLabValue,
  formatLabValue,
  numericLabValue,
} from "@pluma/contracts/clinical/lab-measurement";

test("manual lab grammar distinguishes measured points, detection limits and qualitative text", () => {
  for (const [raw, expected] of [
    ["0", 0],
    ["00,050", 0.05],
    ["0.000000007", 7e-9],
  ] as const)
    expect(parseLabValue(raw, "numeric")).toBe(expected);
  for (const raw of [
    "",
    "+1",
    "1.2.3",
    "1e3",
    "NaN",
    "0x10",
    "9007199254740993",
    "0." + "0".repeat(340) + "1",
  ])
    expect(parseLabValue(raw, "numeric")).toBeNull();
  for (const [raw, label] of [
    ["<=1,5", "≤1.5"],
    [">=0", "≥0"],
    ["<5", "<5"],
  ] as const) {
    const result = parseLabValue(raw, "censored");
    expect(result).not.toBeNull();
    if (result === null) throw new Error("missing bound");
    expect(formatLabValue(result)).toBe(label);
    expect(numericLabValue(result)).toBeUndefined();
    expect(parseLabValue(raw, "qualitative")).toBeNull();
  }
  expect(parseLabValue("1+", "qualitative")).toEqual({ kind: "qualitative", text: "1+" });
});

test("manual form preserves existing precision and explicit date and unit choices", () => {
  const source = {
    id: crypto.randomUUID(),
    patientId: crypto.randomUUID(),
    consultationId: null,
    analyte: "custom",
    value: 0,
    unit: null,
    measuredAt: "2025-02-01T01:02:03.123Z",
  };
  const form = manualLabForm(source);
  expect(form.measuredAt).toBe("2025-01-31T22:02");
  expect(labFormChanges({ ...form, value: "4" }, source)).toEqual({ value: 4 });
  expect(labFormChanges({ ...form, ...selectLabDateKind(form, "date") }, source)).toEqual({
    measuredAt: "2025-01-31",
  });
  expect(readLabForm({ ...form, noUnit: false })).toBeNull();
  expect(
    readLabForm({
      ...form,
      analyte: "RNI",
      noUnit: false,
      dateKind: "date",
      measuredAt: "2025-02-28",
    }),
  ).toMatchObject({ analyte: "inr", value: 0, unit: null, measuredAt: "2025-02-28" });
  expect(readLabForm({ ...form, analyte: "Creatinina", value: "1", unit: "µmol/L" })).toMatchObject(
    { analyte: "creatinine", unit: "µmol/L", value: 1 },
  );
  expect(readLabForm({ ...form, analyte: "Creatinina", value: "1", unit: "mmol/L" })).toBeNull();
  expect(readLabForm({ ...form, dateKind: "date", measuredAt: "2025-02-29" })).toBeNull();
  expect(readLabForm({ ...form, dateKind: "datetime", measuredAt: "2018-11-04T00:15" })).toBeNull();
});

test("collection labels preserve calendar dates and convert timestamps to clinic time", () => {
  expect(labCollectionDateLabel("2025-09-02")).toBe("02/09/2025");
  expect(labCollectionDateLabel("2025-09-02T01:00:00.000Z")).toBe("01/09/2025, 22:00");
});

test("compare numeric results only with the complete printed reference and compatible units", () => {
  expect(labOutsideReferenceRange(142, "70 a 99 mg/dL", "mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(85, "70-99", null)).toBe(false);
  expect(labOutsideReferenceRange(99, "70 – 99 mg/dl", "mg/dL")).toBe(false);
  expect(labOutsideReferenceRange(152, "Até 130 mg/dL", "mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(43, "> 40", null)).toBe(false);
  expect(labOutsideReferenceRange(250, "< 200 mg/dL", "mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(30, "> 40", "mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(5.5, "4,0 - 5,6 %", "%")).toBe(false);
  for (const op of ["<", ">", "abaixo de", "acima de"]) {
    expect(labOutsideReferenceRange(5.7, op + " 5,7%", "%")).toBe(true);
  }
  for (const op of ["<=", ">=", "≤", "≥", "até"]) {
    expect(labOutsideReferenceRange(5.7, op + " 5,7%", "%")).toBe(false);
  }
  expect(labOutsideReferenceRange(5.8, "<=5,7%", "%")).toBe(true);
  expect(labOutsideReferenceRange(5.6, ">=5,7%", "%")).toBe(true);
});

test("do not flag ambiguous, censored or incomparable results", () => {
  for (const range of [
    null,
    undefined,
    "",
    "ver laudo",
    "99-70",
    "70–99 (adulto)",
    "70-99 ou 110",
    "< 5,7.3",
    "70 - 99 mmol/L",
    "70 - 99 Mg/dL",
  ]) {
    expect(labOutsideReferenceRange(142, range, "mg/dL")).toBeNull();
  }
  expect(labOutsideReferenceRange(120, "70 - 99 mg/dL", null)).toBeNull();
  expect(labOutsideReferenceRange(7.8, "Inferior a 5,7%", "%")).toBeNull();
  expect(
    labOutsideReferenceRange({ kind: "qualitative", text: "Positivo" }, "70 a 99", null),
  ).toBeNull();
  expect(
    labOutsideReferenceRange({ kind: "censored", operator: "<", threshold: 5 }, "70 - 99", "mg/dL"),
  ).toBeNull();
  expect(labOutsideReferenceRange("positivo", "negativo", null)).toBeNull();
  expect(labOutsideReferenceRange(Number.NaN, "70-99", null)).toBeNull();

  expect(labOutsideReferenceRange(1.5, "1,0\n" + " ".repeat(2000) + "2,0", null)).toBeNull();
  expect(labOutsideReferenceRange(1.5, "0a0!" + "00".repeat(25_000), "mg/dL")).toBeNull();
  expect(labOutsideReferenceRange(1.5, "<0!" + "00".repeat(25_000), "mg/dL")).toBeNull();
});
