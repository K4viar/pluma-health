import { expect, test } from "bun:test";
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
