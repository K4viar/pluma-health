import * as React from "react";
import { useMemo } from "react";
import {
  ResponsiveContainer,
  ComposedChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Scatter,
} from "recharts";
import {
  CalculatorChartPanel,
  CalculatorNote,
  useAsyncClinicalEvaluation,
  CalculatorChartSkeleton,
} from "../../../../shared/components/calculator/index";
import type {
  Sex,
  NutritionalStatus,
  Population,
  MeasurementType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/types";
import { growthCurveColors } from "../../curveColors";
import { evaluateBmiGrowthChart } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/calculate";
import { buildGrowthChartModel } from "./growthChartModel";

interface GrowthChartProps {
  sex: Sex;
  ageMonths: number;
  percentile: number | null;
  zScore: number | null;
  nutritionalStatus: NutritionalStatus;
  displayMode: "percentile" | "zscore";
  population: Population;
  measurementType: MeasurementType;
  measurementValue: number;
}

interface TooltipEntry {
  color?: string;
  name?: string;
  value?: number;
}

interface GrowthChartTooltipProps {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: string | number;
}

interface PatientPointShapeProps {
  cx?: number | undefined;
  cy?: number | undefined;
  patientColor: string;
}

function GrowthChartTooltip({ active, payload, label }: GrowthChartTooltipProps) {
  if (!active || !payload) return null;

  return (
    <div className="bg-(--clinical-surface) p-2 rounded-lg shadow-sm border border-(--clinical-border) text-xs">
      <p className="font-bold text-clinical-text mb-1">{label} meses</p>
      {payload.slice(0, 7).map((entry) => (
        <p key={`${entry.name}/${entry.color}`} className="text-[11px] text-clinical-text">
          <span
            aria-hidden="true"
            className="mr-1 inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: entry.color }}
          />
          {entry.name}: {typeof entry.value === "number" ? entry.value.toFixed(1) : entry.value}
        </p>
      ))}
    </div>
  );
}

function PatientPointShape({ cx = 0, cy = 0, patientColor }: PatientPointShapeProps) {
  return (
    <g>
      <circle cx={cx} cy={cy} r={16} fill={patientColor} fillOpacity={0.15} />
      <circle cx={cx} cy={cy} r={12} fill={patientColor} fillOpacity={0.25} />
      <circle
        cx={cx}
        cy={cy}
        r={8}
        fill={patientColor}
        stroke={GROWTH_CHART_COLORS.white}
        strokeWidth={3}
      />
      <circle cx={cx - 2} cy={cy - 2} r={2} fill={GROWTH_CHART_COLORS.white} fillOpacity={0.6} />
    </g>
  );
}

const GROWTH_CHART_COLORS = {
  axis: "rgb(203 213 225)",
  grid: "rgb(226 232 240)",
  label: "var(--clinical-muted)",
  patientDanger: "rgb(220 53 69)",
  patientNormal: "rgb(22 163 74)",
  patientWarning: "rgb(217 119 6)",
  textMuted: "var(--clinical-muted)",
  white: "rgb(255 255 255)",
} as const;

const GrowthChart: React.FC<GrowthChartProps> = ({
  sex,
  ageMonths,
  percentile,
  zScore,
  nutritionalStatus,
  displayMode,
  population,
  measurementType,
  measurementValue,
}) => {
  const input = useMemo(
    () => ({ sex, ageMonths, population, chartType: measurementType, displayMode }),
    [sex, ageMonths, population, measurementType, displayMode],
  );
  const { evaluation } = useAsyncClinicalEvaluation(evaluateBmiGrowthChart, input);
  if (!evaluation?.ok) {
    return (
      <CalculatorChartPanel title="Curvas de Crescimento" tone="info">
        {evaluation ? (
          <CalculatorNote tone="warning" role="alert">
            {evaluation.reason}
          </CalculatorNote>
        ) : (
          <CalculatorChartSkeleton label="Carregando curva de crescimento" />
        )}
      </CalculatorChartPanel>
    );
  }

  const model = buildGrowthChartModel(
    evaluation.value,
    ageMonths,
    measurementType,
    measurementValue,
    nutritionalStatus,
  );
  const patientColor =
    model.patientColorKey === "danger"
      ? GROWTH_CHART_COLORS.patientDanger
      : model.patientColorKey === "warning"
        ? GROWTH_CHART_COLORS.patientWarning
        : GROWTH_CHART_COLORS.patientNormal;

  return (
    <CalculatorChartPanel
      title="Curvas de Crescimento"
      subtitle={`${model.ageRange.label} • ${model.yAxisLabel}`}
      tone="info"
    >
      <div className="mb-2 flex justify-end">
        {measurementValue > 0 && (
          <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-clinical-bg">
            <div className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: patientColor }} />
            <span className="text-[11px] font-medium text-clinical-text">Paciente</span>
          </div>
        )}
      </div>

      <ResponsiveContainer width="100%" height={300}>
        <ComposedChart data={model.chartData} margin={composedChartMargin}>
          <CartesianGrid strokeDasharray="3 3" stroke={GROWTH_CHART_COLORS.grid} />
          <XAxis
            dataKey="age"
            domain={[model.ageRange.min, model.ageRange.max]}
            tick={{ fontSize: 11, fill: GROWTH_CHART_COLORS.textMuted }}
            tickLine={{ stroke: GROWTH_CHART_COLORS.axis }}
            axisLine={{ stroke: GROWTH_CHART_COLORS.axis }}
            type="number"
            scale="linear"
          />
          <YAxis
            domain={model.valueDomain}
            tick={{ fontSize: 11, fill: GROWTH_CHART_COLORS.textMuted }}
            tickLine={{ stroke: GROWTH_CHART_COLORS.axis }}
            axisLine={{ stroke: GROWTH_CHART_COLORS.axis }}
            label={{
              value: model.yAxisLabel,
              angle: -90,
              position: "insideLeft",
              fontSize: 11,
              fill: GROWTH_CHART_COLORS.label,
            }}
          />
          <Tooltip content={<GrowthChartTooltip />} />

          {model.curves.map((curve) => (
            <Line
              key={curve.dataKey}
              type="monotone"
              dataKey={curve.dataKey}
              stroke={growthCurveColors[curve.styleKey]}
              strokeWidth={curve.percentile === 50 ? 2.5 : 1}
              strokeDasharray={curve.percentile === 50 ? "" : "4 4"}
              dot={false}
              name={curve.label}
              isAnimationActive={false}
            />
          ))}

          {measurementValue > 0 && model.patientData.length > 0 && (
            <Scatter
              data={model.patientData}
              dataKey="value"
              fill={patientColor}
              shape={<PatientPointShape patientColor={patientColor} />}
              name="Paciente"
              isAnimationActive={false}
            />
          )}
        </ComposedChart>
      </ResponsiveContainer>

      <div className="flex flex-wrap gap-2 mt-3 justify-center">
        {model.curves.map((curve) => (
          <div key={curve.dataKey} className="flex items-center gap-1">
            <div
              className={`w-4 h-0.5 rounded ${curve.percentile === 50 ? "h-1" : ""}`}
              style={{ backgroundColor: growthCurveColors[curve.styleKey] }}
            />
            <span className="text-[11px] text-clinical-muted font-medium">{curve.label}</span>
          </div>
        ))}
      </div>

      {percentile !== null && zScore !== null && (
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 mt-3 bg-clinical-bg p-3 rounded-xl border border-(--clinical-border)">
          <div className="flex items-center gap-2">
            <div
              className="w-4 h-4 rounded-full shadow-sm"
              style={{ backgroundColor: patientColor }}
            />
            <div className="flex flex-col">
              <span className="text-[11px] text-clinical-muted">Posição do Paciente</span>
              <span className="text-sm font-bold text-clinical-text">
                {displayMode === "percentile"
                  ? `Percentil ${percentile.toFixed(0)}`
                  : `Z-score ${zScore.toFixed(2)}`}
              </span>
            </div>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[11px] text-clinical-muted">Valor</span>
            <span className="text-sm font-bold text-clinical-text">
              {measurementValue.toFixed(1)}
            </span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[11px] text-clinical-muted">Idade</span>
            <span className="text-sm font-bold text-clinical-text">{ageMonths} meses</span>
          </div>
        </div>
      )}
    </CalculatorChartPanel>
  );
};

export default GrowthChart;

const composedChartMargin = { top: 20, right: 30, left: 0, bottom: 10 } as const;
