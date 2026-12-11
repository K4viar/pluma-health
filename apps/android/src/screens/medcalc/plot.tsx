import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ChartPoint, InstrumentChartModel } from "@pluma/medcalc-presentation/resultCharts";
import { Action, ActionRow, FilterChip, Message, Section, SelectField } from "../../ui";
import { useTheme } from "../../theme";
import { Row } from "../controls";

const lightColors = ["#147a72", "#a53f57", "#6061b6", "#9a6100", "#2184a6", "#5b7022", "#a24c24"];
const darkColors = ["#66d0c4", "#ff91a6", "#b6afff", "#ffd17b", "#7ecff0", "#badb8c", "#f8ad7b"];
const chartHeight = 230;
const steps = [0, 0.25, 0.5, 0.75, 1];
const displayTick = (value: number) => Number(value.toFixed(2)).toLocaleString("pt-BR");

function nearestPoint(points: readonly ChartPoint[], target: number) {
  return points.reduce<ChartPoint | undefined>(
    (nearest, point) =>
      !nearest || Math.abs(point.x - target) < Math.abs(nearest.x - target) ? point : nearest,
    undefined,
  );
}

export function Plot({ chart }: { chart: InstrumentChartModel }) {
  const { colors: palette, dark } = useTheme();
  const colors = dark ? darkColors : lightColors;
  const [width, setWidth] = useState(0);
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const [selection, setSelection] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const points = [...chart.series.flatMap((line) => line.points), ...chart.observed];
  if (!points.length) return <Message error>O motor não retornou pontos para esta curva.</Message>;
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  const x = (value: number) => ((value - minX) / (maxX - minX || 1)) * width;
  const y = (value: number) => chartHeight - ((value - minY) / (maxY - minY || 1)) * chartHeight;
  const selectedX = selection ?? chart.observed.at(-1)?.x ?? minX;
  return (
    <View style={styles.stack}>
      <Text accessibilityRole="header" style={[styles.heading, { color: palette.text }]}>
        {chart.title}
      </Text>
      <Message>{chart.yLabel}</Message>
      <View style={styles.row}>
        <View style={styles.yTicks}>
          {steps.toReversed().map((part) => (
            <Text key={part} style={{ color: palette.muted }}>
              {displayTick(minY + part * (maxY - minY))}
            </Text>
          ))}
        </View>
        <Pressable
          style={[styles.plot, { borderColor: palette.border }]}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          accessibilityRole="button"
          accessibilityLabel={`${chart.title}. Toque para inspecionar pontos. Eixo horizontal: ${chart.xLabel}. Eixo vertical: ${chart.yLabel}. Os mesmos dados estão disponíveis em tabela.`}
          onPress={(event) => {
            if (width > 0) {
              const target = minX + (event.nativeEvent.locationX / width) * (maxX - minX);
              const point = nearestPoint(points, target);
              if (point) setSelection(point.x);
            }
          }}
        >
          {steps.map((part) => (
            <View
              key={part}
              pointerEvents="none"
              style={[styles.gridLine, { top: part * chartHeight, borderColor: palette.border }]}
            />
          ))}
          {width > 0 &&
            chart.series.map(
              (line, index) =>
                !hidden.includes(line.id) &&
                line.points.slice(1).map((point, i) => {
                  const previous = line.points[i];
                  if (!previous) return null;
                  const left = x(previous.x),
                    top = y(previous.y),
                    right = x(point.x),
                    bottom = y(point.y);
                  const length = Math.hypot(right - left, bottom - top);
                  const angle = Math.atan2(bottom - top, right - left);
                  return (
                    <View
                      key={`${line.id}/${previous.x}/${point.x}`}
                      pointerEvents="none"
                      style={[
                        styles.segment,
                        {
                          backgroundColor: colors[index % colors.length],
                          width: length + 1,
                          left: (left + right - length) / 2,
                          top: (top + bottom) / 2,
                          transform: [{ rotate: `${angle}rad` }],
                        },
                      ]}
                    />
                  );
                }),
            )}
          {width > 0 &&
            chart.observed.map((point) => (
              <View
                key={point.id}
                pointerEvents="none"
                style={[
                  styles.marker,
                  {
                    left: x(point.x) - 5,
                    top: y(point.y) - 5,
                    backgroundColor: palette.text,
                    borderColor: palette.surface,
                  },
                ]}
              />
            ))}
          {width > 0 && (
            <View
              pointerEvents="none"
              style={[styles.cursor, { left: x(selectedX), borderColor: palette.muted }]}
            />
          )}
        </Pressable>
      </View>
      <View style={[styles.row, styles.xTicks]}>
        {steps.map((part) => (
          <Text key={part} style={{ color: palette.muted }}>
            {displayTick(minX + part * (maxX - minX))}
          </Text>
        ))}
      </View>
      <Message>{chart.xLabel}</Message>
      <View style={styles.legend}>
        {chart.series.map((line, index) => (
          <View key={line.id} style={styles.legendItem}>
            <View style={[styles.swatch, { backgroundColor: colors[index % colors.length] }]} />
            <FilterChip
              label={line.label}
              active={!hidden.includes(line.id)}
              onPress={() =>
                setHidden((current) =>
                  current.includes(line.id)
                    ? current.filter((id) => id !== line.id)
                    : [...current, line.id],
                )
              }
            />
          </View>
        ))}
      </View>
      <Section title="Pontos de referência" subtle>
        <Message>
          Toque na curva para consultar os pontos fornecidos pelo motor. A idade de cada ponto
          aparece junto do valor.
        </Message>
        {chart.series
          .filter((line) => !hidden.includes(line.id))
          .map((line) => {
            const point = nearestPoint(line.points, selectedX);
            return point ? (
              <Row
                key={line.id}
                title={line.label}
                detail={`${chart.xLabel}: ${displayTick(point.x)} · ${chart.yLabel}: ${displayTick(point.y)}`}
              />
            ) : null;
          })}
      </Section>
      {chart.observed.length > 0 && (
        <Section title="Medições registradas" subtle>
          {chart.observed.map((point) => (
            <Row
              key={point.id}
              title={point.label}
              detail={`${chart.xLabel}: ${displayTick(point.x)} · ${chart.yLabel}: ${displayTick(point.y)}`}
            />
          ))}
        </Section>
      )}
      {chart.notes.map((note) => (
        <Message key={note}>{note}</Message>
      ))}
      <Action
        secondary
        label={table ? "Fechar tabela da curva" : "Ver pontos em tabela"}
        onPress={() => setTable(!table)}
      />
      {table && <ChartTable chart={chart} />}
    </View>
  );
}

function ChartTable({ chart }: { chart: InstrumentChartModel }) {
  const [selected, setSelected] = useState(chart.series[0]?.id ?? "");
  const [page, setPage] = useState(0);
  const series = chart.series.find((line) => line.id === selected) ?? chart.series[0];
  if (!series) return null;
  const start = page * 12;
  return (
    <Section title="Valores da curva" subtle>
      <SelectField
        label="Curva"
        value={series.id}
        options={chart.series.map((line) => [line.id, line.label])}
        onChange={(id) => {
          setSelected(id);
          setPage(0);
        }}
      />
      {series.points.slice(start, start + 12).map((point) => (
        <Row
          key={point.x}
          title={`${chart.xLabel}: ${displayTick(point.x)}`}
          detail={`${chart.yLabel}: ${displayTick(point.y)}`}
        />
      ))}
      <Message>
        {start + 1}–{Math.min(start + 12, series.points.length)} de {series.points.length} pontos
      </Message>
      <ActionRow>
        <Action
          secondary
          label="Pontos anteriores"
          disabled={page === 0}
          onPress={() => setPage(page - 1)}
        />
        <Action
          secondary
          label="Próximos pontos"
          disabled={start + 12 >= series.points.length}
          onPress={() => setPage(page + 1)}
        />
      </ActionRow>
    </Section>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 10 },
  heading: { fontSize: 17, fontWeight: "600" },
  row: { flexDirection: "row", gap: 4 },
  plot: {
    flex: 1,
    height: chartHeight,
    borderBottomWidth: 1,
    borderLeftWidth: 1,
    position: "relative",
  },
  yTicks: {
    height: chartHeight,
    justifyContent: "space-between",
    alignItems: "flex-end",
    width: 42,
  },
  xTicks: { marginLeft: 46, justifyContent: "space-between" },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  swatch: { width: 20, height: 3 },
  segment: { position: "absolute", height: 2 },
  marker: { position: "absolute", width: 10, height: 10, borderRadius: 5, borderWidth: 1 },
  cursor: {
    position: "absolute",
    top: 0,
    height: chartHeight,
    borderLeftWidth: 1,
    borderStyle: "dashed",
  },
  gridLine: { position: "absolute", left: 0, right: 0, borderTopWidth: StyleSheet.hairlineWidth },
});
