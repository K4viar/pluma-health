import { describe, expect, it } from "bun:test";
import {
  formatClinicalResultCopy,
  formatSimpleResultCopy,
  formatSimpleResultShortCopy,
} from "@pluma/medcalc-presentation";
import { fixtures as pamFixtures } from "@pluma/medcalc-core/apps/cardiovascular/pressao-arterial-media-pam/fixtures";
import { fixtures as newsFixtures } from "@pluma/medcalc-core/apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/fixtures";
import { fixtures as opioidFixtures } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/fixtures";

const identity = {
  name: "Instrumento da fixture",
  version: "1.2.3",
  references: ["Referência do instrumento sob teste"],
};

describe("clinical result copy contracts", () => {
  it("preserves full context, units, zero/negative answers, warnings and references without recalculating", () => {
    const pam = pamFixtures[0]!.expected;
    const pamText = formatSimpleResultCopy(identity, pam, [
      { label: "Pressão sistólica", value: "120", unit: "mmHg" },
      { label: "Pressão diastólica", value: "80", unit: "mmHg" },
    ]);
    expect(pamText).toContain("Instrumento da fixture — versão 1.2.3");
    expect(pamText).toContain("PAM estimada: 93 mmHg");
    expect(pamText).toContain("Referência do instrumento sob teste");
    for (const warning of pam.interpretation.warnings) expect(pamText).toContain(warning.message);

    const news = newsFixtures[0]!.expected;
    const newsText = formatSimpleResultCopy(identity, news, [
      { label: "Gestação atual", value: "Não" },
      { label: "Valor zero informado", value: "0" },
    ]);
    expect(newsText).toContain("Gestação atual: Não");
    expect(newsText).toContain("Valor zero informado: 0");
    for (const warning of news.interpretation.warnings) expect(newsText).toContain(warning.message);

    const clinicalText = formatClinicalResultCopy({
      name: "Instrumento em revisão",
      version: "1.2.3",
      results: [{ label: "Valor validado", value: "1.23456789", unit: "mg/dL" }],
      inputs: [{ label: "Critério confirmado", value: "Não" }],
      interpretation: pam.interpretation,
      references: ["Fonte primária"],
    });
    expect(clinicalText).toContain("Valor validado: 1.23456789 mg/dL");
    expect(clinicalText).toContain("Fonte primária");

    const minimal = formatClinicalResultCopy({
      name: "Instrumento",
      version: "1",
      results: [{ label: "Avaliação", value: "Não testável" }],
      inputs: [],
      references: [],
    });
    expect(minimal).not.toContain("Entradas utilizadas:");
    expect(minimal).not.toContain("Referências:");
  });

  it("formats concise chart summaries prioritizing danger warnings and omitting zero-point noise", () => {
    const newsShort = formatSimpleResultShortCopy(identity, newsFixtures[0]!.expected, []);
    expect(newsShort.split("\n").length).toBeLessThanOrEqual(3);
    expect(newsShort).toContain("NEWS2 20 pontos");
    expect(newsShort).toContain("Atenção:");
    expect(newsShort).not.toContain("Referências:");

    const opioidShort = formatSimpleResultShortCopy(identity, opioidFixtures[0]!.expected, [
      { label: "Dose informada", value: "20", unit: "mg/dia" },
    ]);
    expect(opioidShort).toContain("30 MME/dia");
    expect(opioidShort).toContain("Alerta:");

    const lowRiskShort = formatSimpleResultShortCopy(
      identity,
      {
        title: "Escore",
        value: 0,
        unit: "pontos",
        tone: "success",
        breakdown: [{ label: "Critério A", value: "Não", points: 0 }],
        interpretation: {
          severity: "none",
          summary: "Baixo risco.",
          recommendationLevel: "none",
          recommendations: [],
          warnings: [{ level: "info", message: "Aviso informativo apenas." }],
        },
      },
      [],
    );
    expect(lowRiskShort.split("\n")).toHaveLength(1);
    expect(lowRiskShort).not.toContain("Aviso informativo apenas.");
  });
});
