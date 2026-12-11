import { qtcResultSchema } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/schema";
import { renalDrugDosingResultSchema } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/schema";
import { bmiUniversalResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/schema";
import { neonatalBilirubinResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { pediatricFluidsResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/schema";
import { gestCalcResultSchema } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/schema";
import { fetalBiometryResultSchema } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/schema";
import {
  BHUTANI_ZONE_LABELS,
  MEASURE_TYPE_LABELS,
  PROTOCOL_LABELS,
  SUSPENSION_STATUS_LABELS,
} from "../instruments/neonatal-bilirubin";
import {
  formulaLabels as qtcFormulaLabels,
  formulaNames as qtcFormulaNames,
} from "../instruments/qtc";
import { METHOD_LABELS as datingMethodLabels, formatCivilDate } from "../instruments/gest-calc";
import {
  MEASUREMENT_STATUS,
  formatPercentile,
  formatZ,
  formatMeasurementValue,
} from "../instruments/fetal-biometry";
import { formattedMetric, metric, section, validatedPresenter } from "./model";

const measurementLabels = {
  bmi: { label: "IMC", unit: "kg/m²" },
  height: { label: "Estatura", unit: "cm" },
  weight: { label: "Peso", unit: "kg" },
  headCircumference: { label: "Perímetro cefálico", unit: "cm" },
  length: { label: "Comprimento", unit: "cm" },
};

const populationLabels = {
  standard: "População geral",
  "down-syndrome": "Síndrome de Down",
  "turner-syndrome": "Síndrome de Turner",
  achondroplasia: "Acondroplasia",
  preterm: "Prematuridade",
  "williams-beuren": "Síndrome de Williams-Beuren",
};

const bilirubinUrgencyLabels = {
  safe: "Abaixo dos limiares terapêuticos",
  caution: "Atenção",
  phototherapy: "Limiar de fototerapia",
  escalation: "Escalonamento de cuidados",
  exchange: "Limiar de exsanguineotransfusão",
};

const gestationalAge = (weeks: number, days: number) => String(weeks) + "s " + String(days) + "d";

export const presentQtc = validatedPresenter(qtcResultSchema, (result) => ({
  metrics: [
    metric(
      "primary",
      "QTc por " + qtcFormulaLabels[result.primaryFormula],
      result.primaryQtc,
      "ms",
    ),
  ],
  sections: [
    section(
      "formulas",
      "Comparação entre fórmulas",
      qtcFormulaNames.map((name) =>
        metric(name, qtcFormulaLabels[name], result.formulas[name], "ms"),
      ),
    ),
    section("reference", "Referências e ritmo", [
      metric("brazilian", "Limite superior brasileiro", result.brazilianUpperLimitMs, "ms"),
      metric("aha", "Limite superior AHA", result.ahaUpperLimitMs, "ms"),
      metric("heartRate", "Frequência cardíaca", result.heartRate, "bpm"),
      metric("rr", "Intervalo RR", result.rrSeconds, "s"),
    ]),
  ],
}));

export const presentRenal = validatedPresenter(renalDrugDosingResultSchema, (result) => ({
  metrics: [
    metric(
      "actual",
      "Cockcroft–Gault · peso real",
      result.cockcroftGault.actualBodyWeight,
      "mL/min",
    ),
    metric(
      "ideal",
      "Cockcroft–Gault · peso ideal",
      result.cockcroftGault.idealBodyWeight,
      "mL/min",
    ),
    metric(
      "adjusted",
      "Cockcroft–Gault · peso ajustado",
      result.cockcroftGault.adjustedBodyWeight,
      "mL/min",
    ),
  ],
  sections: [
    section("anthropometry", "Antropometria e TFG", [
      metric("idealWeight", "Peso ideal", result.idealBodyWeightKg, "kg"),
      metric("adjustedWeight", "Peso ajustado", result.adjustedBodyWeightKg, "kg"),
      metric("bmi", "IMC", result.bodyMassIndex, "kg/m²"),
      metric("surface", "Superfície corporal", result.bodySurfaceAreaM2, "m²"),
      metric("egfr", "TFG não indexada", result.nonIndexedEgfr, "mL/min"),
    ]),
  ],
}));

export const presentBmi = validatedPresenter(bmiUniversalResultSchema, (result) => {
  const measurement = measurementLabels[result.chartType];
  return {
    metrics: [
      formattedMetric(
        "measurement",
        measurement.label,
        result.measurementValue,
        result.measurementValue?.toFixed(1),
        measurement.unit,
        result.classification?.label,
      ),
    ],
    sections: [
      section(
        "growth",
        "Avaliação de crescimento",
        result.growth
          ? [
              formattedMetric(
                "percentile",
                "Percentil",
                result.growth.percentile,
                result.growth.percentile?.toFixed(0),
              ),
              formattedMetric(
                "zScore",
                "Escore Z",
                result.growth.zScore,
                result.growth.zScore?.toFixed(2),
              ),
            ]
          : [],
        [result.growth?.errorMessage, result.growth?.dataSource],
      ),
      section("context", "Referência utilizada", [
        metric("population", "População", populationLabels[result.population]),
        metric("age", "Idade", result.ageMonths, "meses"),
        ...(result.chartType === "bmi"
          ? []
          : [formattedMetric("bmi", "IMC", result.bmi, result.bmi?.toFixed(1), "kg/m²")]),
      ]),
    ],
  };
});

export const presentBilirubin = validatedPresenter(neonatalBilirubinResultSchema, (result) => ({
  metrics: [
    metric(
      "bilirubin",
      MEASURE_TYPE_LABELS[result.latestMeasurement.type],
      result.latestMeasurement.value,
      result.latestMeasurement.unit,
      PROTOCOL_LABELS[result.protocol],
    ),
  ],
  sections: [
    section(
      "assessment",
      "Avaliação",
      [
        metric(
          "age",
          result.protocol === "bhutani" ? "Idade na primeira BST pré-alta" : "Idade na coleta",
          result.latestMeasurement.ageHours,
          "horas",
        ),
        ...(result.urgency === null
          ? []
          : [metric("urgency", "Faixa terapêutica", bilirubinUrgencyLabels[result.urgency])]),
        ...(result.zone === null
          ? []
          : [metric("zone", "Zona de Bhutani", BHUTANI_ZONE_LABELS[result.zone])]),
        ...(result.requiresSerumConfirmation === undefined
          ? []
          : [
              metric(
                "serum",
                "Confirmação sérica necessária",
                result.requiresSerumConfirmation ? "Sim" : "Não",
              ),
            ]),
        ...(result.primaryDeltaLabel === null
          ? []
          : [
              metric(
                "primaryDelta",
                result.protocol === "bhutani"
                  ? "Posição no nomograma"
                  : "Diferença para fototerapia",
                result.primaryDeltaLabel,
              ),
            ]),
        ...(result.protocol === "bhutani" || result.secondaryDeltaLabel === null
          ? []
          : [
              metric(
                "secondaryDelta",
                "Diferença para exsanguineotransfusão",
                result.secondaryDeltaLabel,
              ),
            ]),
      ],
      [result.riskAdjustmentNote],
    ),
    ...(result.protocol === "bhutani"
      ? [
          section(
            "percentiles",
            "Limiares do nomograma",
            result.bhutaniThresholds
              ? [
                  metric("p40", "Percentil 40", result.bhutaniThresholds.percentile40, "mg/dL"),
                  metric("p75", "Percentil 75", result.bhutaniThresholds.percentile75, "mg/dL"),
                  metric("p95", "Percentil 95", result.bhutaniThresholds.percentile95, "mg/dL"),
                ]
              : [],
          ),
        ]
      : [
          section("thresholds", "Limiares na idade da coleta", [
            metric("photo", "Fototerapia", result.activePhototherapyThreshold, "mg/dL"),
            ...(result.activeEscalationThreshold === null
              ? []
              : [metric("escalation", "Escalonamento", result.activeEscalationThreshold, "mg/dL")]),
            metric("exchange", "Exsanguineotransfusão", result.activeExchangeThreshold, "mg/dL"),
          ]),
          section(
            "suspension",
            "Fototerapia em curso",
            result.suspensionThreshold === null
              ? []
              : [
                  metric(
                    "suspensionThreshold",
                    "Limiar de suspensão",
                    result.suspensionThreshold,
                    "mg/dL",
                  ),
                ],
            [
              result.suspensionStatus === null
                ? null
                : SUSPENSION_STATUS_LABELS[result.suspensionStatus],
            ],
          ),
        ]),
  ],
}));

export const presentPediatricFluids = validatedPresenter(pediatricFluidsResultSchema, (result) => ({
  metrics: [
    metric("hourly", "Manutenção horária", result.hourlyMaintenanceMl, "mL/h"),
    metric("daily", "Manutenção diária", result.dailyMaintenanceMl, "mL/dia"),
  ],
  sections: [
    section("optional", "Volumes complementares", [
      metric("bolus", "Bolus informado", result.bolusMl, "mL"),
      metric("deficit", "Déficit estimado", result.fluidDeficitMl, "mL"),
    ]),
    section("segments", "Composição da manutenção", [], result.maintenanceSegments),
  ],
}));

export const presentGestation = validatedPresenter(gestCalcResultSchema, (result) => ({
  metrics: [
    metric(
      "age",
      "Idade gestacional",
      gestationalAge(result.gestationalAgeWeeks, result.gestationalAgeDays),
      undefined,
      datingMethodLabels[result.selectedMethod] + " · " + result.trimester,
    ),
    metric("edd", "Data provável do parto", formatCivilDate(result.edd)),
  ],
  sections: [
    section(
      "decision",
      "Base de datação",
      [],
      [result.decision.message, result.discrepancy?.message],
    ),
    ...Object.entries(result.candidates).flatMap(([key, candidate]) =>
      candidate
        ? [
            section(
              key,
              datingMethodLabels[candidate.method] +
                (candidate.method === result.selectedMethod
                  ? " · base selecionada"
                  : " · estimativa comparativa"),
              [
                metric(
                  "age",
                  "Idade gestacional",
                  gestationalAge(candidate.gestationalAgeWeeks, candidate.gestationalAgeDays),
                ),
                metric("edd", "Data provável do parto", formatCivilDate(candidate.edd)),
                metric("reference", "Data de referência", formatCivilDate(candidate.referenceDate)),
              ],
            ),
          ]
        : [],
    ),
    ...(result.projection
      ? [
          section(
            "projection",
            "Simulação na data informada",
            result.projection.ok
              ? [
                  metric(
                    "age",
                    "Idade gestacional projetada",
                    gestationalAge(result.projection.weeks, result.projection.days),
                  ),
                ]
              : [],
            result.projection.ok ? [] : [result.projection.reason],
          ),
        ]
      : []),
  ],
}));

export const presentFetalBiometry = validatedPresenter(fetalBiometryResultSchema, (result) => ({
  metrics: [metric("age", "Idade gestacional", gestationalAge(result.gaWeeks, result.gaDays))],
  sections: result.results.map((measurement) =>
    section(
      measurement.id,
      measurement.label,
      [
        formattedMetric(
          "value",
          "Medida",
          measurement.value,
          formatMeasurementValue(measurement.value, measurement.unit),
          measurement.unit,
        ),
        formattedMetric(
          "percentile",
          "Percentil",
          measurement.percentile,
          formatPercentile(measurement.percentile),
        ),
        formattedMetric("zScore", "Escore Z", measurement.zScore, formatZ(measurement.zScore)),
        formattedMetric(
          "mean",
          "Valor previsto para a idade gestacional",
          measurement.mean,
          formatMeasurementValue(measurement.mean, measurement.unit),
          measurement.unit,
        ),
        formattedMetric(
          "sd",
          "Dispersão de referência (1 DP)",
          measurement.sd,
          measurement.sd.toFixed(measurement.sdScale === "natural-log" ? 2 : 1),
          measurement.sdScale === "natural-log" ? "em ln(PFE)" : measurement.unit,
        ),
        metric("status", "Avaliação", MEASUREMENT_STATUS[measurement.assessment.status].label),
      ],
      [
        measurement.isExtrapolated ? "Extrapolado fora da faixa gestacional de referência" : null,
        measurement.isOutOfRange ? "Fora do limite técnico de plausibilidade" : null,
      ],
    ),
  ),
}));
