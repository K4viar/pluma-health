import { Option, Schema } from "effect";
import { simpleCalculatorResultSchema } from "@pluma/medcalc-core/shared/clinical/simpleCalculator";
import { formatClinicalResultCopy } from "./clinicalResultCopy";
import { presentInstrumentResult, type ResultMetric } from "./resultPresentation";
import { formatSimpleResultCopy } from "./simpleResultCopy";
import type { CalculatorInputReviewItem } from "./resultReview";

interface ResultCopyInput {
  id: string;
  name: string;
  version: string;
  value: unknown;
  inputs: readonly CalculatorInputReviewItem[];
  references: readonly string[];
}

function copyMetric(item: ResultMetric, section?: string): CalculatorInputReviewItem {
  const value = item.displayValue ?? item.value;
  const text = typeof value === "number" ? String(value).replace(".", ",") : value;
  return {
    label: section ? section + " · " + item.label : item.label,
    value: text + (item.unit ? " " + item.unit : "") + (item.detail ? " — " + item.detail : ""),
  };
}

export function formatInstrumentResultCopy(input: ResultCopyInput): string | null {
  const presentation = presentInstrumentResult(input.id, input.value);
  if (!presentation) {
    const simple = Schema.decodeUnknownOption(simpleCalculatorResultSchema)(input.value);
    return Option.isSome(simple)
      ? formatSimpleResultCopy(
          { ...input, references: [...input.references] },
          simple.value,
          input.inputs,
        )
      : null;
  }
  return formatClinicalResultCopy({
    name: input.name,
    version: input.version,
    results: [
      ...presentation.metrics.map((item) => copyMetric(item)),
      ...presentation.sections.flatMap((section) => [
        ...section.metrics.map((item) => copyMetric(item, section.title)),
        ...section.notes.map((value) => ({ label: section.title, value })),
      ]),
    ],
    inputs: input.inputs,
    ...(presentation.interpretation ? { interpretation: presentation.interpretation } : {}),
    references: input.references,
  });
}
