import { expect, test } from "bun:test";
import { keyedJsonItems } from "../src/keyed-json-items";

test("history list keys distinguish equal medication names, doses and repeated identical rows", () => {
  const a = { medicationName: "Sintético", dosage: "5 mg", route: "oral" };
  const b = { ...a, dosage: "10 mg" };
  const c = { ...a, route: "tópica" };
  const d = { ...a, medicationName: "Outro sintético" };
  const before = keyedJsonItems([a, b, c, a, d]);
  const keys = before.map(({ key }) => key);
  expect(new Set(keys).size).toBe(5);

  // Remove the obsolete oral 5 mg lines and reorder the retained history.
  const after = keyedJsonItems([d, c, b]);
  expect(after.map(({ item }) => item)).toEqual([d, c, b]);
  expect(after.map(({ key }) => key)).toEqual([keys[4]!, keys[2]!, keys[1]!]);
  expect(keys.filter((key) => !after.some((row) => row.key === key))).toEqual([keys[0]!, keys[3]!]);
});
