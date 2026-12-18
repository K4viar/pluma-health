import type { CalculatorMetadata } from "@pluma/medcalc-core/registry/contracts";
import type { ClinicalWarning } from "@pluma/medcalc-core/shared/clinical/result";
import type { SimpleCalculatorResult } from "@pluma/medcalc-core/shared/clinical/simpleCalculator";
import type { CalculatorInputReviewItem } from "./resultReview";

export function formatReviewedValue(value: CalculatorInputReviewItem["value"]): string {
  return typeof value === "number" ? String(value).replace(".", ",") : value;
}

function selectPriorityWarningHeadline(warnings: readonly ClinicalWarning[]): string | null {
  const dangerMessages = warnings
    .filter((warning) => warning.level === "danger")
    .map((warning) => warning.message);
  if (dangerMessages.length) return `Alerta: ${dangerMessages.join(" ")}`;
  const caution = warnings.find((warning) => warning.level === "caution");
  return caution ? `Atenção: ${caution.message}` : null;
}

export function formatSimpleResultShortCopy(
  identity: Pick<CalculatorMetadata, "name" | "version">,
  result: SimpleCalculatorResult,
  inputs: readonly CalculatorInputReviewItem[] = [],
): string {
  const primaryValue = `${formatReviewedValue(result.value)}${result.unit ? ` ${result.unit}` : ""}`;
  const headerParts = [`${identity.name} (v${identity.version}): ${result.title} ${primaryValue}`];
  if (result.interpretation.summary) headerParts.push(result.interpretation.summary);
  const lines = [headerParts.join(" — ")];

  if (result.breakdown?.length) {
    const hasPoints = result.breakdown.some((item) => item.points !== undefined);
    const selectedItems = hasPoints
      ? result.breakdown.filter((item) => item.points !== undefined && item.points !== 0)
      : result.breakdown;
    const components = selectedItems
      .map(({ label, value, unit, points }) => {
        const contribution = points === undefined ? "" : ` (${points > 0 ? "+" : ""}${points})`;
        return `${label}: ${formatReviewedValue(value)}${unit ? ` ${unit}` : ""}${contribution}`;
      })
      .join("; ");
    if (components && (hasPoints || components.length <= 240))
      lines.push(`Componentes: ${components}`);
  } else if (inputs.length > 0 && inputs.length <= 4) {
    const formattedInputs = inputs.map(
      (item) =>
        `${item.label}: ${formatReviewedValue(item.value)}${item.unit ? ` ${item.unit}` : ""}`,
    );
    lines.push(`Entradas: ${formattedInputs.join("; ")}`);
  }

  const warningHeadline = selectPriorityWarningHeadline(result.interpretation.warnings);
  if (warningHeadline) lines.push(warningHeadline);

  return lines.join("\n");
}

const itemText = (item: { label: string; value: string | number; unit?: string | undefined }) =>
  `${item.label}: ${formatReviewedValue(item.value)}${item.unit ? ` ${item.unit}` : ""}`;

export function formatSimpleResultCopy(
  identity: Pick<CalculatorMetadata, "name" | "version" | "references">,
  result: SimpleCalculatorResult,
  inputs: readonly CalculatorInputReviewItem[],
): string {
  const blocks = [
    `${identity.name} — versão ${identity.version}`,
    `${result.title}: ${formatReviewedValue(result.value)}${result.unit ? ` ${result.unit}` : ""}`,
  ];
  if (inputs.length)
    blocks.push(
      `Entradas utilizadas:\n${inputs.map((item) => itemText({ ...item, value: formatReviewedValue(item.value) })).join("\n")}`,
    );
  if (result.metrics?.length)
    blocks.push(`Detalhes do resultado:\n${result.metrics.map(itemText).join("\n")}`);
  if (result.breakdown?.length)
    blocks.push(
      `Componentes:\n${result.breakdown.map((item) => `${itemText(item)}${item.points !== undefined ? ` — ${item.points} pontos` : ""}`).join("\n")}`,
    );
  if (result.interpretation.summary)
    blocks.push(`Interpretação:\n${result.interpretation.summary}`);
  if (result.interpretation.recommendations.length)
    blocks.push(`Orientações exibidas:\n${result.interpretation.recommendations.join("\n")}`);
  if (result.interpretation.warnings.length)
    blocks.push(
      `Avisos e limitações:\n${result.interpretation.warnings.map((warning) => warning.message).join("\n")}`,
    );
  if (identity.references.length) blocks.push(`Referências:\n${identity.references.join("\n")}`);
  return blocks.join("\n\n");
}
