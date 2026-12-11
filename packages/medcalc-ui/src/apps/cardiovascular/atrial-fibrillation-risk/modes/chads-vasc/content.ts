import { Schema } from "effect";
import {
  getLeanCalculatorSpec,
  type ClinicalEvaluateOptions,
} from "@pluma/medcalc-core/shared/clinical/index";
export * from "@pluma/medcalc-presentation/instruments/chads-vasc";
const choices = Schema.Struct({
  oneOf: Schema.Array(
    Schema.Struct({
      const: Schema.String,
      "x-medcalc-display": Schema.Struct({ badge: Schema.String }),
    }),
  ),
});
const inputDisplaySchema = Schema.Struct({
  properties: Schema.Struct({ ageGroup: choices, sex: choices }),
});
const resultDisplaySchema = Schema.Struct({
  properties: Schema.Struct({
    treatmentThreshold: Schema.Struct({
      oneOf: Schema.Array(
        Schema.Struct({
          const: Schema.String,
          description: Schema.String,
          "x-medcalc-display": Schema.Struct({ range: Schema.String }),
        }),
      ),
    }),
  }),
});

export async function getChadsDisplay(calculatorId: string, options?: ClinicalEvaluateOptions) {
  const spec = await getLeanCalculatorSpec(calculatorId, options);
  const bands = spec?.scoreBands;
  const first = bands?.[0];
  const last = bands?.at(-1);
  if (!bands || !first || !last)
    throw new Error("Faixas do CHA₂DS₂-VA indisponíveis no núcleo clínico.");

  const input = Schema.decodeUnknownSync(inputDisplaySchema)(spec?.inputSchema);
  const output = Schema.decodeUnknownSync(resultDisplaySchema)(spec?.resultSchema);
  return {
    ageBadges: Object.fromEntries(
      input.properties.ageGroup.oneOf.map((item) => [item.const, item["x-medcalc-display"].badge]),
    ),
    sexBadges: Object.fromEntries(
      input.properties.sex.oneOf.map((item) => [item.const, item["x-medcalc-display"].badge]),
    ),
    min: first.min,
    max: last.max,
    bands: bands.map((band) => (band === last ? { ...band, max: null } : band)),
    guide: output.properties.treatmentThreshold.oneOf.map((item) => ({
      key: item.const,
      range: item["x-medcalc-display"].range,
      advice: item.description,
    })),
  };
}
