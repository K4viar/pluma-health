import { Option, Schema } from "effect";
import type { FetalMeasurementAssessment } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";

export const CATEGORY_ORDER = ["cabeca", "abdomen", "extremidades", "doppler"] as const;
export const CATEGORY_NAMES = {
  cabeca: "Cabeça",
  abdomen: "Abdômen",
  extremidades: "Extremidades",
  doppler: "Peso fetal",
};

const measurementSchema = Schema.Struct({
  title: Schema.String,
  "x-medcalc-display": Schema.Struct({
    category: Schema.Literals(CATEGORY_ORDER),
    name: Schema.String,
    unit: Schema.Literals(["mm", "g"]),
    minGa: Schema.Finite.check(Schema.isInt()),
    maxGa: Schema.Finite.check(Schema.isInt()),
  }),
});
const catalogSchema = Schema.Struct({
  properties: Schema.Struct({
    measurements: Schema.Struct({ properties: Schema.Record(Schema.String, measurementSchema) }),
  }),
});
export type MeasurementDisplay = (typeof measurementSchema.Type)["x-medcalc-display"] & {
  id: string;
  namePt: string;
};

export function fetalMeasurementDisplays(schema: unknown): MeasurementDisplay[] | null {
  const parsed = Schema.decodeUnknownOption(catalogSchema)(schema);
  return Option.isSome(parsed)
    ? Object.entries(parsed.value.properties.measurements.properties).map(([id, field]) => {
        const { category, name, unit, minGa, maxGa } = field["x-medcalc-display"];
        return { id, namePt: field.title, category, name, unit, minGa, maxGa };
      })
    : null;
}

export const FETAL_PFE_COPY_LIMITATION =
  "A tabela impressa e o modelo logarítmico publicados em 1991 não produzem os mesmos percentis próximos aos pontos de corte. Este módulo implementa a equação em log natural com DP 0,12, conforme o modelo descrito no artigo e a reanálise de Roberts et al. (2025). Confirme qual curva o serviço e o laudo utilizam, sobretudo perto de P10 e P90.";

export const MEASUREMENT_STATUS: Record<
  FetalMeasurementAssessment["status"],
  { tone: "danger" | "warning" | "success"; label: string }
> = {
  "out-of-range": { tone: "danger", label: "Fora do intervalo" },
  "extreme-z": { tone: "danger", label: "Z extremo" },
  "abnormal-z": { tone: "warning", label: "Z fora de ±2" },
  "small-growth": { tone: "warning", label: "Abaixo de P10" },
  "large-growth": { tone: "warning", label: "Acima de P90" },
  extrapolated: { tone: "warning", label: "Extrapolado" },
  within: { tone: "success", label: "Dentro da curva" },
};

export function formatPercentile(percentile: number): string {
  if (percentile < 1) return "<1";
  if (percentile > 99) return ">99";
  return Number(percentile.toFixed(1)).toLocaleString("pt-BR");
}

export function formatZ(zScore: number): string {
  if (zScore > 4) return ">4";
  if (zScore < -4) return "<-4";
  return zScore.toFixed(2);
}

export function formatMeasurementValue(value: number, unit: "mm" | "g"): string {
  return value.toFixed(unit === "mm" ? 1 : 0);
}
