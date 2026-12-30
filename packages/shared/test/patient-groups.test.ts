import { expect, test } from "bun:test";
import { pagePatientGroups } from "../src/patient-display";

test("directory badges preserve group order, ignore duplicate members, and never index off-page patients", () => {
  const groups = [
    { id: "g1", patientIds: ["outside", "b", "a", "b"] },
    { id: "g2", patientIds: ["a", "a"] },
    { id: "g3", patientIds: ["outside", "other"] },
    { id: "g4", patientIds: ["b"] },
  ];
  const visible = [{ id: "b" }, { id: "none" }, { id: "a" }];
  const badges = pagePatientGroups(visible, groups);
  for (const { id } of visible) {
    expect(badges.get(id)).toEqual(groups.filter((group) => group.patientIds.includes(id)));
  }
  expect([...badges.keys()]).toEqual(visible.map(({ id }) => id));
  expect(pagePatientGroups(undefined, groups).size).toBe(0);
  expect(pagePatientGroups(visible, undefined).size).toBe(0);
  expect(pagePatientGroups([{ id: "outside" }], groups).has("a")).toBe(false);
});
