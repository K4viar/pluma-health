import { Schema } from "effect";
import { NonEmptyString } from "../schema";
import { calendarDateSchema, isoDateTimeSchema } from "../shared";
import { SafetyAlert } from "./proposal";

const catalogKey = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{1,100}$/u));
export const catalogSelectionSchema = Schema.Struct({
  presentationId: catalogKey,
  catalogVersion: NonEmptyString,
});
export type CatalogSelection = typeof catalogSelectionSchema.Type;

export const medicationSourceSchema = Schema.Struct({
  title: NonEmptyString,
  url: Schema.String.check(Schema.isPattern(/^https:\/\//u)),
  section: NonEmptyString,
  verifiedOn: calendarDateSchema,
});
export type MedicationSource = typeof medicationSourceSchema.Type;

export const normalizedMedicationRouteSchema = Schema.Literals([
  "oral",
  "inhalation",
  "topical",
  "ophthalmic",
  "otic",
  "intravenous",
  "intramuscular",
  "subcutaneous",
  "rectal",
  "vaginal",
  "sublingual",
  "nasal",
]);
export type NormalizedMedicationRoute = typeof normalizedMedicationRouteSchema.Type;

const medicationMassSchema = Schema.Struct({
  value: Schema.String.check(Schema.isPattern(/^[0-9]+(?:\.[0-9]+)?$/u)),
  unit: Schema.Literals(["g", "mg", "mcg"]),
});
export const medicationStrengthSchema = Schema.Struct({
  ...medicationMassSchema.fields,
  per: Schema.Literals(["tablet", "mL", "actuation"]),
  basis: Schema.Literals(["salt", "moiety", "label"]),
  equivalentSalt: Schema.optionalKey(medicationMassSchema),
});
export type MedicationStrength = typeof medicationStrengthSchema.Type;

export const medicationIngredientSchema = Schema.Struct({
  ingredientId: catalogKey,
  dcb: NonEmptyString,
  source: medicationSourceSchema,
});
export type MedicationIngredient = typeof medicationIngredientSchema.Type;

export const medicationPresentationSchema = Schema.Struct({
  ...catalogSelectionSchema.fields,
  name: NonEmptyString,
  route: NonEmptyString,
  normalizedRoute: normalizedMedicationRouteSchema,
  form: Schema.Literals(["tablet", "oral_drops", "oral_solution", "inhaler"]),
  aliases: Schema.Array(NonEmptyString),
  ingredients: Schema.NonEmptyArray(
    Schema.Struct({
      ...medicationIngredientSchema.fields,
      strength: medicationStrengthSchema,
    }),
  ),
  source: medicationSourceSchema,
});
export type MedicationPresentation = typeof medicationPresentationSchema.Type;

export const medicationResolvedLineSchema = Schema.Struct({
  lineIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  medicationName: NonEmptyString,
  status: Schema.Literals(["presentation", "ingredients", "partial", "unknown"]),
  ingredients: Schema.Array(medicationIngredientSchema),
  normalizedRoute: Schema.NullOr(normalizedMedicationRouteSchema),
  presentation: Schema.NullOr(medicationPresentationSchema),
  reason: Schema.optionalKey(
    Schema.Literals(["unrecognized", "ambiguous", "stale_selection", "incompatible_selection"]),
  ),
}).check(
  Schema.makeFilter(({ status, ingredients, normalizedRoute, presentation, reason }) => {
    if (status === "presentation")
      return (
        presentation !== null &&
        presentation.normalizedRoute === normalizedRoute &&
        ingredients.length > 0 &&
        reason === undefined
      );
    if (presentation !== null) return false;
    if (status === "ingredients") return ingredients.length > 0 && reason === undefined;
    return (
      reason !== undefined && (status === "partial" ? ingredients.length > 0 : !ingredients.length)
    );
  }),
);
export type MedicationResolvedLine = typeof medicationResolvedLineSchema.Type;

const evidenceStatusSchema = Schema.Literals(["present", "absent", "unknown", "conflicting"]);
const observationSchema = Schema.Struct({
  sourceId: NonEmptyString,
  sourceRevision: Schema.Int.check(Schema.isGreaterThan(0)),
  observedAt: Schema.Union([isoDateTimeSchema, calendarDateSchema]),
});
export const prescriptionClinicalEvidenceSchema = Schema.Struct({
  ageMonths: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  pregnancy: evidenceStatusSchema,
  lactation: evidenceStatusSchema,
  unstableCreatinine: evidenceStatusSchema,
  kidneyReplacementTherapy: evidenceStatusSchema,
  renal: Schema.Struct({
    status: Schema.Literals(["documented", "missing", "inconclusive", "superseded"]),
    value: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
    observation: Schema.NullOr(observationSchema),
    followUp: Schema.Literals(["within_interval", "overdue", "unknown"]),
  }),
  weight: Schema.Struct({
    valueKg: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
    observation: Schema.NullOr(observationSchema),
    status: Schema.Literals(["same_day", "previous_day", "missing", "inconclusive"]),
  }),
});
export type PrescriptionClinicalEvidence = typeof prescriptionClinicalEvidenceSchema.Type;

export const prescriptionSafetyAssessmentSchema = Schema.Struct({
  resolvedLines: Schema.Array(medicationResolvedLineSchema),
  alerts: Schema.Array(SafetyAlert),
  evidenceRevision: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  deliveryEvidenceRevision: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  coverage: Schema.Struct({
    catalogVersion: NonEmptyString,
    ruleVersion: NonEmptyString,
    status: Schema.Literals(["all_presentations", "ingredients_only", "partial", "unknown"]),
    unknownLineIndexes: Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    limitedRuleSet: Schema.Literal(true),
  }),
  clinicalEvidence: prescriptionClinicalEvidenceSchema,
});
export type PrescriptionSafetyAssessment = typeof prescriptionSafetyAssessmentSchema.Type;
