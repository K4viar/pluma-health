import { Schema } from "effect";
import {
  hasVitalRevision,
  vitalSignsListOutputSchema,
  vitalSignsOutputSchema,
  correctedVitalSignsOutputSchema,
} from "@pluma/contracts/clinical-summary";
import { test, expect } from "bun:test";
import {
  selectVitalField,
  startVitalCorrection,
  vitalCorrectionCommand,
} from "../src/vital-correction";
import {
  buildTrendSlots,
  buildVitalChartGroups,
  formatSlotValueSummary,
} from "../src/clinical-trends";
const id = "45d057ee-37d5-4171-849c-a99aadab156d";
const vital = {
  id,
  patientId: id,
  consultationId: null,
  takenAt: "2021-05-01T12:00:00Z",
  createdAt: "2021-05-01T12:30:00Z",
  bloodPressure: "",
  heartRateBpm: null,
  respiratoryRateBpm: null,
  temperatureC: null,
  oxygenSaturationPercent: null,
  weightKg: 45,
  heightCm: 150,
  bmi: 20,
  notes: "",
  revision: 2,
};
test("older hubs remain readable; corrections never synthesize a version", () => {
  const { revision: _version, ...old } = vital;
  const single = Schema.decodeUnknownSync(vitalSignsOutputSchema)({ vitalSigns: old }).vitalSigns;
  expect(hasVitalRevision(single)).toBe(false);
  expect(
    Schema.decodeUnknownSync(vitalSignsListOutputSchema)({ vitalSigns: [old] }).vitalSigns[0],
  ).toEqual(single);
  expect(() =>
    Schema.decodeUnknownSync(correctedVitalSignsOutputSchema)({ vitalSigns: old }),
  ).toThrow();
});
test("same-day corrections with explicit offsets sort by instant, not by clock label", () => {
  const rows = [
    { ...vital, id: "older", takenAt: "2021-05-01T11:00:00Z" },
    { ...vital, id: "later", takenAt: "2021-05-01T09:00:00-03:00" },
    { ...vital, id: "other-day", takenAt: "2021-05-02T11:00:00Z" },
  ];
  const group = buildVitalChartGroups(rows).find((item) => item.id === "Peso")!;
  expect(buildTrendSlots(group).map((slot) => slot.recordId)).toEqual([
    "older",
    "later",
    "other-day",
  ]);
});
test("mobile and web correction draft pins version and retries same intent; corrected trend is labeled once", () => {
  const draft = {
    ...startVitalCorrection(vital, id),
    reason: "  Motivo sintético  ",
    text: "46,5",
  };
  expect(vitalCorrectionCommand(draft)).toEqual({
    requestId: id,
    expectedRevision: 2,
    weightKg: 46.5,
    reason: "Motivo sintético",
  });
  expect(vitalCorrectionCommand(draft)).toEqual(vitalCorrectionCommand(draft));
  expect(() => vitalCorrectionCommand({ ...draft, text: "1,2,3" })).toThrow();
  expect(() => vitalCorrectionCommand({ ...draft, text: "45" })).toThrow();
  expect(
    vitalCorrectionCommand({ ...selectVitalField(draft, "heightCm"), text: "" }),
  ).toMatchObject({ heightCm: null });
  const group = buildVitalChartGroups([
    { ...vital, id: crypto.randomUUID(), takenAt: "2021-04-01T12:00:00Z", revision: 1 },
    vital,
  ]).find((item) => item.id === "Peso")!;
  const slots = buildTrendSlots(group);
  expect(slots).toHaveLength(2);
  expect(formatSlotValueSummary(group, slots[1]!)).toContain("retificado (v2)");
  expect(formatSlotValueSummary(group, slots[0]!)).not.toContain("retificado");
});
