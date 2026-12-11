import { expect, test } from "bun:test";
import { scribeSectionBlocks } from "@pluma/client-runtime/acoustic-review";
import { scoreSummary } from "../src/features/patient-detail/encounter-proposals";

test("Scribe insertion excludes conflicts, current manual values, and empty sections", () => {
  const proposal = {
    sections: {
      Avaliação: "Dor abdominal",
      " Evolução ": "Texto manual já presente",
      Nota: "Texto manual já presente",
      Conduta: "Conduta antiga",
      Antecedentes: "  Seção revisada\nTexto manual já presente\nSegunda linha  ",
      Observações: " ",
    },
    conflicts: [
      {
        field: "avaliacao",
        manualValue: "Dor abdominal",
        competingSource: "audio_transcript" as const,
        competingValue: "Dor lombar",
        resolution: "kept_manual" as const,
        evidence: { sourceKind: "audio_transcript" as const, sourceId: "turn-1" },
      },
    ],
  };
  const manual = { evolução: "Texto manual já presente", conduta: "Conduta atual" };
  expect(scribeSectionBlocks(proposal, manual)).toEqual([
    { title: "Antecedentes", paragraphs: ["Seção revisada", "Segunda linha"] },
  ]);
});

test("formats the accepted score without calculating or changing its result", () => {
  expect(
    scoreSummary({
      calculatorName: "Escore de teste",
      scoreDisplay: "4 pontos",
      category: "Categoria de teste",
      interpretation: "Interpretação retornada pelo calculador.",
    }),
  ).toBe(
    "Escore de teste: 4 pontos · Categoria de teste. Interpretação retornada pelo calculador.",
  );
});
