import { expect, test } from "bun:test";
import { computeYDomain } from "../src/clinical-trends";
import { labCollectionDateLabel, labOutsideReferenceRange } from "../src/lab-review";

test("lab date label has no seconds", () => {
  expect(labCollectionDateLabel("2025-09-02T11:00:00.000Z")).toBe("02/09/2025, 08:00");
  expect(labCollectionDateLabel("2025-09-02")).toBe("02/09/2025");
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

  const started = performance.now();
  expect(labOutsideReferenceRange(1.5, "1,0\n" + " ".repeat(2000) + "2,0", null)).toBeNull();
  expect(labOutsideReferenceRange(1.5, "0a0!" + "00".repeat(25_000), "mg/dL")).toBeNull();
  expect(labOutsideReferenceRange(1.5, "<0!" + "00".repeat(25_000), "mg/dL")).toBeNull();
  expect(performance.now() - started).toBeLessThan(100);
});

test("chart y domain snaps to round ticks", () => {
  const domain = computeYDomain(
    [
      {
        id: "PAS",
        label: "PAS",
        unit: "mmHg",
        tone: "primary",
        points: [
          { id: "a", recordId: "a", day: "2026-01-01", date: "2026-01-01T08:00:00Z", value: 126 },
          { id: "b", recordId: "b", day: "2026-02-01", date: "2026-02-01T08:00:00Z", value: 142 },
        ],
      },
    ],
    new Set(["PAS"]),
    [{ low: 90, high: 129, label: "PAS 90–129 mmHg", note: "" }],
  );
  for (const tick of domain.ticks) expect(Number.isInteger(tick)).toBe(true);
  expect(domain.low).toBeLessThanOrEqual(90);
  expect(domain.high).toBeGreaterThanOrEqual(142);
});
