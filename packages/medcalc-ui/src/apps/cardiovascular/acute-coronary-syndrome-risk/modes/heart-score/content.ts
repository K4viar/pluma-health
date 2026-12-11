import { Schema } from "effect";
import {
  getLeanCalculatorSpec,
  type ClinicalEvaluateOptions,
} from "@pluma/medcalc-core/shared/clinical/index";
import { heartScoreRiskBandSchema } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";
import { SCORE_GROUPS } from "@pluma/medcalc-presentation/instruments/heart-score";
export * from "@pluma/medcalc-presentation/instruments/heart-score";
const propertiesSchema = Schema.Struct({
  properties: Schema.Record(Schema.String, Schema.Unknown),
});
const gradeChoicesSchema = Schema.Struct({
  description: Schema.optional(Schema.String),
  oneOf: Schema.Array(
    Schema.Struct({
      const: Schema.Literals([0, 1, 2]),
      title: Schema.String,
      description: Schema.String,
    }),
  ),
});
const riskBandSchema = Schema.Struct({
  oneOf: Schema.Array(
    Schema.Struct({ const: heartScoreRiskBandSchema, description: Schema.String }),
  ),
});

export async function getHeartPresentation(
  calculatorId: string,
  options?: ClinicalEvaluateOptions,
) {
  const spec = await getLeanCalculatorSpec(calculatorId, options);
  if (!spec) throw new Error("As opções do HEART Score não estão disponíveis no núcleo clínico.");

  const input = Schema.decodeUnknownSync(propertiesSchema)(spec.inputSchema);
  const output = Schema.decodeUnknownSync(propertiesSchema)(spec.resultSchema);
  const descriptions = Schema.decodeUnknownSync(riskBandSchema)(output.properties["riskBand"]);
  const min = spec.scoreBands?.[0]?.min;
  const max = spec.scoreBands?.at(-1)?.max;
  if (!spec.scoreBands || min === undefined || max === undefined) {
    throw new Error("As faixas de risco do HEART Score não estão disponíveis no núcleo clínico.");
  }

  return {
    min,
    max,
    groups: SCORE_GROUPS.map((group) => {
      const choices = Schema.decodeUnknownSync(gradeChoicesSchema)(input.properties[group.key]);
      return {
        ...group,
        helper: choices.description,
        options: choices.oneOf.map(({ const: value, title: label, description: detail }) => ({
          value,
          label,
          detail,
        })),
      };
    }),
    bands: spec.scoreBands.map((band) => {
      const statistic = descriptions.oneOf.find((item) => item.const === band.key);
      if (!statistic) throw new Error("Risco de MACE indisponível para a faixa do HEART Score.");
      return { ...band, maceRisk: statistic.description, range: `${band.min}-${band.max} pontos` };
    }),
  };
}
