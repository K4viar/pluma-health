import { expect, test } from "bun:test";
import {
  amendmentTargetError,
  requireAmendmentTarget,
} from "../src/features/patient-detail/amendment-target";

test("amendment target must be in the current patient's observed history at the reviewed revision", () => {
  const record = { id: "doc-a", patientId: "patient-a", updatedAt: "rev-a", consultationId: "old" };
  const other = { id: "doc-b", patientId: "patient-b", updatedAt: "rev-b" };
  expect(requireAmendmentTarget([record], "patient-a", record.id, record.updatedAt)).toBe("rev-a");
  expect(amendmentTargetError([record], "patient-a", null, null)).toBeNull();
  expect(() => requireAmendmentTarget([record], "patient-a", other.id, other.updatedAt)).toThrow();
  expect(() => requireAmendmentTarget([other], "patient-a", other.id, other.updatedAt)).toThrow();
  expect(() => requireAmendmentTarget([record], "patient-a", record.id, "older")).toThrow();
  expect(() => requireAmendmentTarget([record], "patient-a", record.id, null)).toThrow();
  expect(() =>
    requireAmendmentTarget(undefined, "patient-a", record.id, record.updatedAt),
  ).toThrow();
});
