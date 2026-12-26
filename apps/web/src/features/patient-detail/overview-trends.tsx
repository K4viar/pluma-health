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
  type TrendSeries,
  type TrendTone,
} from "@pluma/client-runtime/clinical-trends";
import { labCollectionDateLabel, labValueLabel } from "@pluma/client-runtime/lab-review";
import { usePerformanceMode } from "@pluma/ui";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useState, type KeyboardEvent } from "react";
import { Button, Field, Select } from "../../components/ui/primitives";

const toneStroke: Record<TrendTone, string> = {
  primary: "var(--clinical-primary)",
  info: "var(--clinical-info)",
  warning: "var(--clinical-warning)",
  danger: "var(--clinical-danger)",
  success: "var(--clinical-success)",
  accent: "var(--clinical-accent)",
};

const dashPatterns = [undefined, "6 4", "2 3", "8 3 2 3"] as const;

type EncounterInput = {
  readonly id: string;
  readonly title: string;
  readonly consultationDate: string;
};

type OverviewTrendsProps = {
  readonly groups?: readonly TrendChartGroup[];
  readonly series?: readonly TrendSeries[];
  readonly patientId?: string;
  readonly consultations?: readonly EncounterInput[];
};

const plotLeft = 52;
const plotRight = 456;
const plotTop = 14;
const plotBottom = 166;
const plotWidth = plotRight - plotLeft;
const plotHeight = plotBottom - plotTop;
const viewWidth = 480;
const viewHeight = 200;

function normalizeGroups(
  groups: readonly TrendChartGroup[] | undefined,
  series: readonly TrendSeries[] | undefined,
): readonly TrendChartGroup[] {
  if (groups) return groups;
  return (series ?? []).map((item, index) => ({
    id: item.id,
    kind: "lab" as const,
    label: item.label,
    unit: item.unit ?? "",
    series: [{ ...item, tone: item.tone ?? "primary" }],
    referenceBand: item.referenceBand ?? null,
    priority: index,
  }));
}

function SeriesMarker({
  index,
  cx,
  cy,
  color,
  selected,
}: {
  readonly index: number;
  readonly cx: number;
  readonly cy: number;
  readonly color: string;
  readonly selected: boolean;
}) {
  const size = selected ? 5.2 : 3.6;
  const stroke = "var(--clinical-surface)";
  const strokeWidth = selected ? 2 : 1.2;
  const shape = index % 4;
  if (shape === 1) {
    return (
      <rect
        x={cx - size}
        y={cy - size}
        width={size * 2}
        height={size * 2}
        fill={color}
        stroke={stroke}
        strokeWidth={strokeWidth}
        transform={`rotate(45 ${cx} ${cy})`}
      />
    );
  }
  if (shape === 2) {
    return (
      <rect
        x={cx - size}
        y={cy - size}
        width={size * 2}
        height={size * 2}
        rx={1}
        fill={color}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  if (shape === 3) {
    return (
      <polygon
        points={`${cx},${cy - size * 1.15} ${cx + size * 1.1},${cy + size} ${cx - size * 1.1},${cy + size}`}
        fill={color}
        stroke={stroke}
        strokeWidth={strokeWidth}
      />
    );
  }
  return <circle cx={cx} cy={cy} r={size} fill={color} stroke={stroke} strokeWidth={strokeWidth} />;
}

function BandRect({
  band,
  low,
  high,
  y,
  fill,
}: {
  readonly band: TrendReferenceBand;
  readonly low: number;
  readonly high: number;
  readonly y: (value: number) => number;
  readonly fill: string;
}) {
  const topVal = band.high === null ? high : Math.min(high, band.high);
  const bottomVal = band.low === null ? low : Math.max(low, band.low);
  if (topVal <= bottomVal) return null;
  const top = y(topVal);
  const height = Math.max(1, y(bottomVal) - top);
  return (
    <rect x={plotLeft} y={top} width={plotWidth} height={height} fill={fill} fillOpacity={0.14} />
  );
}

function shortDayLabel(day: string): string {
  return `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(2, 4)}`;
}

export function OverviewTrends({
  groups: inputGroups,
  series: legacySeries,
  patientId,
  consultations,
}: OverviewTrendsProps) {
  const performance = usePerformanceMode();
  const limit = performance.enabled ? 80 : 200;
  const chartLabelId = useId();
  const clipId = useId();
  const groups = normalizeGroups(inputGroups, legacySeries);

  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [hiddenByGroup, setHiddenByGroup] = useState<Readonly<Record<string, readonly string[]>>>(
    {},
  );
  const [showReference, setShowReference] = useState(true);
  const [selectedSlotKey, setSelectedSlotKey] = useState<string | null>(null);
  const [compareFromKey, setCompareFromKey] = useState<string | null>(null);
  const [compareToKey, setCompareToKey] = useState<string | null>(null);
  const [showCompare, setShowCompare] = useState(false);
  const [showTable, setShowTable] = useState(false);
  const [tableLimit, setTableLimit] = useState(20);

  const current = groups.find(({ id }) => id === selectedGroupId) ?? groups[0];
  if (!current) {
    return (
      <p className="text-xs text-clinical-muted">
        São necessárias medidas numéricas comparáveis em pelo menos duas datas.
      </p>
    );
  }

  const encounters = consultations?.length ? buildEncounterLookup(consultations) : undefined;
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

  const availableBands: { readonly band: TrendReferenceBand; readonly fill: string }[] = [];
  if (current.pairedRange) {
    for (const item of current.series) {
      if (visibleIds.has(item.id) && item.referenceBand) {
        availableBands.push({
          band: item.referenceBand,
          fill: toneStroke[item.tone ?? "primary"],
        });
      }
    }
  } else {
    const singleBand = current.referenceBand ?? current.series[0]?.referenceBand ?? null;
    if (singleBand && visibleIds.has(current.series[0]?.id ?? "")) {
      availableBands.push({ band: singleBand, fill: "var(--clinical-success)" });
    }
  }
  const hasReferenceBand = availableBands.length > 0;
  const activeBands = showReference ? availableBands : [];

  const { low, high, ticks } = computeYDomain(
    visibleSeries,
    visibleIds,
    activeBands.map((entry) => entry.band),
  );
  const start = trendDayTime(slots[0]!.day);
  const end = trendDayTime(slots.at(-1)!.day);
  const x = (day: string) =>
    start === end
      ? plotLeft + plotWidth / 2
      : plotLeft + ((trendDayTime(day) - start) / (end - start)) * plotWidth;
  const y = (value: number) => plotTop + ((high - value) / (high - low || 1)) * plotHeight;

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

  const onChartKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveSelection(activeIndex - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      moveSelection(activeIndex + 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveSelection(0);
    } else if (event.key === "End") {
      event.preventDefault();
      moveSelection(slots.length - 1);
    }
  };

  const selectNearestX = (clientX: number, rect: DOMRect) => {
    if (rect.width <= 0 || rect.height <= 0 || slots.length === 0) return;
    const scale = Math.min(rect.width / viewWidth, rect.height / viewHeight);
    const offsetX = (rect.width - viewWidth * scale) / 2;
    const svgX = (clientX - rect.left - offsetX) / scale;
    let bestIndex = activeIndex;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (let index = 0; index < slots.length; index += 1) {
      const distance = Math.abs(x(slots[index]!.day) - svgX);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    moveSelection(bestIndex);
  };

  const referenceLabel =
    current.referenceBand?.label ?? activeBands.map(({ band }) => band.label).join(" · ") ?? "";
  const referenceNote = activeBands[0]?.band.note;

  const hasAnyReferenceText =
    current.kind === "lab" &&
    current.series.some((item) => item.points.some((point) => Boolean(point.referenceText)));
  const totalCount =
    current.series.length === 1 ? current.series[0]!.points.length : allSlots.length;
  const shownCount =
    current.series.length === 1 ? (visibleSeries[0]?.points.length ?? 0) : slots.length;

  const xTickIndices =
    slots.length <= 2
      ? [0, slots.length - 1]
      : [0, Math.floor((slots.length - 1) / 2), slots.length - 1];
  const uniqueXDays = [...new Set(xTickIndices.map((idx) => slots[idx]!.day))];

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
    <div className="grid min-w-0 gap-2.5">
      <div className="flex flex-wrap items-end justify-between gap-2">
        {groups.length > 8 ? (
          <div className="min-w-0 flex-1 basis-64">
            <Field label="Parâmetro">
              <Select value={current.id} onChange={(event) => selectGroup(event.target.value)}>
                {groups.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label} ({item.unit})
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        ) : (
          <span className="text-xs font-medium text-clinical-muted">Parâmetro</span>
        )}
        {hasReferenceBand ? (
          <label className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border border-clinical-border bg-clinical-surface px-2.5 text-xs text-clinical-text">
            <input
              type="checkbox"
              className="accent-clinical-primary"
              checked={showReference}
              onChange={(event) => setShowReference(event.target.checked)}
            />
            <span>Faixa de referência</span>
          </label>
        ) : null}
      </div>

      {groups.length > 1 && groups.length <= 8 ? (
        <fieldset className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
          <legend className="sr-only">Atalhos de parâmetros</legend>
          {groups.map((item) => {
            const active = item.id === current.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-pressed={active}
                onClick={() => selectGroup(item.id)}
                className={`min-h-8 rounded-full border px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-clinical-primary ${
                  active
                    ? "border-clinical-primary bg-clinical-primary text-clinical-primary-foreground"
                    : "border-clinical-border bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle"
                }`}
              >
                {item.id === "PA" ? "PA" : item.label}
              </button>
            );
          })}
        </fieldset>
      ) : null}

      <figure className="min-w-0 rounded-md border border-clinical-border bg-clinical-surface p-2.5">
        <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <figcaption id={chartLabelId} className="text-xs font-medium text-clinical-text">
            {current.label} · {current.unit} · {shownCount} de {totalCount} medidas
          </figcaption>
          {showReference && referenceLabel ? (
            <span className="text-[11px] tabular-nums text-clinical-muted">
              Ref.: {referenceLabel}
            </span>
          ) : null}
        </div>

        <span id={`${chartLabelId}-hint`} className="sr-only">
          Use as setas esquerda e direita para percorrer as {slots.length} medições exibidas.
        </span>
        <div className="relative">
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${viewWidth} ${viewHeight}`}
            className="block max-h-64 w-full select-none"
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={plotLeft} y={plotTop} width={plotWidth} height={plotHeight} />
              </clipPath>
            </defs>

            <g clipPath={`url(#${clipId})`}>
              {activeBands.map(({ band, fill }) => (
                <BandRect key={band.label} band={band} low={low} high={high} y={y} fill={fill} />
              ))}
            </g>

            {ticks.map((tick, index) => (
              <g key={tick}>
                <line
                  x1={plotLeft}
                  x2={plotRight}
                  y1={y(tick)}
                  y2={y(tick)}
                  stroke="var(--clinical-border)"
                  strokeDasharray={index === ticks.length - 1 ? undefined : "3 3"}
                />
                <text
                  x={plotLeft - 6}
                  y={y(tick) + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--clinical-muted)"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {formatTrendNumber(tick)}
                </text>
              </g>
            ))}

            <line
              x1={plotLeft}
              x2={plotLeft}
              y1={plotTop}
              y2={plotBottom}
              stroke="var(--clinical-border-strong)"
            />

            <line
              x1={x(activeSlot.day)}
              x2={x(activeSlot.day)}
              y1={plotTop}
              y2={plotBottom}
              stroke="var(--clinical-muted)"
              strokeOpacity={0.55}
              strokeDasharray="3 3"
            />

            {pairedBars.map((bar) => (
              <line
                key={bar.key}
                x1={x(bar.day)}
                x2={x(bar.day)}
                y1={y(bar.pas)}
                y2={y(bar.pad)}
                stroke="var(--clinical-primary)"
                strokeOpacity={bar.key === activeSlot.key ? 0.55 : 0.22}
                strokeWidth={bar.key === activeSlot.key ? 4 : 2.5}
                strokeLinecap="round"
              />
            ))}

            {visibleSeries.map((item) => {
              const originalIndex = current.series.findIndex((entry) => entry.id === item.id);
              const color = toneStroke[item.tone ?? "primary"];
              const dash =
                current.series.length > 1
                  ? dashPatterns[originalIndex % dashPatterns.length]
                  : undefined;
              const segments = buildTrendSegments(item.points);
              return (
                <g key={item.id}>
                  {segments.map((segment) => (
                    <line
                      key={`${segment.from.id}-${segment.to.id}`}
                      x1={x(segment.from.day)}
                      x2={x(segment.to.day)}
                      y1={y(segment.from.value)}
                      y2={y(segment.to.value)}
                      stroke={color}
                      strokeWidth={2}
                      strokeDasharray={dash}
                      strokeOpacity={0.88}
                    />
                  ))}
                  {item.points.map((point) => {
                    const isSelected = activeSlot.values[item.id]?.id === point.id;
                    return (
                      <g key={point.id}>
                        <title>
                          {item.label} · {labCollectionDateLabel(point.date)}:{" "}
                          {labValueLabel(point.value, item.unit)}
                          {point.referenceText ? ` (Ref.: ${point.referenceText})` : ""}
                        </title>
                        <SeriesMarker
                          index={originalIndex}
                          cx={x(point.day)}
                          cy={y(point.value)}
                          color={color}
                          selected={isSelected}
                        />
                      </g>
                    );
                  })}
                </g>
              );
            })}

            {uniqueXDays.map((dayValue, index) => {
              const anchor =
                index === 0 ? "start" : index === uniqueXDays.length - 1 ? "end" : "middle";
              return (
                <text
                  key={dayValue}
                  x={x(dayValue)}
                  y={plotBottom + 18}
                  textAnchor={anchor}
                  fontSize="10"
                  fill="var(--clinical-muted)"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {shortDayLabel(dayValue)}
                </text>
              );
            })}
          </svg>
          <button
            type="button"
            aria-labelledby={chartLabelId}
            aria-describedby={`${chartLabelId}-hint`}
            onKeyDown={onChartKeyDown}
            onClick={(event) => {
              if (event.detail > 0) {
                selectNearestX(event.clientX, event.currentTarget.getBoundingClientRect());
              }
            }}
            onMouseMove={
              performance.enabled
                ? undefined
                : (event) => {
                    selectNearestX(event.clientX, event.currentTarget.getBoundingClientRect());
                  }
            }
            className="absolute inset-0 h-full w-full cursor-crosshair rounded-sm border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
          />
        </div>

        {current.series.length > 1 ? (
          <fieldset className="m-0 mt-1.5 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
            <legend className="sr-only">Séries visíveis</legend>
            {current.series.map((item, index) => {
              const visible = visibleIds.has(item.id);
              const color = toneStroke[item.tone ?? "primary"];
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={visible}
                  onClick={() => toggleSeries(item.id)}
                  className={`inline-flex min-h-7 items-center gap-1.5 rounded-full border px-2 text-[11px] font-medium focus-visible:outline-2 focus-visible:outline-clinical-primary ${
                    visible
                      ? "border-clinical-border-strong bg-clinical-surface-subtle text-clinical-text"
                      : "border-clinical-border bg-clinical-surface text-clinical-muted opacity-60"
                  }`}
                >
                  <svg width="14" height="10" aria-hidden="true">
                    <line
                      x1="0"
                      y1="5"
                      x2="14"
                      y2="5"
                      stroke={color}
                      strokeWidth="2"
                      strokeDasharray={dashPatterns[index % dashPatterns.length]}
                    />
                    <SeriesMarker index={index} cx={7} cy={5} color={color} selected={false} />
                  </svg>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </fieldset>
        ) : null}

        <div
          aria-live="polite"
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle px-2.5 py-2 text-xs"
        >
          <div className="grid min-w-0 gap-0.5">
            <span className="font-medium tabular-nums text-clinical-text">
              {labCollectionDateLabel(activeSlot.date)} ·{" "}
              {formatSlotValueSummary(current, activeSlot)}
            </span>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-clinical-muted">
              <span>
                Ponto {activeIndex + 1} de {slots.length}
              </span>
              {current.series.map((item) => {
                const refText = activeSlot.values[item.id]?.referenceText;
                if (!refText) return null;
                return (
                  <span key={item.id}>
                    Ref.{current.series.length > 1 ? ` ${item.label}` : ""}: {refText}
                  </span>
                );
              })}
              {activeEncounter && patientId ? (
                <Link
                  to="/patients/$patientId"
                  params={{ patientId }}
                  search={{ tab: "consulta", encounterId: activeEncounter.id }}
                  className="inline-flex items-center gap-0.5 font-medium text-clinical-primary hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                >
                  {activeEncounter.label}
                  <ArrowRight size={11} aria-hidden="true" />
                </Link>
              ) : activeEncounter ? (
                <span>{activeEncounter.label}</span>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              aria-label="Medição anterior"
              disabled={activeIndex <= 0}
              onClick={() => moveSelection(activeIndex - 1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="Próxima medição"
              disabled={activeIndex >= slots.length - 1}
              onClick={() => moveSelection(activeIndex + 1)}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </Button>
          </div>
        </div>

        <p className="mt-2 text-[11px] leading-relaxed text-clinical-muted">
          Cada ponto é uma medida registrada; valores do mesmo dia compartilham a posição
          horizontal. As linhas ligam apenas medidas em ordem cronológica definida e não interpolam
          valores intermediários nem classificam o quadro clínico.
          {showReference && referenceNote ? ` ${referenceNote}` : ""}
        </p>
        {allSlots.length > limit ? (
          <p className="mt-1 text-[11px] text-clinical-muted">
            Gráfico limitado às {limit} medições mais recentes
            {performance.enabled ? " (modo performance)" : ""}; consulte os demais valores na lista.
          </p>
        ) : null}
      </figure>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showTable}
          onClick={() => setShowTable(!showTable)}
        >
          {showTable ? "Ocultar valores" : "Conferir valores"} ({totalCount})
        </Button>
        {allSlots.length >= 2 ? (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showCompare}
            onClick={() => setShowCompare(!showCompare)}
          >
            {showCompare ? "Ocultar comparação" : "Comparar medições"}
          </Button>
        ) : null}
      </div>

      {showCompare && allSlots.length >= 2 ? (
        <section
          aria-label="Comparação entre medições"
          className="grid min-w-0 gap-2 rounded-md border border-clinical-border bg-clinical-surface-subtle p-2.5"
        >
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Medição base">
              <Select
                value={resolvedFrom.key}
                onChange={(event) => setCompareFromKey(event.target.value)}
              >
                {allSlots.map((slot) => (
                  <option key={slot.key} value={slot.key}>
                    {formatSlotOptionLabel(current, slot, encounters)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Medição comparada">
              <Select
                value={resolvedTo.key}
                onChange={(event) => setCompareToKey(event.target.value)}
              >
                {allSlots.map((slot) => (
                  <option key={slot.key} value={slot.key}>
                    {formatSlotOptionLabel(current, slot, encounters)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {comparison ? (
            <div className="grid gap-1.5 text-xs">
              <p className="text-[11px] text-clinical-muted">
                Intervalo:{" "}
                <span className="tabular-nums font-medium text-clinical-text">
                  {Math.abs(comparison.daysApart)}{" "}
                  {Math.abs(comparison.daysApart) === 1 ? "dia" : "dias"}
                </span>
                {comparison.daysApart < 0 ? " (ordem invertida)" : ""}
              </p>
              <dl className="grid gap-1.5 sm:grid-cols-2">
                {comparison.entries.map((entry) => (
                  <div
                    key={entry.seriesId}
                    className="rounded-sm border border-clinical-border bg-clinical-surface px-2 py-1.5"
                  >
                    <dt className="text-[11px] text-clinical-muted">{entry.label}</dt>
                    <dd className="mt-0.5 tabular-nums font-medium text-clinical-text">
                      {labValueLabel(entry.from, entry.unit)} →{" "}
                      {labValueLabel(entry.to, entry.unit)}{" "}
                      <span className="text-clinical-muted">
                        ({formatTrendDelta(entry.delta, entry.unit)}
                        {entry.percent !== null
                          ? `, ${entry.percent > 0 ? "+" : entry.percent < 0 ? "−" : ""}${formatTrendNumber(Math.abs(entry.percent), 1)}%`
                          : ""}
                        )
                      </span>
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : (
            <p className="text-xs text-clinical-muted">
              Selecione duas datas ou atendimentos diferentes com valores no mesmo parâmetro.
            </p>
          )}
        </section>
      ) : null}

      {showTable ? (
        <div className="min-w-0 overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr>
                <th scope="col" className="py-1 pr-2">
                  Data da medida
                </th>
                <th scope="col" className="py-1 pr-2 text-right">
                  Valor
                </th>
                {hasAnyReferenceText ? (
                  <th scope="col" className="py-1 pr-2">
                    Referência
                  </th>
                ) : null}
                {encounters ? (
                  <th scope="col" className="py-1">
                    Atendimento
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {current.series.length === 1
                ? current.series[0]!.points.toReversed()
                    .slice(0, tableLimit)
                    .map((point) => {
                      const enc = point.consultationId
                        ? encounters?.get(point.consultationId)
                        : undefined;
                      return (
                        <tr key={point.id} className="border-t border-clinical-border">
                          <td className="py-1.5 pr-2 tabular-nums">
                            {labCollectionDateLabel(point.date)}
                          </td>
                          <td className="py-1.5 pr-2 text-right tabular-nums">
                            {labValueLabel(point.value, current.series[0]!.unit)}
                          </td>
                          {hasAnyReferenceText ? (
                            <td className="py-1.5 pr-2 text-clinical-muted">
                              {point.referenceText ?? "—"}
                            </td>
                          ) : null}
                          {encounters ? (
                            <td className="py-1.5 text-clinical-muted">
                              {enc && patientId ? (
                                <Link
                                  to="/patients/$patientId"
                                  params={{ patientId }}
                                  search={{ tab: "consulta", encounterId: enc.id }}
                                  className="text-clinical-primary hover:underline"
                                >
                                  {enc.label}
                                </Link>
                              ) : (
                                (enc?.label ?? "—")
                              )}
                            </td>
                          ) : null}
                        </tr>
                      );
                    })
                : allSlots
                    .toReversed()
                    .slice(0, tableLimit)
                    .map((slot) => {
                      const enc = slot.consultationId
                        ? encounters?.get(slot.consultationId)
                        : undefined;
                      const refs = current.series
                        .map((item) => {
                          const refText = slot.values[item.id]?.referenceText;
                          return refText ? `${item.label}: ${refText}` : null;
                        })
                        .filter(Boolean)
                        .join(" · ");
                      return (
                        <tr key={slot.key} className="border-t border-clinical-border">
                          <td className="py-1.5 pr-2 tabular-nums">
                            {labCollectionDateLabel(slot.date)}
                          </td>
                          <td className="py-1.5 pr-2 text-right tabular-nums">
                            {formatSlotValueSummary(current, slot)}
                          </td>
                          {hasAnyReferenceText ? (
                            <td className="py-1.5 pr-2 text-clinical-muted">{refs || "—"}</td>
                          ) : null}
                          {encounters ? (
                            <td className="py-1.5 text-clinical-muted">
                              {enc && patientId ? (
                                <Link
                                  to="/patients/$patientId"
                                  params={{ patientId }}
                                  search={{ tab: "consulta", encounterId: enc.id }}
                                  className="text-clinical-primary hover:underline"
                                >
                                  {enc.label}
                                </Link>
                              ) : (
                                (enc?.label ?? "—")
                              )}
                            </td>
                          ) : null}
                        </tr>
                      );
                    })}
            </tbody>
          </table>
          {tableLimit < totalCount ? (
            <Button size="sm" variant="ghost" onClick={() => setTableLimit(tableLimit + 20)}>
              Mostrar mais valores
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
