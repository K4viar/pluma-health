import {
  normalizeLabAnalyte,
  disputedLabAnalytes,
  normalizeLabUnit,
  numericLabValue,
  labAnalyteDefinition,
  labUnitCompatible,
} from "@pluma/contracts/clinical/lab-measurement";
import type { VitalSigns } from "@pluma/contracts/clinical-summary";
import type { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import { localCalendarDay } from "@pluma/shared/agenda-calendar";
import { labAnalyteLabel, labCollectionDateLabel, labValueLabel } from "./lab-review";

export type TrendLabRecord = PatientLongitudinalContext["labs"][number];

export type TrendTone = "primary" | "info" | "warning" | "danger" | "success" | "accent";

export type TrendReferenceBand = {
  readonly low: number | null;
  readonly high: number | null;
  readonly label: string;
  readonly note?: string;
};

export type TrendPoint = {
  readonly id: string;
  readonly recordId: string;
  readonly date: string;
  readonly day: string;
  readonly value: number;
  readonly referenceText?: string | null;
  readonly consultationId?: string | null;
  readonly correctedRevision?: number;
};

export type TrendSeries = {
  readonly id: string;
  readonly label: string;
  readonly unit: string | null;
  readonly points: TrendPoint[];
  readonly tone?: TrendTone;
  readonly referenceText?: string | null;
  readonly referenceBand?: TrendReferenceBand | null;
};

export type TrendChartGroup = {
  readonly id: string;
  readonly kind: "vital" | "lab";
  readonly label: string;
  readonly unit: string;
  readonly series: readonly TrendSeries[];
  readonly pairedRange?: boolean;
  readonly referenceBand?: TrendReferenceBand | null;
  readonly priority: number;
};

export type TrendEncounterSummary = {
  readonly id: string;
  readonly label: string;
  readonly date: string;
};

export type TrendSlot = {
  readonly key: string;
  readonly day: string;
  readonly date: string;
  readonly recordId: string;
  readonly consultationId: string | null;
  readonly sameDayCount: number;
  readonly values: Readonly<Record<string, TrendPoint>>;
};

export type TrendSegment = {
  readonly from: TrendPoint;
  readonly to: TrendPoint;
};

export type TrendDelta = {
  readonly seriesId: string;
  readonly label: string;
  readonly unit: string | null;
  readonly from: number;
  readonly to: number;
  readonly delta: number;
  readonly percent: number | null;
};

export type TrendComparison = {
  readonly fromDate: string;
  readonly toDate: string;
  readonly daysApart: number;
  readonly entries: readonly TrendDelta[];
};

const adultReferenceNote =
  "Faixa usual em adulto em repouso. Não se aplica a pediatria ou gestação nem substitui avaliação clínica.";

const dayOf = (value: string) => (value.length === 10 ? value : localCalendarDay(new Date(value)));

export const trendDayTime = (day: string) => Date.parse(day + "T00:00:00Z");

const isDateOnly = (value: string) => value.length === 10;
function compareMeasurementTimes(a: string, b: string) {
  return isDateOnly(a) || isDateOnly(b) ? a.localeCompare(b) : Date.parse(a) - Date.parse(b);
}

export function formatTrendNumber(value: number, maximumFractionDigits = 2): string {
  return value.toLocaleString("pt-BR", { maximumFractionDigits });
}

export function formatTrendDelta(delta: number, unit: string | null): string {
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const formatted = formatTrendNumber(Math.abs(delta), 3);
  return unit ? `${sign}${formatted} ${unit}` : `${sign}${formatted}`;
}

export function isAdultAt(
  birthDate: string | null | undefined,
  referenceDate: Date = new Date(),
): boolean {
  if (!birthDate) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(birthDate.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!year || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const refYear = referenceDate.getFullYear();
  const refMonth = referenceDate.getMonth() + 1;
  const refDay = referenceDate.getDate();
  const age = refYear - year - (refMonth < month || (refMonth === month && refDay < day) ? 1 : 0);
  return age >= 18;
}

const adultVitalBands: Readonly<Record<string, TrendReferenceBand>> = {
  PA: { low: 60, high: 129, label: "PAD 60–84 · PAS 90–129 mmHg", note: adultReferenceNote },
  PAS: { low: 90, high: 129, label: "PAS 90–129 mmHg", note: adultReferenceNote },
  PAD: { low: 60, high: 84, label: "PAD 60–84 mmHg", note: adultReferenceNote },
  FC: { low: 60, high: 100, label: "60–100 bpm", note: adultReferenceNote },
  FR: { low: 12, high: 20, label: "12–20 irpm", note: adultReferenceNote },
  "SpO₂": { low: 95, high: 100, label: "95–100%", note: adultReferenceNote },
  Temperatura: { low: 35.5, high: 37.5, label: "35,5–37,5 °C", note: adultReferenceNote },
  IMC: { low: 18.5, high: 24.9, label: "18,5–24,9 kg/m²", note: adultReferenceNote },
};

export function adultVitalReferenceBand(
  metricId: string,
  adult: boolean,
): TrendReferenceBand | null {
  if (!adult) return null;
  return adultVitalBands[metricId] ?? null;
}

function parseLocaleDecimal(raw: string): number {
  const value = Number(raw.replace(",", "."));
  return Number.isFinite(value) ? value : Number.NaN;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function parseReferenceRange(
  text: string | null | undefined,
  unit?: string | null,
): TrendReferenceBand | null {
  const raw = text?.trim();
  if (!raw || /[;:\n]/u.test(raw)) return null;
  let cleaned = raw;
  const trimmedUnit = unit?.trim();
  if (trimmedUnit) {
    cleaned = cleaned.replace(new RegExp(`\\s*${escapeRegExp(trimmedUnit)}$`, "iu"), "").trim();
  }
  const between = /^(\d+(?:[.,]\d+)?)\s*(?:a|ate|até|-|–)\s*(\d+(?:[.,]\d+)?)$/iu.exec(cleaned);
  if (between?.[1] && between[2]) {
    const low = parseLocaleDecimal(between[1]);
    const high = parseLocaleDecimal(between[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && low < high) {
      return { low, high, label: raw, note: "Referência registrada no laudo importado." };
    }
    return null;
  }
  const upper = /^(?:<=|≤|<|inferior a|menor que|ate|até)\s*(\d+(?:[.,]\d+)?)$/iu.exec(cleaned);
  if (upper?.[1]) {
    const high = parseLocaleDecimal(upper[1]);
    if (Number.isFinite(high)) {
      return { low: null, high, label: raw, note: "Referência registrada no laudo importado." };
    }
    return null;
  }
  const lower = /^(?:>=|≥|>|superior a|maior que|acima de)\s*(\d+(?:[.,]\d+)?)$/iu.exec(cleaned);
  if (lower?.[1]) {
    const low = parseLocaleDecimal(lower[1]);
    if (Number.isFinite(low)) {
      return { low, high: null, label: raw, note: "Referência registrada no laudo importado." };
    }
    return null;
  }
  return null;
}

function chartableValue(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function spansDays(firstBySeries: Map<string, string>, key: string, day: string) {
  const first = firstBySeries.get(key);
  if (first !== undefined) return first !== day;
  firstBySeries.set(key, day);
  return false;
}

function chartableLab(lab: TrendLabRecord) {
  const value = numericLabValue(lab.value);
  if (value === undefined || !Number.isFinite(Date.parse(lab.measuredAt))) return null;
  const label = normalizeLabAnalyte(lab.analyte);
  const unit = normalizeLabUnit(lab.unit);
  if (!labUnitCompatible(label, value, unit) || (!unit && !labAnalyteDefinition(label)?.unitless))
    return null;
  return { label, unit, value, id: JSON.stringify([label, unit]) };
}

// Only test availability while the chart is collapsed; no points, sorting or bands are needed.
export function hasLabTrend(records: readonly TrendLabRecord[]) {
  const days = new Map<string, string>();
  const disputed = disputedLabAnalytes(records);
  return records.some((lab) => {
    if (disputed.has(normalizeLabAnalyte(lab.analyte))) return false;
    const series = chartableLab(lab);
    return series !== null && spansDays(days, series.id, dayOf(lab.measuredAt));
  });
}

export function hasVitalTrend(records: readonly VitalSigns[]) {
  const days = new Map<string, string>();
  return records.some((vital) => {
    if (!Number.isFinite(Date.parse(vital.takenAt))) return false;
    const day = dayOf(vital.takenAt);
    return vitalTrendFields(vital).some(
      ([key, , value]) => chartableValue(value) && spansDays(days, key, day),
    );
  });
}

function addTrendPoint(
  series: Map<string, { id: string; label: string; unit: string | null; points: TrendPoint[] }>,
  id: string,
  label: string,
  unit: string | null,
  recordId: string,
  date: string,
  value: number | null | undefined,
  extra?: {
    referenceText?: string | null;
    consultationId?: string | null;
    correctedRevision?: number;
  },
) {
  if (!chartableValue(value) || !Number.isFinite(Date.parse(date))) return;
  let entry = series.get(id);
  if (!entry) {
    entry = { id, label, unit, points: [] };
    series.set(id, entry);
  }
  entry.points.push({
    id: recordId,
    recordId,
    date,
    day: dayOf(date),
    value,
    ...(extra?.correctedRevision !== undefined && { correctedRevision: extra.correctedRevision }),
    ...(extra?.referenceText !== undefined ? { referenceText: extra.referenceText } : {}),
    ...(extra?.consultationId !== undefined ? { consultationId: extra.consultationId } : {}),
  });
}

function availableTrends(
  series: Map<string, { id: string; label: string; unit: string | null; points: TrendPoint[] }>,
): TrendSeries[] {
  return [...series.values()]
    .filter(({ points }) => new Set(points.map((point) => point.day)).size >= 2)
    .map((entry) => {
      const points = entry.points.toSorted(
        (a, b) =>
          a.day.localeCompare(b.day) ||
          compareMeasurementTimes(a.date, b.date) ||
          a.id.localeCompare(b.id),
      );
      const references = points
        .map((point) => point.referenceText?.trim() ?? "")
        .filter((value) => value.length > 0);
      const normalizedRefs = new Set(references.map((value) => value.replace(/\s+/gu, " ")));
      const sharedReference =
        references.length === points.length && normalizedRefs.size === 1 ? references[0]! : null;
      const referenceBand = sharedReference
        ? parseReferenceRange(sharedReference, entry.unit)
        : null;
      return {
        ...entry,
        points,
        ...(sharedReference ? { referenceText: sharedReference } : {}),
        ...(referenceBand ? { referenceBand } : {}),
      };
    });
}

export function labTrends(records: readonly TrendLabRecord[]): TrendSeries[] {
  const series = new Map<
    string,
    { id: string; label: string; unit: string | null; points: TrendPoint[] }
  >();
  const disputed = disputedLabAnalytes(records);
  for (const lab of records) {
    if (disputed.has(normalizeLabAnalyte(lab.analyte))) continue;
    const data = chartableLab(lab);
    if (!data) continue;
    addTrendPoint(series, data.id, data.label, data.unit, lab.id, lab.measuredAt, data.value, {
      referenceText: lab.ocrSource?.referenceRange ?? null,
      consultationId: lab.consultationId,
    });
  }
  return availableTrends(series);
}

function vitalTrendFields(
  vital: VitalSigns,
): readonly [string, string, number | null | undefined][] {
  const pressure =
    /^(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:[/x]|por)\s*(\d{1,3}(?:[.,]\d{1,2})?)(?:\s*mmHg)?$/iu.exec(
      vital.bloodPressure.trim(),
    );
  return [
    ["PAS", "mmHg", pressure?.[1] ? Number(pressure[1].replace(",", ".")) : null],
    ["PAD", "mmHg", pressure?.[2] ? Number(pressure[2].replace(",", ".")) : null],
    ["FC", "bpm", vital.heartRateBpm],
    ["FR", "irpm", vital.respiratoryRateBpm],
    ["SpO₂", "%", vital.oxygenSaturationPercent],
    ["Peso", "kg", vital.weightKg],
    ["Altura", "cm", vital.heightCm],
    ["IMC", "kg/m²", vital.bmi],
    ["Temperatura", "°C", vital.temperatureC],
  ];
}

type VitalView = VitalSigns & { readonly revision?: number };

export function vitalTrends(records: readonly VitalView[]): TrendSeries[] {
  const series = new Map<
    string,
    { id: string; label: string; unit: string | null; points: TrendPoint[] }
  >();
  for (const vital of records) {
    for (const [label, unit, value] of vitalTrendFields(vital)) {
      addTrendPoint(series, label, label, unit, vital.id, vital.takenAt, value, {
        consultationId: vital.consultationId,
        ...(vital.revision !== undefined &&
          vital.revision > 1 && { correctedRevision: vital.revision }),
      });
    }
  }
  return availableTrends(series);
}

const vitalMeta: Readonly<
  Record<string, { readonly label: string; readonly tone: TrendTone; readonly priority: number }>
> = {
  PAS: { label: "Pressão arterial sistólica (PAS)", tone: "primary", priority: 1 },
  PAD: { label: "Pressão arterial diastólica (PAD)", tone: "info", priority: 2 },
  FC: { label: "Frequência cardíaca (FC)", tone: "danger", priority: 3 },
  FR: { label: "Frequência respiratória (FR)", tone: "info", priority: 4 },
  Temperatura: { label: "Temperatura", tone: "warning", priority: 5 },
  "SpO₂": { label: "Saturação de oxigênio (SpO₂)", tone: "success", priority: 6 },
  Peso: { label: "Peso", tone: "primary", priority: 7 },
  IMC: { label: "IMC", tone: "info", priority: 8 },
  Altura: { label: "Altura", tone: "primary", priority: 9 },
};

export function buildVitalChartGroups(
  records: readonly VitalView[],
  options?: { readonly birthDate?: string | null; readonly referenceDate?: Date },
): TrendChartGroup[] {
  const adult = isAdultAt(options?.birthDate, options?.referenceDate);
  const raw = vitalTrends(records);
  const byId = new Map(raw.map((item) => [item.id, item]));
  const groups: TrendChartGroup[] = [];
  const pas = byId.get("PAS");
  const pad = byId.get("PAD");
  if (pas && pad) {
    groups.push({
      id: "PA",
      kind: "vital",
      label: "Pressão arterial (PAS / PAD)",
      unit: "mmHg",
      pairedRange: true,
      priority: 0,
      referenceBand: adultVitalReferenceBand("PA", adult),
      series: [
        { ...pas, tone: "primary", referenceBand: adultVitalReferenceBand("PAS", adult) },
        { ...pad, tone: "info", referenceBand: adultVitalReferenceBand("PAD", adult) },
      ],
    });
  }
  for (const item of raw) {
    if ((item.id === "PAS" || item.id === "PAD") && pas && pad) continue;
    const meta = vitalMeta[item.id];
    const band = adultVitalReferenceBand(item.id, adult);
    groups.push({
      id: item.id,
      kind: "vital",
      label: meta?.label ?? item.label,
      unit: item.unit ?? "",
      priority: meta?.priority ?? 50,
      referenceBand: band,
      series: [{ ...item, tone: meta?.tone ?? "primary", referenceBand: band }],
    });
  }
  return groups.toSorted(
    (a, b) => a.priority - b.priority || a.label.localeCompare(b.label, "pt-BR"),
  );
}

function normalizeAnalyteKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

const lipidToneByKey: readonly {
  readonly match: (key: string) => boolean;
  readonly slot: number;
  readonly tone: TrendTone;
}[] = [
  {
    match: (key) => key === "total_cholesterol" || key === "colesterol total",
    slot: 0,
    tone: "primary",
  },
  {
    match: (key) => key === "ldl" || key === "colesterol ldl" || key === "ldl-colesterol",
    slot: 1,
    tone: "danger",
  },
  {
    match: (key) => key === "hdl" || key === "colesterol hdl" || key === "hdl-colesterol",
    slot: 2,
    tone: "success",
  },
  {
    match: (key) => key === "triglycerides" || key === "triglicerideos" || key === "triglicerides",
    slot: 3,
    tone: "warning",
  },
];

const labPriorityOrder: readonly ((key: string) => boolean)[] = [
  (key) => key === "creatinine" || key === "creatinina" || key === "creatinina serica",
  (key) => key === "egfr" || key === "tfge",
  (key) => key === "hba1c" || key === "hemoglobina glicada",
  (key) => key === "hemoglobin" || key === "hemoglobina",
  (key) => lipidToneByKey.some((item) => item.match(key)),
  (key) => key === "tsh",
  (key) => key === "glucose" || key === "glicemia",
  (key) => key === "urea" || key === "ureia",
  (key) => key === "potassium" || key.startsWith("potassio"),
  (key) => key === "sodium" || key.startsWith("sodio"),
];

function labPriority(analyte: string): number {
  const key = normalizeAnalyteKey(analyte);
  const index = labPriorityOrder.findIndex((predicate) => predicate(key));
  return index >= 0 ? index + 1 : 50;
}

export function buildLabChartGroups(
  records: readonly TrendLabRecord[],
  resolveLabel: (analyte: string) => string = labAnalyteLabel,
): TrendChartGroup[] {
  const raw = labTrends(records);
  const groups: TrendChartGroup[] = [];
  const lipidsByUnit = new Map<string, { slot: number; series: TrendSeries }[]>();

  for (const item of raw) {
    const unit = item.unit ?? "";
    const displayLabel = resolveLabel(item.label);
    const normalized = normalizeAnalyteKey(item.label);
    const lipid = lipidToneByKey.find((entry) => entry.match(normalized));
    const labeled: TrendSeries = {
      ...item,
      label: displayLabel,
      tone: lipid?.tone ?? "primary",
    };
    groups.push({
      id: item.id,
      kind: "lab",
      label: displayLabel,
      unit,
      priority: labPriority(item.label),
      referenceBand: item.referenceBand ?? null,
      series: [labeled],
    });
    if (lipid && unit) {
      const unitKey = unit;
      const bucket = lipidsByUnit.get(unitKey) ?? [];
      bucket.push({ slot: lipid.slot, series: labeled });
      lipidsByUnit.set(unitKey, bucket);
    }
  }

  for (const bucket of lipidsByUnit.values()) {
    const distinctSlots = new Set(bucket.map((entry) => entry.slot));
    if (distinctSlots.size < 2) continue;
    const ordered = bucket.toSorted((a, b) => a.slot - b.slot).map((entry) => entry.series);
    const unit = ordered[0]?.unit ?? "";
    groups.push({
      id: JSON.stringify(["lipid_profile", unit]),
      kind: "lab",
      label: "Perfil lipídico",
      unit,
      priority: 4.5,
      referenceBand: null,
      series: ordered,
    });
  }

  return groups.toSorted(
    (a, b) =>
      a.priority - b.priority ||
      a.label.localeCompare(b.label, "pt-BR") ||
      a.unit.localeCompare(b.unit, "pt-BR"),
  );
}

export function buildTrendSegments(points: readonly TrendPoint[]): TrendSegment[] {
  if (points.length < 2) return [];
  const ambiguousDays = new Set<string>();
  const byDay = new Map<string, TrendPoint[]>();
  for (const point of points) {
    const list = byDay.get(point.day) ?? [];
    list.push(point);
    byDay.set(point.day, list);
  }
  for (const [day, list] of byDay) {
    if (list.length < 2) continue;
    const hasDateOnly = list.some((item) => isDateOnly(item.date));
    const timestamps = new Set(list.map((item) => Date.parse(item.date)));
    if (hasDateOnly || timestamps.size !== list.length) {
      ambiguousDays.add(day);
    }
  }
  const segments: TrendSegment[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    if (previous.day === current.day && ambiguousDays.has(current.day)) continue;
    segments.push({ from: previous, to: current });
  }
  return segments;
}

export function buildTrendSlots(group: TrendChartGroup, limit?: number): TrendSlot[] {
  const byKey = new Map<
    string,
    {
      key: string;
      day: string;
      date: string;
      recordId: string;
      consultationId: string | null;
      values: Record<string, TrendPoint>;
    }
  >();
  for (const series of group.series) {
    for (const point of series.points) {
      const key = `${point.day}\0${point.date}\0${point.recordId}`;
      const existing = byKey.get(key);
      if (existing) {
        existing.values[series.id] = point;
        if (!existing.consultationId && point.consultationId) {
          existing.consultationId = point.consultationId;
        }
      } else {
        byKey.set(key, {
          key,
          day: point.day,
          date: point.date,
          recordId: point.recordId,
          consultationId: point.consultationId ?? null,
          values: { [series.id]: point },
        });
      }
    }
  }
  const dayCounts = new Map<string, number>();
  for (const slot of byKey.values()) {
    dayCounts.set(slot.day, (dayCounts.get(slot.day) ?? 0) + 1);
  }
  const sorted = [...byKey.values()]
    .toSorted(
      (a, b) =>
        a.day.localeCompare(b.day) ||
        compareMeasurementTimes(a.date, b.date) ||
        a.recordId.localeCompare(b.recordId),
    )
    .map((slot) => ({
      ...slot,
      sameDayCount: dayCounts.get(slot.day) ?? 1,
    }));
  return limit !== undefined && sorted.length > limit ? sorted.slice(-limit) : sorted;
}

export function formatSlotValueSummary(group: TrendChartGroup, slot: TrendSlot): string {
  const revision = Object.values(slot.values).find(
    (point) => point.correctedRevision,
  )?.correctedRevision;
  const summary = slotValueSummary(group, slot);
  return revision ? summary + " · retificado (v" + revision + ")" : summary;
}
function slotValueSummary(group: TrendChartGroup, slot: TrendSlot): string {
  if (group.pairedRange) {
    const pas = slot.values["PAS"]?.value;
    const pad = slot.values["PAD"]?.value;
    if (pas !== undefined && pad !== undefined) {
      return `${formatTrendNumber(pas)}/${formatTrendNumber(pad)} ${group.unit}`;
    }
  }
  return group.series
    .flatMap((series) => {
      const point = slot.values[series.id];
      if (!point) return [];
      const formatted = labValueLabel(point.value, series.unit);
      return group.series.length > 1 ? [`${series.label}: ${formatted}`] : [formatted];
    })
    .join(" · ");
}

export function formatSlotOptionLabel(
  group: TrendChartGroup,
  slot: TrendSlot,
  encounters?: ReadonlyMap<string, TrendEncounterSummary>,
): string {
  const dateLabel = labCollectionDateLabel(slot.date);
  const valueLabel = formatSlotValueSummary(group, slot);
  const encounter = slot.consultationId ? encounters?.get(slot.consultationId) : undefined;
  return encounter
    ? `${dateLabel} · ${valueLabel} · ${encounter.label}`
    : `${dateLabel} · ${valueLabel}`;
}

export function computeTrendComparison(
  group: TrendChartGroup,
  from: TrendSlot | undefined,
  to: TrendSlot | undefined,
): TrendComparison | null {
  if (!from || !to) return null;
  if (
    from.day === to.day &&
    (isDateOnly(from.date) || isDateOnly(to.date) || Date.parse(from.date) === Date.parse(to.date))
  )
    return null;
  const entries: TrendDelta[] = [];
  for (const series of group.series) {
    const first = from.values[series.id];
    const second = to.values[series.id];
    if (!first || !second) continue;
    const delta = Number((second.value - first.value).toPrecision(12));
    const percent =
      first.value > 0
        ? Number((((second.value - first.value) / first.value) * 100).toPrecision(4))
        : null;
    entries.push({
      seriesId: series.id,
      label: series.label,
      unit: series.unit,
      from: first.value,
      to: second.value,
      delta,
      percent,
    });
  }
  if (!entries.length) return null;
  const daysApart = Math.round((trendDayTime(to.day) - trendDayTime(from.day)) / 86_400_000);
  return { fromDate: from.date, toDate: to.date, daysApart, entries };
}

export function computeYDomain(
  series: readonly TrendSeries[],
  visibleIds: ReadonlySet<string>,
  bands: readonly TrendReferenceBand[],
): { readonly low: number; readonly high: number; readonly ticks: readonly number[] } {
  const values: number[] = [];
  for (const item of series) {
    if (!visibleIds.has(item.id)) continue;
    for (const point of item.points) values.push(point.value);
  }
  if (!values.length) return { low: 0, high: 1, ticks: [1, 0.5, 0] };
  let min = Math.min(...values);
  let max = Math.max(...values);
  for (const band of bands) {
    if (band.low !== null) min = Math.min(min, band.low);
    if (band.high !== null) max = Math.max(max, band.high);
  }
  const span = max - min;
  const padding = span === 0 ? Math.max(Math.abs(min) * 0.08, 0.5) : span * 0.12;
  const rawLow = min >= 0 && min - padding < 0 ? 0 : min - padding;
  const rawHigh = max + padding;
  // Snap the domain to a 1/2/5 step so axis labels are round numbers
  // (120, 100, 80…) instead of padded fractions (163,04).
  const roughStep = (rawHigh - rawLow) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const step =
    [1, 2, 2.5, 5, 10]
      .map((factor) => factor * magnitude)
      .find((candidate) => candidate >= roughStep) ?? 10 * magnitude;
  const low = Math.floor(rawLow / step) * step;
  const high = Math.ceil(rawHigh / step) * step;
  const ticks: number[] = [];
  for (let tick = high; tick >= low - step / 2; tick -= step) {
    ticks.push(Math.round(tick / step) * step);
  }
  return { low, high, ticks };
}

export function buildEncounterLookup(
  consultations: readonly {
    readonly id: string;
    readonly title: string;
    readonly consultationDate: string;
  }[],
): Map<string, TrendEncounterSummary> {
  return new Map(
    consultations.map((item) => [
      item.id,
      {
        id: item.id,
        label:
          item.title.trim() ||
          `Atendimento ${labCollectionDateLabel(item.consultationDate.slice(0, 10))}`,
        date: item.consultationDate,
      },
    ]),
  );
}
