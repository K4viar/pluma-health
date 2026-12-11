import type { ClinicalInterpretation } from "@pluma/medcalc-core/shared/clinical/result";
import type { CalculatorInputReviewItem } from "./resultReview";

export interface ClinicalResultCopyInput {
  name: string;
  version: string;
  results: readonly CalculatorInputReviewItem[];
  inputs: readonly CalculatorInputReviewItem[];
  interpretation?: ClinicalInterpretation;
  references?: readonly string[];
}

const row = ({ label, value, unit }: CalculatorInputReviewItem) =>
  `${label}: ${value}${unit ? ` ${unit}` : ""}`;

export function formatClinicalResultCopy({
  name,
  version,
  results,
  inputs,
  interpretation,
  references,
}: ClinicalResultCopyInput): string {
  const blocks = [`${name} — versão ${version}`];
  if (results.length) blocks.push(results.map(row).join("\n"));
  if (inputs.length) blocks.push(`Entradas utilizadas:\n${inputs.map(row).join("\n")}`);
  if (interpretation?.summary) blocks.push(`Interpretação:\n${interpretation.summary}`);
  if (interpretation?.recommendations.length)
    blocks.push(`Orientações exibidas:\n${interpretation.recommendations.join("\n")}`);
  if (interpretation?.warnings.length)
    blocks.push(
      `Avisos e limitações:\n${interpretation.warnings.map((warning) => warning.message).join("\n")}`,
    );
  if (references?.length) blocks.push(`Referências:\n${references.join("\n")}`);
  return blocks.join("\n\n");
}
