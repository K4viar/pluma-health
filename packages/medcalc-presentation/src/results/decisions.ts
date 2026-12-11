import { traumaImagingRulesResultSchema } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/schema";
import { vteDiagnosticResultSchema } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/schema";
import { metric, score, section, validatedPresenter } from "./model";

const traumaModeLabels = {
  "canadian-ct-head": "Canadian CT Head",
  "canadian-c-spine": "Canadian C-Spine",
  "nexus-c-spine": "NEXUS C-Spine",
  "ottawa-ankle": "Ottawa · tornozelo e pé",
  "ottawa-knee": "Ottawa · joelho",
};

const traumaRecommendationLabels = {
  image: "Imagem indicada pela regra",
  "no-image": "Imagem não indicada pela regra",
  "not-applicable": "Regra não aplicável",
};

const probabilityLabels = {
  low: "Baixa",
  moderate: "Moderada",
  intermediate: "Intermediária",
  high: "Alta",
};

const peProbabilityLabels = {
  "pe-unlikely": "TEP improvável",
  "pe-likely": "TEP provável",
};

const dvtProbabilityLabels = {
  "dvt-unlikely": "TVP improvável",
  "dvt-likely": "TVP provável",
};

const dimerUnits = {
  "feu-ng-ml": "ng/mL FEU",
  "ddu-ng-ml": "ng/mL DDU",
};

export const presentTrauma = validatedPresenter(traumaImagingRulesResultSchema, (result) => ({
  metrics: [
    metric(
      "recommendation",
      traumaModeLabels[result.mode],
      traumaRecommendationLabels[result.recommendation],
    ),
  ],
  sections: [
    section("triggered", "Critérios acionados", [], result.triggeredCriteria),
    section("inapplicability", "Motivos de não aplicabilidade", [], result.inapplicabilityReasons),
    section("limitations", "Limites de aplicação", [], result.limitations),
  ],
}));

export const presentVte = validatedPresenter(vteDiagnosticResultSchema, (result) => {
  if (result.mode === "wells-pe" || result.mode === "wells-dvt")
    return {
      metrics: [
        score("score", result.mode === "wells-pe" ? "Wells · TEP" : "Wells · TVP", result.score),
      ],
      sections: [
        section("probability", "Probabilidade clínica", [
          metric(
            "twoLevels",
            "Modelo em dois níveis",
            result.mode === "wells-pe"
              ? peProbabilityLabels[result.simplifiedProbability]
              : dvtProbabilityLabels[result.probability],
          ),
          metric(
            "threeLevels",
            "Modelo em três níveis",
            probabilityLabels[result.threeTierProbability],
          ),
        ]),
      ],
    };
  if (result.mode === "perc")
    return {
      metrics: [
        metric(
          "perc",
          "PERC",
          result.isApplicable
            ? result.isPercNegative
              ? "Negativo"
              : "Não negativo"
            : "Não aplicável",
        ),
      ],
      sections: [
        section("criteria", "Critérios", [
          metric("negative", "Critérios negativos", result.criteriaNegativeCount, "de 8"),
        ]),
        section("failed", "Critérios não atendidos", [], result.failedCriteria),
      ],
    };
  return {
    metrics: [
      metric("dimer", "D-dímero", result.dDimer, dimerUnits[result.dDimerUnit]),
      metric(
        "threshold",
        result.mode === "years" ? "Limiar YEARS" : "Limiar ajustado por idade",
        result.isApplicable ? result.threshold : null,
        dimerUnits[result.dDimerUnit],
      ),
    ],
    sections: [
      section("context", "Aplicabilidade e comparação", [
        metric("pretest", "Probabilidade pré-teste", probabilityLabels[result.pretestProbability]),
        metric("applicability", "Estratégia aplicável", result.isApplicable ? "Sim" : "Não"),
        metric(
          "comparison",
          "Resultado em relação ao limiar",
          result.isBelowThreshold === null
            ? "Não avaliado"
            : result.isBelowThreshold
              ? "Abaixo do limiar"
              : "Igual ou acima do limiar",
        ),
        ...(result.mode === "years"
          ? [metric("years", "Critérios YEARS presentes", result.yearsCriteriaCount)]
          : []),
      ]),
      ...(result.mode === "years"
        ? [section("triggered", "Critérios YEARS acionados", [], result.triggeredCriteria)]
        : []),
    ],
  };
});
