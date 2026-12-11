import { Effect, Schema, Struct } from "effect";
import { calendarDateSchema } from "@pluma/contracts/shared";

import { clinicalInterpretationSchema } from "../../../shared/clinical/index";

export const bmiUniversalSexSchema = Schema.Literals(["M", "F"]);
export const bmiUniversalPopulationSchema = Schema.Literals([
  "standard",
  "down-syndrome",
  "turner-syndrome",
  "achondroplasia",
  "preterm",
  "williams-beuren",
]);
export const bmiUniversalMeasurementTypeSchema = Schema.Literals([
  "bmi",
  "height",
  "weight",
  "headCircumference",
  "length",
]);
export const bmiUniversalNutritionalStatusSchema = Schema.Literals([
  "severe_underweight",
  "underweight",
  "normal",
  "overweight",
  "obese",
  "unknown",
]);

export const bmiUniversalInputSchema = Schema.Struct({
  weightKg: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  heightCm: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  headCircumferenceCm: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  sex: bmiUniversalSexSchema,
  ageMonths: Schema.Finite.check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(0))
    .check(Schema.isLessThanOrEqualTo(1560)),
  population: bmiUniversalPopulationSchema
    .pipe(Schema.withDecodingDefault(Effect.succeed("standard")))
    .pipe(Schema.annotateEncoded({ default: "standard" })),
  chartType: bmiUniversalMeasurementTypeSchema
    .pipe(Schema.withDecodingDefault(Effect.succeed("bmi")))
    .pipe(Schema.annotateEncoded({ default: "bmi" })),
  gestationalAgeWeeks: Schema.optional(
    Schema.Finite.check(Schema.isInt())
      .check(Schema.isGreaterThanOrEqualTo(20))
      .check(Schema.isLessThanOrEqualTo(36)),
  ),
});

export type BmiUniversalInput = typeof bmiUniversalInputSchema.Type;

export const bmiUniversalClassificationSchema = Schema.Struct({
  status: bmiUniversalNutritionalStatusSchema,
  label: Schema.String,
});

export const bmiUniversalGrowthSchema = Schema.Struct({
  value: Schema.Finite,
  zScore: Schema.NullOr(Schema.Finite),
  percentile: Schema.NullOr(Schema.Finite),
  measurementType: bmiUniversalMeasurementTypeSchema,
  population: bmiUniversalPopulationSchema,
  isValid: Schema.Boolean,
  errorMessage: Schema.optional(Schema.String),
  dataSource: Schema.optional(Schema.String),
  ageCorrected: Schema.optional(Schema.Finite),
});

export const bmiUniversalRawResultSchema = Schema.Struct({
  ageMonths: Schema.NullOr(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).check(Schema.isLessThanOrEqualTo(1560)),
  ),
  isPediatric: Schema.Boolean,
  bmi: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  measurementValue: Schema.NullOr(Schema.Finite.check(Schema.isGreaterThan(0))),
  chartType: bmiUniversalMeasurementTypeSchema,
  population: bmiUniversalPopulationSchema,
  growth: Schema.NullOr(bmiUniversalGrowthSchema),
  classification: Schema.NullOr(bmiUniversalClassificationSchema),
});

export type BmiUniversalRawResult = typeof bmiUniversalRawResultSchema.Type;

export const bmiUniversalResultSchema = bmiUniversalRawResultSchema.pipe(
  Schema.fieldsAssign({
    interpretation: clinicalInterpretationSchema,
  }),
);

export type BmiUniversalResult = typeof bmiUniversalResultSchema.Type;

export type BmiEvaluationRequest =
  | BmiUniversalInput
  | {
      operation: "adult" | "olderAdult";
      sex: BmiUniversalInput["sex"];
      weightKg: number;
      heightCm: number;
    }
  | {
      operation: "prepregnancy";
      sex: BmiUniversalInput["sex"];
      weightKg?: never;
      prepregnancyWeightKg: number;
      heightCm: number;
    };

export type BmiApplicabilityInput = Pick<BmiUniversalInput, "population"> &
  ({ ageMonths: number } | { birthDate: string; referenceDate: string });

export const bmiApplicabilitySchema = Schema.Struct({
  ageMonths: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  isPediatric: Schema.Boolean,
  headCircumferenceAvailable: Schema.Boolean,
});

export type BmiApplicability = typeof bmiApplicabilitySchema.Type;

export type BmiGrowthChartInput = Pick<
  BmiUniversalInput,
  "sex" | "ageMonths" | "population" | "chartType"
> & {
  displayMode: "percentile" | "zscore";
};

export const bmiGrowthChartSchema = Schema.Struct({
  ageRange: Schema.Struct({
    min: Schema.Finite,
    max: Schema.Finite,
    label: Schema.String,
    corrected: Schema.Boolean,
  }),
  curves: Schema.Array(
    Schema.Struct({
      dataKey: Schema.String,
      percentile: Schema.Finite,
      label: Schema.String,
      styleKey: Schema.Union([
        Schema.Literal(-3),
        Schema.Literal(-2),
        Schema.Literal(-1),
        Schema.Literal(0),
        Schema.Literal(1),
        Schema.Literal(2),
        Schema.Literal(3),
      ]),
    }),
  ),
  chartData: Schema.Array(
    Schema.StructWithRest(Schema.Struct({ age: Schema.Finite }), [
      Schema.Record(Schema.String, Schema.Finite),
    ]),
  ),
});

export type BmiGrowthChart = typeof bmiGrowthChartSchema.Type;

const growthFields = bmiUniversalInputSchema.fields;
const growthSize = {
  sex: growthFields.sex,
  heightCm: Schema.required(growthFields.heightCm),
  ageMonths: Schema.optional(Schema.Never),
};
const chartFields = bmiUniversalInputSchema.mapFields(
  Struct.pick(["sex", "ageMonths", "population", "chartType"]),
);

export const bmiUniversalRequestSchema = Schema.Union([
  bmiUniversalInputSchema.pipe(Schema.fieldsAssign({ operation: Schema.optional(Schema.Never) })),
  Schema.Struct({
    ...growthSize,
    operation: Schema.Literals(["adult", "olderAdult"]),
    weightKg: Schema.required(growthFields.weightKg),
  }),
  Schema.Struct({
    ...growthSize,
    operation: Schema.Literal("prepregnancy"),
    prepregnancyWeightKg: Schema.required(growthFields.weightKg),
  }),
  chartFields.pipe(
    Schema.fieldsAssign({
      operation: Schema.Literal("chart"),
      displayMode: Schema.Literals(["percentile", "zscore"]),
    }),
  ),
  Schema.Struct({
    operation: Schema.Literal("applicability"),
    population: bmiUniversalPopulationSchema,
    ageMonths: Schema.Finite.check(Schema.isInt()).check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    operation: Schema.Literal("applicability"),
    population: bmiUniversalPopulationSchema,
    birthDate: calendarDateSchema,
    referenceDate: calendarDateSchema,
  }),
]);
