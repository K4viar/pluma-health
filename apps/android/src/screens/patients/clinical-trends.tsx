import {
  buildEncounterLookup,
  buildTrendSegments,
  buildTrendSlots,
  computeTrendComparison,
  computeYDomain,
  formatSlotOptionLabel,
  formatSlotValueSummary,
  formatTrendDelta,
  formatTrendNumber,
  trendDayTime,
  type TrendChartGroup,
  type TrendReferenceBand,
  type TrendTone,
} from "@pluma/client-runtime/clinical-trends";
import { labCollectionDateLabel, labValueLabel } from "@pluma/client-runtime/lab-review";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useReducedMotion } from "../../motion";
import { useTheme } from "../../theme";
import { Action, ActionRow, FilterChip, Message, Section, SelectField, SwitchRow } from "../../ui";
import { Row } from "../controls";

const chartHeight = 196;

type EncounterInput = {
  readonly id: string;
  readonly title: string;
  readonly consultationDate: string;
};

function shortDayLabel(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(2, 4)}`;
}

export function ClinicalTrends({
  title,
  groups,
  consultations,
}: {
  readonly title: string;
  readonly groups: readonly TrendChartGroup[];
  readonly consultations?: readonly EncounterInput[];
}) {
  const { colors, dark } = useTheme();
  const reducedMotion = useReducedMotion();
  const limit = reducedMotion ? 80 : 160;
  const encounters = consultations?.length ? buildEncounterLookup(consultations) : undefined;

  const [expanded, setExpanded] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [hiddenByGroup, setHiddenByGroup] = useState<Readonly<Record<string, readonly string[]>>>(
    {},
  );
  const [showReference, setShowReference] = useState(true);
  const [selectedSlotKey, setSelectedSlotKey] = useState<string | null>(null);
  const [showCompare, setShowCompare] = useState(false);
  const [compareFromKey, setCompareFromKey] = useState<string | null>(null);
  const [compareToKey, setCompareToKey] = useState<string | null>(null);
  const [showTable, setShowTable] = useState(false);
  const [tableLimit, setTableLimit] = useState(20);
  const [width, setWidth] = useState(0);

  if (!groups.length) return null;

  const toneColor: Record<TrendTone, string> = {
    primary: colors.primary,
    info: colors.info,
    warning: colors.warning,
    danger: colors.danger,
    success: colors.success,
    accent: colors.accent,
  };

  if (!expanded) {
    return (
      <Action
        variant="secondary"
        label={`${title} (${groups.length})`}
        onPress={() => setExpanded(true)}
      />
    );
  }

  const current = groups.find(({ id }) => id === selectedGroupId) ?? groups[0]!;
  const allSlots = buildTrendSlots(current);
  const slots = allSlots.length > limit ? allSlots.slice(-limit) : allSlots;
  const hidden = new Set(hiddenByGroup[current.id] ?? []);
  const visibleIds = new Set(
    current.series.filter((item) => !hidden.has(item.id)).map((item) => item.id),
  );
  if (visibleIds.size === 0 && current.series[0]) {
    visibleIds.add(current.series[0].id);
  }

  const visibleSeries = current.series
    .filter((item) => visibleIds.has(item.id))
    .map((item) => ({
      ...item,
      points: item.points.length > limit ? item.points.slice(-limit) : item.points,
    }));

  const availableBands: { readonly band: TrendReferenceBand; readonly tint: string }[] = [];
  if (current.pairedRange) {
    for (const item of current.series) {
      if (visibleIds.has(item.id) && item.referenceBand) {
        availableBands.push({
          band: item.referenceBand,
          tint: item.tone === "info" ? colors.infoSurface : colors.primaryTint,
        });
      }
    }
  } else {
    const singleBand = current.referenceBand ?? current.series[0]?.referenceBand ?? null;
    if (singleBand && visibleIds.has(current.series[0]?.id ?? "")) {
      availableBands.push({ band: singleBand, tint: colors.successSurface });
    }
  }
  const activeBands = showReference ? availableBands : [];
  const { low, high, ticks } = computeYDomain(
    visibleSeries,
    visibleIds,
    activeBands.map((entry) => entry.band),
  );

  const padX = 10;
  const padY = 8;
  const innerWidth = Math.max(1, width - padX * 2);
  const innerHeight = chartHeight - padY * 2;
  const start = trendDayTime(slots[0]!.day);
  const end = trendDayTime(slots.at(-1)!.day);
  const x = (day: string) =>
    start === end ? width / 2 : padX + ((trendDayTime(day) - start) / (end - start)) * innerWidth;
  const y = (value: number) =>
    padY + innerHeight - ((value - low) / (high - low || 1)) * innerHeight;

  const activeIndex = Math.max(
    0,
    selectedSlotKey ? slots.findIndex((slot) => slot.key === selectedSlotKey) : slots.length - 1,
  );
  const activeSlot = slots[activeIndex] ?? slots.at(-1)!;
  const activeEncounter = activeSlot.consultationId
    ? encounters?.get(activeSlot.consultationId)
    : undefined;

  const defaultFrom = slots[Math.max(0, activeIndex - 1)] ?? slots[0]!;
  const resolvedFrom =
    (compareFromKey ? allSlots.find((slot) => slot.key === compareFromKey) : undefined) ??
    defaultFrom;
  const resolvedTo =
    (compareToKey ? allSlots.find((slot) => slot.key === compareToKey) : undefined) ?? activeSlot;
  const comparison =
    allSlots.length >= 2 && resolvedFrom.key !== resolvedTo.key
      ? computeTrendComparison(current, resolvedFrom, resolvedTo)
      : null;

  const selectGroup = (nextId: string) => {
    setSelectedGroupId(nextId);
    setSelectedSlotKey(null);
    setCompareFromKey(null);
    setCompareToKey(null);
    setTableLimit(20);
  };

  const toggleSeries = (seriesId: string) => {
    const nextHidden = new Set(hiddenByGroup[current.id] ?? []);
    if (nextHidden.has(seriesId)) {
      nextHidden.delete(seriesId);
    } else if (current.series.length - nextHidden.size > 1) {
      nextHidden.add(seriesId);
    }
    setHiddenByGroup({ ...hiddenByGroup, [current.id]: [...nextHidden] });
  };

  const moveSelection = (nextIndex: number) => {
    const bounded = Math.min(slots.length - 1, Math.max(0, nextIndex));
    const slot = slots[bounded];
    if (slot) setSelectedSlotKey(slot.key);
  };

  const referenceLabel =
    current.referenceBand?.label ?? activeBands.map(({ band }) => band.label).join(" · ");
  const referenceNote = activeBands[0]?.band.note;
  const totalCount =
    current.series.length === 1 ? current.series[0]!.points.length : allSlots.length;
  const shownCount =
    current.series.length === 1 ? (visibleSeries[0]?.points.length ?? 0) : slots.length;

  const slotOptions = allSlots.map(
    (slot) => [slot.key, formatSlotOptionLabel(current, slot, encounters)] as const,
  );

  const pairedBars =
    current.pairedRange && visibleIds.has("PAS") && visibleIds.has("PAD")
      ? slots.flatMap((slot) => {
          const pas = slot.values["PAS"];
          const pad = slot.values["PAD"];
          return pas && pad
            ? [{ key: slot.key, day: slot.day, pas: pas.value, pad: pad.value }]
            : [];
        })
      : [];

  return (
    <Section subtle title={title}>
      <Action
        variant="ghost"
        size="sm"
        label="Ocultar gráfico"
        onPress={() => setExpanded(false)}
      />
      {groups.length <= 8 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
        >
          {groups.map((item) => (
            <FilterChip
              key={item.id}
              label={item.id === "PA" ? "PA" : item.label}
              active={item.id === current.id}
              onPress={() => selectGroup(item.id)}
            />
          ))}
        </ScrollView>
      ) : (
        <SelectField
          label="Parâmetro"
          value={current.id}
          options={groups.map((item) => [item.id, `${item.label} (${item.unit})`] as const)}
          onChange={selectGroup}
        />
      )}

      {availableBands.length > 0 ? (
        <SwitchRow
          label="Exibir faixa de referência"
          value={showReference}
          onValueChange={setShowReference}
        />
      ) : null}

      <Message muted>
        {`${current.label} · ${current.unit} · ${shownCount} de ${totalCount} medidas`}
        {showReference && referenceLabel ? ` · Ref.: ${referenceLabel}` : ""}
      </Message>

      <View style={styles.plotRow}>
        <View style={styles.yTicks}>
          {ticks.map((tick) => (
            <Text key={tick} style={[styles.tickText, { color: colors.muted }]} numberOfLines={1}>
              {formatTrendNumber(tick)}
            </Text>
          ))}
        </View>
        <Pressable
          style={[
            styles.plot,
            {
              backgroundColor: colors.surface,
              borderColor: colors.borderStrong,
            },
          ]}
          onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          accessibilityRole="button"
          accessibilityLabel={`Gráfico de ${current.label} em ${current.unit}. Toque para inspecionar as medições.`}
          onPress={(event) => {
            if (width <= 0 || !slots.length) return;
            const touchX = event.nativeEvent.locationX;
            let bestIndex = activeIndex;
            let bestDistance = Number.POSITIVE_INFINITY;
            for (let index = 0; index < slots.length; index += 1) {
              const distance = Math.abs(x(slots[index]!.day) - touchX);
              if (distance < bestDistance) {
                bestDistance = distance;
                bestIndex = index;
              }
            }
            moveSelection(bestIndex);
          }}
        >
          {activeBands.map(({ band, tint }) => {
            const topVal = band.high === null ? high : Math.min(high, band.high);
            const bottomVal = band.low === null ? low : Math.max(low, band.low);
            if (topVal <= bottomVal) return null;
            const top = y(topVal);
            const height = Math.max(1, y(bottomVal) - top);
            return (
              <View
                key={band.label}
                pointerEvents="none"
                style={[
                  styles.band,
                  {
                    top,
                    height,
                    backgroundColor: tint,
                    opacity: dark ? 0.5 : 0.7,
                  },
                ]}
              />
            );
          })}

          {ticks.map((tick) => (
            <View
              key={tick}
              pointerEvents="none"
              style={[styles.gridLine, { top: y(tick), borderColor: colors.border }]}
            />
          ))}

          {width > 0 ? (
            <View
              pointerEvents="none"
              style={[styles.cursor, { left: x(activeSlot.day), borderColor: colors.muted }]}
            />
          ) : null}

          {width > 0
            ? pairedBars.map((bar) => {
                const top = Math.min(y(bar.pas), y(bar.pad));
                const height = Math.max(2, Math.abs(y(bar.pad) - y(bar.pas)));
                const selected = bar.key === activeSlot.key;
                return (
                  <View
                    key={bar.key}
                    pointerEvents="none"
                    style={[
                      styles.pairedBar,
                      {
                        left: x(bar.day) - (selected ? 2 : 1.5),
                        top,
                        width: selected ? 4 : 3,
                        height,
                        backgroundColor: colors.primary,
                        opacity: selected ? 0.55 : 0.24,
                      },
                    ]}
                  />
                );
              })
            : null}

          {width > 0
            ? visibleSeries.map((item) => {
                const originalIndex = current.series.findIndex((entry) => entry.id === item.id);
                const color = toneColor[item.tone ?? "primary"];
                const segments = buildTrendSegments(item.points);
                return (
                  <View key={item.id} pointerEvents="none" style={StyleSheet.absoluteFill}>
                    {segments.map((segment) => {
                      const left = x(segment.from.day);
                      const top = y(segment.from.value);
                      const right = x(segment.to.day);
                      const bottom = y(segment.to.value);
                      const length = Math.hypot(right - left, bottom - top);
                      const angle = Math.atan2(bottom - top, right - left);
                      return (
                        <View
                          key={`${segment.from.id}-${segment.to.id}`}
                          style={[
                            styles.segment,
                            {
                              backgroundColor: color,
                              width: length + 1,
                              left: (left + right - length) / 2,
                              top: (top + bottom) / 2,
                              opacity: originalIndex % 2 === 1 ? 0.78 : 0.92,
                              transform: [{ rotate: `${angle}rad` }],
                            },
                          ]}
                        />
                      );
                    })}
                    {item.points.map((point) => {
                      const selected = activeSlot.values[item.id]?.id === point.id;
                      const size = selected ? 11 : 8;
                      const diamond = originalIndex % 2 === 1;
                      return (
                        <View
                          key={point.id}
                          style={[
                            styles.marker,
                            {
                              width: size,
                              height: size,
                              borderRadius: diamond ? 2 : size / 2,
                              left: x(point.day) - size / 2,
                              top: y(point.value) - size / 2,
                              backgroundColor: color,
                              borderColor: colors.surface,
                              borderWidth: selected ? 2 : 1.2,
                              ...(diamond ? { transform: [{ rotate: "45deg" }] } : {}),
                            },
                          ]}
                        />
                      );
                    })}
                  </View>
                );
              })
            : null}
        </Pressable>
      </View>

      <View style={styles.xTicks}>
        {[
          ...new Set([
            slots[0]!.day,
            ...(slots.length > 2 ? [slots[Math.floor((slots.length - 1) / 2)]!.day] : []),
            ...(start !== end ? [slots.at(-1)!.day] : []),
          ]),
        ].map((dayValue) => (
          <Text key={dayValue} style={[styles.tickText, { color: colors.muted }]}>
            {shortDayLabel(dayValue)}
          </Text>
        ))}
      </View>

      {current.series.length > 1 ? (
        <View style={styles.legend}>
          {current.series.map((item) => (
            <View key={item.id} style={styles.legendItem}>
              <View
                style={[styles.swatch, { backgroundColor: toneColor[item.tone ?? "primary"] }]}
              />
              <FilterChip
                label={item.label}
                active={visibleIds.has(item.id)}
                onPress={() => toggleSeries(item.id)}
              />
            </View>
          ))}
        </View>
      ) : null}

      <View
        accessible
        accessibilityLiveRegion="polite"
        style={[styles.readout, { backgroundColor: colors.surface, borderColor: colors.border }]}
      >
        <Text style={[styles.readoutValue, { color: colors.text }]}>
          {labCollectionDateLabel(activeSlot.date)} · {formatSlotValueSummary(current, activeSlot)}
        </Text>
        <Text style={[styles.readoutMeta, { color: colors.muted }]}>
          {`Ponto ${activeIndex + 1} de ${slots.length}`}
          {activeEncounter ? ` · ${activeEncounter.label}` : ""}
        </Text>
        {current.series.map((item) => {
          const refText = activeSlot.values[item.id]?.referenceText;
          if (!refText) return null;
          return (
            <Text key={item.id} style={[styles.readoutMeta, { color: colors.muted }]}>
              {`Ref.${current.series.length > 1 ? ` ${item.label}` : ""}: ${refText}`}
            </Text>
          );
        })}
        <ActionRow>
          <Action
            variant="ghost"
            size="sm"
            label="Anterior"
            disabled={activeIndex <= 0}
            onPress={() => moveSelection(activeIndex - 1)}
          />
          <Action
            variant="ghost"
            size="sm"
            label="Próxima"
            disabled={activeIndex >= slots.length - 1}
            onPress={() => moveSelection(activeIndex + 1)}
          />
        </ActionRow>
      </View>

      <Message muted>
        {`Cada ponto é uma medida registrada; valores do mesmo dia compartilham a posição horizontal. As linhas não interpolam valores intermediários nem classificam o quadro clínico.${showReference && referenceNote ? ` ${referenceNote}` : ""}`}
      </Message>
      {allSlots.length > limit ? (
        <Message muted>{`Exibindo as ${limit} medições mais recentes no gráfico.`}</Message>
      ) : null}

      <ActionRow>
        <Action
          variant="secondary"
          size="sm"
          label={showTable ? `Ocultar valores (${totalCount})` : `Conferir valores (${totalCount})`}
          onPress={() => setShowTable(!showTable)}
        />
        {allSlots.length >= 2 ? (
          <Action
            variant="secondary"
            size="sm"
            label={showCompare ? "Ocultar comparação" : "Comparar medições"}
            onPress={() => setShowCompare(!showCompare)}
          />
        ) : null}
      </ActionRow>

      {showCompare && allSlots.length >= 2 ? (
        <View style={styles.compareBox}>
          <SelectField
            label="Medição base"
            value={resolvedFrom.key}
            options={slotOptions}
            onChange={setCompareFromKey}
          />
          <SelectField
            label="Medição comparada"
            value={resolvedTo.key}
            options={slotOptions}
            onChange={setCompareToKey}
          />
          {comparison ? (
            <>
              <Message muted>
                {`Intervalo: ${Math.abs(comparison.daysApart)} ${Math.abs(comparison.daysApart) === 1 ? "dia" : "dias"}${comparison.daysApart < 0 ? " (ordem invertida)" : ""}`}
              </Message>
              {comparison.entries.map((entry) => (
                <Row
                  key={entry.seriesId}
                  title={entry.label}
                  detail={`${labValueLabel(entry.from, entry.unit)} → ${labValueLabel(entry.to, entry.unit)} (${formatTrendDelta(entry.delta, entry.unit)}${entry.percent !== null ? `, ${entry.percent > 0 ? "+" : entry.percent < 0 ? "−" : ""}${formatTrendNumber(Math.abs(entry.percent), 1)}%` : ""})`}
                />
              ))}
            </>
          ) : (
            <Message muted>
              Selecione duas datas ou atendimentos diferentes com valores no mesmo parâmetro.
            </Message>
          )}
        </View>
      ) : null}

      {showTable ? (
        <View style={styles.tableBox}>
          {allSlots
            .toReversed()
            .slice(0, tableLimit)
            .map((slot) => {
              const enc = slot.consultationId ? encounters?.get(slot.consultationId) : undefined;
              const refs = current.series
                .map((item) => {
                  const refText = slot.values[item.id]?.referenceText;
                  return refText ? `Ref.: ${refText}` : null;
                })
                .filter(Boolean)
                .join(" · ");
              const detail = [formatSlotValueSummary(current, slot), refs, enc?.label]
                .filter(Boolean)
                .join(" · ");
              return (
                <Row key={slot.key} title={labCollectionDateLabel(slot.date)} detail={detail} />
              );
            })}
          {tableLimit < allSlots.length ? (
            <Action
              variant="ghost"
              size="sm"
              label="Mostrar mais valores"
              onPress={() => setTableLimit(tableLimit + 20)}
            />
          ) : null}
        </View>
      ) : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  chips: { gap: 6, paddingVertical: 2 },
  plotRow: { flexDirection: "row", gap: 6 },
  yTicks: {
    height: chartHeight,
    justifyContent: "space-between",
    alignItems: "flex-end",
    width: 42,
  },
  tickText: { fontSize: 10, fontVariant: ["tabular-nums"] },
  plot: {
    flex: 1,
    height: chartHeight,
    borderWidth: 1,
    borderRadius: 6,
    overflow: "hidden",
    position: "relative",
  },
  band: { position: "absolute", left: 0, right: 0 },
  gridLine: { position: "absolute", left: 0, right: 0, borderTopWidth: StyleSheet.hairlineWidth },
  cursor: {
    position: "absolute",
    top: 0,
    height: chartHeight,
    borderLeftWidth: 1,
    borderStyle: "dashed",
  },
  pairedBar: { position: "absolute", borderRadius: 2 },
  segment: { position: "absolute", height: 2 },
  marker: { position: "absolute" },
  xTicks: { marginLeft: 48, flexDirection: "row", justifyContent: "space-between" },
  legend: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  swatch: { width: 12, height: 3, borderRadius: 2 },
  readout: { borderWidth: 1, borderRadius: 8, padding: 10, gap: 4 },
  readoutValue: { fontSize: 13, fontWeight: "600", fontVariant: ["tabular-nums"] },
  readoutMeta: { fontSize: 11 },
  compareBox: { gap: 8 },
  tableBox: { gap: 4 },
});
