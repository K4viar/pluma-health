import { expect, test } from "bun:test";
import { computeYDomain } from "../src/clinical-trends";
import { labCollectionDateLabel, labOutsideReferenceRange } from "../src/lab-review";

test("lab date label has no seconds", () => {
  expect(labCollectionDateLabel("2025-09-02T11:00:00.000Z")).toBe("02/09/2025, 08:00");
  expect(labCollectionDateLabel("2025-09-02")).toBe("02/09/2025");
});

test("outside reference range only with an unambiguous printed range", () => {
  expect(labOutsideReferenceRange(142, "70 a 99 mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(85, "70-99")).toBe(false);
  expect(labOutsideReferenceRange(152, "Até 130 mg/dL")).toBe(true);
  expect(labOutsideReferenceRange(43, "> 40")).toBe(false);
  expect(labOutsideReferenceRange(7.8, "Inferior a 5,7%")).toBeNull();
  expect(labOutsideReferenceRange(142, null)).toBeNull();
  expect(labOutsideReferenceRange(142, undefined)).toBeNull();
  expect(labOutsideReferenceRange({ kind: "qualitative", text: "Positivo" }, "70 a 99")).toBeNull();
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
