import { Option, Schema } from "effect";
import type { ClinicalInterpretation } from "@pluma/medcalc-core/shared/clinical/result";

export interface ResultMetric {
  id: string;
  label: string;
  value: string | number;
  displayValue?: string | undefined;
  unit?: string | undefined;
  detail?: string | undefined;
}

export interface ResultSection {
  id: string;
  title: string;
  metrics: readonly ResultMetric[];
  notes: readonly string[];
}

interface ResultLayout {
  metrics: readonly ResultMetric[];
  sections: readonly ResultSection[];
}

export interface ResultPresentation extends ResultLayout {
  interpretation: ClinicalInterpretation | null;
}

export type ResultPresenter = (value: unknown) => ResultPresentation | null;

export function validatedPresenter<T extends { interpretation: ClinicalInterpretation | null }>(
  schema: Schema.Decoder<T>,
  present: (value: T) => ResultLayout,
): ResultPresenter {
  return (value) => {
    const parsed = Schema.decodeUnknownOption(schema)(value);
    return Option.isSome(parsed)
      ? { ...present(parsed.value), interpretation: parsed.value.interpretation }
      : null;
  };
}

export function metric(
  id: string,
  label: string,
  value: string | number | null | undefined,
  unit?: string,
  detail?: string,
): ResultMetric {
  return {
    id,
    label,
    value: value ?? "Não calculado",
    unit: value == null ? undefined : unit === "pontos" ? pointUnit(value) : unit,
    detail,
  };
}

export function formattedMetric(
  id: string,
  label: string,
  value: number | null | undefined,
  displayValue: string | undefined,
  unit?: string,
  detail?: string,
): ResultMetric {
  return {
    ...metric(id, label, value, unit, detail),
    displayValue: value == null ? undefined : displayValue?.replace(".", ","),
  };
}

function pointUnit(value: string | number): string {
  return value === 1 ? "ponto" : "pontos";
}

export function section(
  id: string,
  title: string,
  metrics: readonly ResultMetric[] = [],
  notes: readonly (string | null | undefined)[] = [],
): ResultSection {
  return { id, title, metrics, notes: notes.filter((note): note is string => Boolean(note)) };
}

export function points(
  values: Readonly<Record<string, number | null>>,
  labels: Readonly<Record<string, string>>,
): ResultMetric[] {
  return Object.entries(labels).map(([id, label]) => metric(id, label, values[id], "pontos"));
}

export function finding(value: boolean | null): string {
  return value === null ? "Não avaliado" : value ? "Presente" : "Ausente";
}

export function score(
  id: string,
  label: string,
  value: number | null,
  detail?: string,
): ResultMetric {
  return metric(
    id,
    label,
    value === null ? "Incompleto" : value,
    value === null ? undefined : "pontos",
    detail,
  );
}

export function labelledItems(
  items:
    | readonly {
        label: string;
        value: string | number;
        unit?: string | undefined;
        points?: number | undefined;
      }[]
    | undefined,
): ResultMetric[] {
  return (items ?? []).map((item, index) =>
    metric(
      String(index),
      item.label,
      item.value,
      item.unit,
      item.points === undefined ? undefined : String(item.points) + " " + pointUnit(item.points),
    ),
  );
}
