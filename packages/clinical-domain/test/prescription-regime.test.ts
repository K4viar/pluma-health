import { describe, expect, test } from "bun:test";
import { Schema } from "effect";
import { regimeAssessmentSchema } from "@pluma/contracts/rx/regime";
import {
  assessPrescriptionRegime,
  officialSncrCapability,
  prescriptionDeliveryDecision,
  type RegimeResolvedLine,
} from "../src/prescription-regime";

const at = "2026-12-24T16:00:00.000Z";
const line = (
  ingredientId: string,
  options: Partial<RegimeResolvedLine> = {},
): RegimeResolvedLine => ({
  lineIndex: 0,
  medicationName: ingredientId,
  status: "ingredients",
  ingredients: [{ ingredientId }],
  normalizedRoute: "oral",
  presentation: null,
  ...options,
});

describe("prescription regime derived from resolved medication and not free-text claims", () => {
  test.each([
    ["paracetamol", "ordinary"],
    ["amoxicillin", "RET"],
    ["sertraline", "RCE"],
    ["methylphenidate", "NRA"],
    ["clonazepam", "NRB"],
    ["sibutramine", "NRB2"],
    ["isotretinoin", "NRR"],
    ["thalidomide", "NRT"],
  ] as const)("%s uses %s; only ordinary delivery can proceed", (ingredient, expected) => {
    const assessment = assessPrescriptionRegime([line(ingredient)]);
    expect(assessment.kind).toBe("single");
    expect(assessment.kind === "single" && assessment.regime).toBe(expected);
    expect(Schema.is(regimeAssessmentSchema)(assessment)).toBe(true);
    expect(prescriptionDeliveryDecision(assessment, "internal_record", at).status).toBe("allowed");
    for (const operation of ["paper", "electronic", "external_provider"] as const) {
      expect(prescriptionDeliveryDecision(assessment, operation, at).status).toBe(
        expected === "ordinary" ? "allowed" : "blocked",
      );
    }
    expect(officialSncrCapability.kind).toBe("disabled");
  });

  test("unknown, stale, partial or conflicting presentation never counts as ordinary", () => {
    for (const item of [
      line("invented"),
      line("paracetamol", { status: "partial", reason: "ambiguous" }),
      line("paracetamol", { status: "unknown", reason: "stale_selection" }),
      line("paracetamol", { normalizedRoute: null }),
      line("isotretinoin", { normalizedRoute: "topical" }),
      line("paracetamol", { status: "presentation", presentation: null }),
      line("paracetamol", {
        ingredients: [{ ingredientId: "paracetamol" }, { ingredientId: "clonazepam" }],
      }),
    ]) {
      const assessment = assessPrescriptionRegime([item]);
      expect(assessment.kind).toBe("needs_review");
      expect(prescriptionDeliveryDecision(assessment, "electronic", at)).toMatchObject({
        status: "blocked",
        code: "classification_required",
      });
      expect(prescriptionDeliveryDecision(assessment, "internal_record", at).status).toBe(
        "allowed",
      );
    }
    expect(prescriptionDeliveryDecision(undefined, "paper", at).status).toBe("blocked");
  });
  test("known compatible combination, mixed prescriptions and forged single discriminator", () => {
    const combined = line("amoxicillin", {
      ingredients: [{ ingredientId: "amoxicillin" }, { ingredientId: "clavulanic-acid" }],
      status: "presentation",
      presentation: { presentationId: "curated-combination", catalogVersion: "1" },
    });
    expect(assessPrescriptionRegime([combined])).toMatchObject({ kind: "single", regime: "RET" });
    const mixed = assessPrescriptionRegime([combined, line("paracetamol", { lineIndex: 1 })]);
    expect(mixed.kind).toBe("split_required");
    expect(prescriptionDeliveryDecision(mixed, "paper", at)).toMatchObject({
      status: "blocked",
      code: "split_required",
    });
    expect(
      Schema.is(regimeAssessmentSchema)({ ...mixed, kind: "single", regime: "ordinary" }),
    ).toBe(false);
    const ordinary = assessPrescriptionRegime([line("paracetamol")]);
    expect(
      prescriptionDeliveryDecision({ ...ordinary, policyVersion: "old" }, "electronic", at).status,
    ).toBe("blocked");
    expect(prescriptionDeliveryDecision(ordinary, "paper", "not-a-date").status).toBe("blocked");
  });

  test("transition follows clinic issue day only; neither transition nor time enables SNCR", () => {
    const before = "2027-03-04T02:59:59.999Z";
    const after = "2027-03-04T03:00:00.000Z";
    for (const ingredient of ["amoxicillin", "sertraline"]) {
      const assessment = assessPrescriptionRegime([line(ingredient)]);
      expect(prescriptionDeliveryDecision(assessment, "electronic", before)).toMatchObject({
        status: "blocked",
        code: "sncr_not_supported",
        sncrNumberRequirement: "transition",
      });
      expect(prescriptionDeliveryDecision(assessment, "electronic", after)).toMatchObject({
        status: "blocked",
        code: "sncr_not_supported",
        sncrNumberRequirement: "required",
      });
    }
    const nr = assessPrescriptionRegime([line("clonazepam")]);
    const multipleNr = assessPrescriptionRegime([
      line("clonazepam"),
      line("clonazepam", { lineIndex: 1 }),
    ]);
    expect(multipleNr.kind).toBe("split_required");
    expect(Schema.is(regimeAssessmentSchema)(multipleNr)).toBe(true);
    expect(prescriptionDeliveryDecision(multipleNr, "electronic", after).status).toBe("blocked");
    expect(
      prescriptionDeliveryDecision(assessPrescriptionRegime([line("amoxicillin")]), "paper", after),
    ).toMatchObject({
      status: "blocked",
      code: "paper_model_not_supported",
      sncrNumberRequirement: "not_required",
    });
    expect(prescriptionDeliveryDecision(nr, "electronic", before)).toMatchObject({
      status: "blocked",
      sncrNumberRequirement: "required",
    });
  });
});
