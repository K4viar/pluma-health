import * as React from "react";
import { useMemo } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  ReferenceLine,
} from "recharts";
import type {
  BhutaniPercentilePoint,
  ThresholdMap,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import { bilirubinCurveColors } from "../../curveColors";
import { buildThresholdChartModel } from "../lib/chartModel";
import type { BilirubinMeasurement } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

interface TooltipEntry {
  dataKey: string;
  color: string;
  name: string;
  value?: number;
}

interface TooltipProps {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: number;
  measurements: readonly BilirubinMeasurement[];
}

interface Props {
  chartMode?: "aap" | "bhutani" | "sbp";
  stepThresholds?: boolean;
  phototherapy?: ThresholdMap;
  exchange?: ThresholdMap;
  bhutaniData?: BhutaniPercentilePoint[];
  currentAgeHours?: number;
  measurements?: BilirubinMeasurement[];
}

const COLORS = {
  axis: "var(--clinical-muted)",
  grid: "var(--clinical-border)",
  marker: "var(--clinical-muted)",
  measurementActive: "rgb(79 70 229)",
  tick: "var(--clinical-muted)",
  white: "rgb(255 255 255)",
};

const EMPTY_BHUTANI_DATA: BhutaniPercentilePoint[] = [];
const EMPTY_MEASUREMENTS: BilirubinMeasurement[] = [];

const CustomTooltip = ({ active, payload, label, measurements }: TooltipProps) => {
  if (!active || !payload?.length) return null;
  const samples = measurements.filter((measurement) => measurement.ageHours === Number(label));
  return (
    <div className="max-w-56 bg-(--clinical-surface) px-3 py-2 rounded-xl shadow-sm border border-(--clinical-border)">
      <p className="text-[10px] font-bold text-clinical-muted mb-1">{label}h de vida</p>
      {payload.map((entry) => {
        const isSampleSeries = entry.dataKey === "currentValue" && samples.length > 0;
        const value = isSampleSeries
          ? samples
              .map(
                (sample) =>
                  `${sample.value.toFixed(1)} mg/dL (${sample.type === "bst" ? "Sérica" : "Transcutânea"})`,
              )
              .join(" · ")
          : `${entry.value?.toFixed(1)} mg/dL`;
        return (
          <p key={entry.dataKey} className="text-xs font-semibold text-clinical-text">
            <span
              aria-hidden="true"
              className="mr-1 inline-block h-2 w-2 rounded-full"
              style={{ backgroundColor: entry.color }}
            />
            {entry.name}: <span className="font-black">{value}</span>
          </p>
        );
      })}
    </div>
  );
};

function renderLegendLabel(value: React.ReactNode) {
  return <span className="text-clinical-text">{value}</span>;
}

const ThresholdChart: React.FC<Props> = ({
  chartMode = "aap",
  stepThresholds = false,
  phototherapy,
  exchange,
  bhutaniData = EMPTY_BHUTANI_DATA,
  currentAgeHours = 0,
  measurements = EMPTY_MEASUREMENTS,
}) => {
  const chartModel = useMemo(
    () =>
      buildThresholdChartModel({
        chartMode,
        bhutaniData,
        currentAgeHours,
        measurements,
        ...(phototherapy ? { phototherapy } : {}),
        ...(exchange ? { exchange } : {}),
      }),
    [bhutaniData, chartMode, currentAgeHours, exchange, measurements, phototherapy],
  );

  if (chartModel.data.length === 0) {
    return (
      <div className="flex items-center justify-center h-48 text-sm text-clinical-muted">
        Gráfico indisponível para a IG/Modo selecionado.
      </div>
    );
  }

  return (
    <div className="w-full">
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={chartModel.data} margin={lineChartMargin}>
          <CartesianGrid strokeDasharray="3 3" stroke={COLORS.grid} />
          <XAxis
            dataKey="hour"
            type="number"
            domain={chartModel.xDomain}
            allowDataOverflow={true}
            tick={{ fontSize: 11, fill: COLORS.tick }}
            tickLine={false}
            axisLine={{ stroke: COLORS.axis }}
            label={{
              value: "Idade (horas)",
              position: "insideBottomRight",
              offset: -4,
              fontSize: 11,
              fill: COLORS.tick,
            }}
          />
          <YAxis
            domain={chartModel.yDomain}
            allowDataOverflow={true}
            tick={{ fontSize: 11, fill: COLORS.tick }}
            tickLine={false}
            axisLine={{ stroke: COLORS.axis }}
            label={{
              value: "mg/dL",
              angle: -90,
              position: "insideLeft",
              offset: 16,
              fontSize: 11,
              fill: COLORS.tick,
            }}
          />
          <Tooltip content={<CustomTooltip measurements={measurements} />} />
          <Legend
            verticalAlign="top"
            iconType="line"
            wrapperStyle={legendWrapperStyle}
            formatter={renderLegendLabel}
          />

          {currentAgeHours > 0 && (
            <ReferenceLine
              x={currentAgeHours}
              stroke={COLORS.marker}
              strokeDasharray="4 4"
              strokeWidth={1.5}
              label={{
                value: `${currentAgeHours}h`,
                position: "top",
                fontSize: 11,
                fill: "var(--clinical-text)",
                fontWeight: 700,
              }}
            />
          )}

          {(chartMode === "aap" || chartMode === "sbp") && phototherapy && (
            <Line
              type={stepThresholds ? "stepAfter" : "linear"}
              dataKey="phototherapy"
              name="Fototerapia"
              stroke={bilirubinCurveColors.phototherapy}
              strokeWidth={1.5}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: COLORS.white }}
              connectNulls
              isAnimationActive={false}
            />
          )}

          {(chartMode === "aap" || chartMode === "sbp") && exchange && (
            <Line
              type={stepThresholds ? "stepAfter" : "linear"}
              dataKey="exchange"
              name="Transfusão"
              stroke={bilirubinCurveColors.exchange}
              strokeWidth={1.5}
              dot={false}
              activeDot={{ r: 4, strokeWidth: 2, stroke: COLORS.white }}
              connectNulls
              isAnimationActive={false}
            />
          )}

          {chartMode === "bhutani" && (
            <>
              <Line
                type="linear"
                dataKey="percentile95"
                name="P95 aproximado"
                stroke={bilirubinCurveColors.percentile95}
                strokeWidth={2}
                dot={false}
                connectNulls
                activeDot={lineActiveDot}
                isAnimationActive={false}
                strokeDasharray="4 4"
              />
              <Line
                type="linear"
                dataKey="percentile75"
                name="P75 aproximado"
                stroke={bilirubinCurveColors.percentile75}
                strokeWidth={2}
                dot={false}
                connectNulls
                activeDot={lineActiveDot}
                isAnimationActive={false}
                strokeDasharray="4 4"
              />
              <Line
                type="linear"
                dataKey="percentile40"
                name="P40 aproximado"
                stroke={bilirubinCurveColors.percentile40}
                strokeWidth={2}
                dot={false}
                connectNulls
                activeDot={lineActiveDot}
                isAnimationActive={false}
                strokeDasharray="4 4"
              />
            </>
          )}

          {measurements.length > 0 && (
            <Line
              type="monotone"
              dataKey="currentValue"
              name={measurements.length > 1 ? "Amostras registradas" : "Amostra registrada"}
              stroke={bilirubinCurveColors.currentValue}
              strokeWidth={1.5}
              strokeDasharray="6 3"
              connectNulls
              isAnimationActive={false}
              dot={{
                r: 4,
                fill: bilirubinCurveColors.currentValue,
                stroke: COLORS.white,
                strokeWidth: 2,
              }}
              activeDot={{
                r: 6,
                fill: COLORS.measurementActive,
                stroke: COLORS.white,
                strokeWidth: 2,
              }}
            />
          )}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export default ThresholdChart;

const lineChartMargin = { top: 8, right: 12, left: -8, bottom: 4 } as const;
const legendWrapperStyle = { fontSize: 12, fontWeight: 600 } as const;
const lineActiveDot = { r: 4 } as const;
