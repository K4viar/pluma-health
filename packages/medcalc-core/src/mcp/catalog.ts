import type { LeanCatalogResponse, LeanCalculatorCatalogEntry } from "../lean/index";

export const calculatorToolName = (id: string) => id.replaceAll("-", "_");

export function buildMcpToolDescriptors(catalog: LeanCatalogResponse) {
  return catalog.calculators.map((calc) => ({
    name: calculatorToolName(calc.id),
    title: calc.name,
    description:
      calculatorPurpose(calc) +
      ` (versão clínica ${calc.clinicalVersion}; execução determinística em Lean 4).`,
    calculatorId: calc.id,
    clinicalVersion: calc.clinicalVersion,
    category: calc.category,
    inputSchema: { ...calc.inputSchema, type: "object" },
    resultSchema: calc.resultSchema,
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
  }));
}

export function buildMcpToolsResponse(catalog: LeanCatalogResponse, apiVersion: string) {
  return {
    apiVersion,
    engineVersion: catalog.engineVersion,
    protocolCompatibility: "mcp-tool-schema-v1",
    tools: buildMcpToolDescriptors(catalog),
  };
}

// Lean's evidence catalog already documents every instrument. Reuse the
// reviewed metadata (including variants) instead of inventing routing rules.
export function calculatorPurpose(calc: LeanCalculatorCatalogEntry) {
  const docs = calc.evidence?.publicDocs ?? [];
  return [
    calc.description,
    ...docs.map((doc) =>
      [
        doc.method,
        "População: " + doc.population,
        "Entradas: " +
          doc.inputs.map((input) => [input.label, input.unit].filter(Boolean).join(" ")).join("; "),
        "Limitações: " + doc.limitations,
      ].join(". "),
    ),
  ].join("\n");
}

const firstSentence = (text: string) => text.split(/(?<=[.!?])\s+/u)[0] ?? text;

// Routing asks whether an instrument is useful, not how to calculate it.
// Keep the full descriptions for MCP discovery; avoid embedding formulae or
// lengthy evidence limitations in each decision question.
export function calculatorRoutingPurpose(calc: LeanCalculatorCatalogEntry) {
  const docs = calc.evidence?.publicDocs ?? [];
  return [
    calc.description,
    ...docs.map((doc) => [firstSentence(doc.method), firstSentence(doc.population)].join(" ")),
  ].join(" ");
}
