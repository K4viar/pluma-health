import { propertyBudget } from "../../../quality/property";
import { CreatePatientInputSchema, isValidCpf, normalizeCpf } from "@pluma/contracts/patient";
import { expect, test } from "bun:test";
import { Arbitrary, Effect, Result, Schema, Struct } from "effect";
import * as fc from "fast-check";
import { normalizeMedicationSafetyText } from "../src/medication-safety";
import { validateCreatePatientInput } from "../src/validation";

const budget = propertyBudget(30);
const demographics = Arbitrary.schema(
  CreatePatientInputSchema.mapFields(Struct.pick(["fullName", "sexGender"])),
);
const patients = fc
  .integer()
  .map((seed) => Effect.runSync(Arbitrary.sampleEffect(demographics, { seed, count: 1 }))[0]!);
const separator = fc.constantFrom(".", "-", "\u200b", "\u202e", "\u00a0", "\u2066");

test("patient inputs keep CPF identity across formatting and enforce calendar birth dates", () => {
  fc.assert(
    fc.property(patients, separator, fc.integer({ min: 1, max: 10 }), (patient, decoration, i) => {
      const canonical = "93541134780";
      const documentId = canonical.slice(0, i) + decoration + canonical.slice(i);
      expect(normalizeCpf(documentId)).toBe(canonical);
      expect(isValidCpf(documentId)).toBe(true);
      const input = { ...patient, documentId, dateOfBirth: "2000-02-29" };
      expect(Effect.runSync(validateCreatePatientInput(input))).toMatchObject(input);
      for (const dateOfBirth of ["1900-02-29", "2025-04-31", "2025-00-01"]) {
        expect(
          Result.isFailure(
            Effect.runSync(Effect.result(validateCreatePatientInput({ ...input, dateOfBirth }))),
          ),
        ).toBe(true);
      }
      expect(
        Result.isFailure(
          Effect.runSync(
            Effect.result(
              validateCreatePatientInput({ ...input, documentId: documentId.slice(0, -1) + "1" }),
            ),
          ),
        ),
      ).toBe(true);
    }),
    budget,
  );
});

test("normalizing medication text is stable across equivalent Unicode spellings and repeated normalization", () => {
  const source = Arbitrary.schema(Schema.String);
  fc.assert(
    fc.property(
      fc.integer(),
      fc.constantFrom("Ácido", "a\u0301cido", "Cálcio", "ç", "\u202e"),
      (seed, prefix) => {
        const generated = Effect.runSync(Arbitrary.sampleEffect(source, { seed, count: 1 }))[0]!;
        const input = prefix + " " + generated;
        const normal = normalizeMedicationSafetyText(input);
        expect(normalizeMedicationSafetyText(input.normalize("NFC"))).toBe(normal);
        expect(normalizeMedicationSafetyText(normal)).toBe(normal);
        expect(normal).toMatch(/^(?:[a-z0-9]+(?: [a-z0-9]+)*)?$/u);
      },
    ),
    budget,
  );
});
