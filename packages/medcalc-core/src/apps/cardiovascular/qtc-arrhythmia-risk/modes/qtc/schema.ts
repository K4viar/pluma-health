import { Schema } from "effect";
import { clinicalInterpretationSchema } from "../../../../../shared/clinical/index";

const qtcBaseFields = {
  ageYears: Schema.Finite.check(Schema.isInt())
    .check(Schema.isGreaterThanOrEqualTo(18))
    .check(Schema.isLessThanOrEqualTo(120)),
  qtMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(100)).check(
    Schema.isLessThanOrEqualTo(800),
  ),
  qrsDurationMs: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(40)).check(
    Schema.isLessThanOrEqualTo(300),
  ),
  rhythmContext: Schema.Literals(["regular-unpaced", "irregular-or-ventricular-paced"]),
  sex: Schema.Literals(["male", "female"]),
};

const heartRateSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(20)).check(
  Schema.isLessThanOrEqualTo(250),
);
const rrMsSchema = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(240)).check(
  Schema.isLessThanOrEqualTo(3000),
);

export const qtcHeartRateInputSchema = Schema.Struct({
  ...qtcBaseFields,
  heartRate: heartRateSchema,
  rrMs: Schema.optional(Schema.Never),
});

export const qtcRrInputSchema = Schema.Struct({
  ...qtcBaseFields,
  heartRate: Schema.optional(Schema.Never),
  rrMs: rrMsSchema,
});

export const qtcInputSchema = Schema.Union([qtcHeartRateInputSchema, qtcRrInputSchema]);

export type QtcInput = typeof qtcInputSchema.Type;

export const qtcFormulaResultSchema = Schema.Struct({
  bazett: Schema.Finite,
  fridericia: Schema.Finite,
  framingham: Schema.Finite,
  hodges: Schema.Finite,
});

export const qtcRawResultSchema = Schema.Struct({
  rrSeconds: Schema.Finite,
  heartRate: Schema.Finite,
  formulas: qtcFormulaResultSchema,
  primaryFormula: Schema.Literals(["bazett", "framingham"]),
  correctionStrategy: Schema.Literals([
    "bazett-standard-rate",
    "framingham-linear-outside-standard-rate",
  ]),
  primaryQtc: Schema.Finite,
  primaryQtcBeforeDisplayRounding: Schema.Finite,
  brazilianUpperLimitMs: Schema.Finite,
  ahaUpperLimitMs: Schema.Finite,
  category: Schema.Literals([
    "short",
    "at-or-below-brazilian-upper-limit",
    "above-brazilian-upper-limit",
    "marked-prolongation",
  ]),
});

export type QtcFormulaResult = typeof qtcFormulaResultSchema.Type;
export type QtcRawResult = typeof qtcRawResultSchema.Type;

export const qtcResultSchema = qtcRawResultSchema.pipe(
  Schema.fieldsAssign({
    interpretation: clinicalInterpretationSchema,
  }),
);

export type QtcResult = typeof qtcResultSchema.Type;
