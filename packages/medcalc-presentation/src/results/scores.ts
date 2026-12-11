import { apgarResultSchema } from "@pluma/medcalc-core/apps/neonatal-pediatrics/apgar-score/schema";
import { bishopResultSchema } from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/schema";
import { gcsResultSchema } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/gcs/schema";
import { pediatricGcsResultSchema } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/schema";
import { nihssResultSchema } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/schema";
import { chadsVascResultSchema } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";
import { hasBledResultSchema } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/schema";
import { heartScoreResultSchema } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";
import { curb65ResultSchema } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/schema";
import { pneumoniaDispositionResultSchema } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/schema";
import { rockallResultSchema } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/schema";
import { upperGiBleedResultSchema } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/schema";
import { sofaResultSchema } from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";
import { COMPONENTS } from "../instruments/apgar-score";
import { COMPONENT_LABELS } from "../instruments/bishop-score";
import { FACTOR_LABELS, HISTORICAL_CONTEXT_NOTE } from "../instruments/chads-vasc";
import { GCS_GROUPS } from "../instruments/gcs";
import { SCORE_GROUPS } from "../instruments/heart-score";
import { NIHSS_SECTIONS } from "../instruments/nihss";
import {
  finding,
  labelledItems,
  metric,
  points,
  score,
  section,
  validatedPresenter,
} from "./model";

const nihssLabels = new Map<string, string>(
  NIHSS_SECTIONS.flatMap(({ items }) => items.map(({ id, label }) => [id, label] as const)),
);

const pneumoniaLabels = {
  demographics: "Idade e sexo",
  nursingHome: "Instituição de longa permanência",
  neoplasticDisease: "Neoplasia",
  liverDisease: "Doença hepática",
  congestiveHeartFailure: "Insuficiência cardíaca",
  cerebrovascularDisease: "Doença cerebrovascular",
  renalDisease: "Doença renal",
  alteredMentalStatus: "Alteração do estado mental",
  respiratoryRate: "Frequência respiratória",
  systolicBloodPressure: "Pressão arterial sistólica",
  temperature: "Temperatura",
  pulse: "Pulso",
  arterialPh: "pH arterial",
  bun: "BUN",
  sodium: "Sódio",
  glucose: "Glicose",
  hematocrit: "Hematócrito",
  oxygenation: "Oxigenação",
  pleuralEffusion: "Derrame pleural",
};

const dispositionLabels = {
  outpatient: "Ambulatorial",
  observation: "Observação",
  inpatient: "Internação",
};

const upperGiLabels = {
  bun: "Ureia",
  hemoglobin: "Hemoglobina",
  systolicBloodPressure: "Pressão arterial sistólica",
  pulse: "Pulso",
  melena: "Melena",
  syncope: "Síncope",
  hepaticDisease: "Doença hepática",
  cardiacFailure: "Insuficiência cardíaca",
};

const sofaSystems = [
  ["respiratory", "Respiratório"],
  ["coagulation", "Coagulação"],
  ["hepatic", "Hepático"],
  ["cardiovascular", "Cardiovascular"],
  ["neurologic", "Neurológico"],
  ["renal", "Renal"],
] as const;

const qsofaCriteria = [
  ["alteredMentalStatus", "Alteração do estado mental"],
  ["respiratoryRateGte22", "Frequência respiratória ≥ 22 irpm"],
  ["systolicBloodPressureLte100", "Pressão sistólica ≤ 100 mmHg"],
] as const;

export const presentApgar = validatedPresenter(apgarResultSchema, (result) => ({
  metrics: [score("total", "Apgar", result.totalScore, String(result.timeMinute) + "º minuto")],
  sections: [
    section(
      "components",
      "Componentes",
      COMPONENTS.map(({ key, title, options }) =>
        metric(
          key,
          title,
          result.components[key],
          "pontos",
          options.find(({ value }) => value === result.components[key])?.label,
        ),
      ),
    ),
  ],
}));

export const presentBishop = validatedPresenter(bishopResultSchema, (result) => ({
  metrics: [score("total", "Bishop", result.totalScore)],
  sections: [section("components", "Componentes", points(result.components, COMPONENT_LABELS))],
}));

export const presentGcs = validatedPresenter(gcsResultSchema, (result) => ({
  metrics: [score("total", "Escala de Coma de Glasgow", result.totalScore, result.notation)],
  sections: [
    section(
      "components",
      "Respostas avaliadas",
      GCS_GROUPS.map(({ field, title }) => {
        const component = result.components[field];
        return metric(
          field,
          title,
          component.score ?? "Não testável",
          component.score === null ? undefined : "pontos",
          component.label + " · " + component.notation,
        );
      }),
    ),
  ],
}));

export const presentPediatricGcs = validatedPresenter(pediatricGcsResultSchema, (result) => ({
  metrics: [score("total", "Glasgow pediátrico", result.score, result.notation)],
  sections: [
    section("metrics", "Avaliação", labelledItems(result.metrics)),
    section("components", "Respostas avaliadas", labelledItems(result.breakdown)),
  ],
}));

export const presentNihss = validatedPresenter(nihssResultSchema, (result) => ({
  metrics: [score("total", "NIHSS", result.totalScore, result.severity)],
  sections: [
    section(
      "untestable",
      "Itens não testáveis",
      [],
      result.untestableItems.map((id) => nihssLabels.get(id) ?? id),
    ),
    section("guidance", "Orientações da avaliação", [], result.guidanceNotes),
  ],
}));

export const presentChadsVasc = validatedPresenter(chadsVascResultSchema, (result) => ({
  metrics: [score("va", "CHA₂DS₂-VA", result.cha2ds2VaScore)],
  sections: [
    section(
      "historical",
      "Risco anual — coorte histórica",
      [
        score("vasc", "VASc histórico", result.score),
        metric("stroke", "AVC isquêmico", result.strokeRisk, "%"),
        metric("thromboembolism", "AVC / AIT / embolia", result.thromboembolismRisk, "%"),
      ],
      [HISTORICAL_CONTEXT_NOTE],
    ),
    section(
      "active",
      "Fatores positivos no CHA₂DS₂-VA",
      [],
      result.cha2ds2VaActiveFactorKeys.map((key) => FACTOR_LABELS[key] ?? key),
    ),
    section("components", "Componentes do VASc histórico", points(result.breakdown, FACTOR_LABELS)),
  ],
}));

export const presentHasBled = validatedPresenter(hasBledResultSchema, (result) => ({
  metrics: [
    score("score", "HAS-BLED", result.score),
    metric("bleedingRisk", "Risco anual estimado", result.annualBleedingRisk),
  ],
  sections: [section("factors", "Fatores contribuintes", [], result.contributingFactors)],
}));

export const presentHeart = validatedPresenter(heartScoreResultSchema, (result) => ({
  metrics: [score("score", "HEART", result.score)],
  sections: [
    section(
      "components",
      "Componentes",
      SCORE_GROUPS.map(({ key, subtitle }) =>
        metric(key, subtitle, result.components[key], "pontos"),
      ),
    ),
  ],
}));

export const presentCurb = validatedPresenter(curb65ResultSchema, (result) => ({
  metrics: [score("score", result.mode === "curb-65" ? "CURB-65" : "CRB-65", result.score)],
  sections: [
    section("criteria", "Critérios avaliados", [
      metric("confusion", "Confusão mental", finding(result.criteria.confusion)),
      metric("urea", "Critério de ureia", finding(result.criteria.urea)),
      metric(
        "respiratoryRate",
        "Critério de frequência respiratória",
        finding(result.criteria.respiratoryRate),
      ),
      metric(
        "bloodPressure",
        "Critério de pressão arterial",
        finding(result.criteria.bloodPressure),
      ),
      metric("age", "Idade ≥ 65 anos", finding(result.criteria.age65)),
    ]),
    section(
      "bands",
      "Faixas do instrumento",
      result.scoreBands.map((band) =>
        metric(
          band.key,
          band.label,
          band.min === band.max ? band.min : String(band.min) + "–" + String(band.max),
          "pontos",
        ),
      ),
    ),
  ],
}));

export const presentPneumonia = validatedPresenter(pneumoniaDispositionResultSchema, (result) => ({
  metrics: [
    score("score", "PSI / PORT", result.score),
    metric("class", "Classe de risco", result.riskClass),
    metric("disposition", "Local de cuidado sugerido", dispositionLabels[result.disposition]),
  ],
  sections: [
    section("context", "Contexto do resultado", [
      metric("classI", "Classe I pela regra inicial", result.classIByRule ? "Sim" : "Não"),
      metric("bun", "BUN convertido", result.bunMgDl, "mg/dL"),
    ]),
    section(
      "admission",
      "Motivos que modificam a disposição",
      [],
      result.admissionOverrideReasons.map(() => "Hipoxemia"),
    ),
    section("components", "Componentes do PSI", points(result.components, pneumoniaLabels)),
  ],
}));

export const presentRockall = validatedPresenter(rockallResultSchema, (result) => ({
  metrics: [
    ...(result.phase === "complete"
      ? [metric("complete", "Rockall completo", result.completeScore, "pontos")]
      : []),
    metric("pre", "Rockall pré-endoscópico", result.preEndoscopyScore, "pontos"),
  ],
  sections: [
    section("metrics", "Avaliação", labelledItems(result.metrics)),
    section("components", "Componentes", labelledItems(result.breakdown)),
  ],
}));

export const presentUpperGi = validatedPresenter(upperGiBleedResultSchema, (result) => ({
  metrics: [score("score", "Glasgow-Blatchford", result.score)],
  sections: [
    section("components", "Componentes", points(result.components, upperGiLabels)),
    section("conversion", "Conversão utilizada", [
      metric("urea", "Ureia", result.bunUreaMmolL, "mmol/L"),
    ]),
  ],
}));

export const presentSofa = validatedPresenter(sofaResultSchema, (result) => {
  if (result.mode === "qsofa")
    return {
      metrics: [score("score", "qSOFA", result.score)],
      sections: [
        section(
          "criteria",
          "Critérios avaliados",
          qsofaCriteria.map(([id, label]) => metric(id, label, finding(result.criteria[id]))),
        ),
      ],
    };
  return {
    metrics: [
      score(
        "total",
        "SOFA-1",
        result.totalScore,
        String(result.evaluatedSystems) +
          " de " +
          String(sofaSystems.length) +
          " sistemas avaliados",
      ),
    ],
    sections: [
      section(
        "systems",
        "Pontuação por sistema",
        sofaSystems.map(([id, label]) =>
          metric(
            id,
            label,
            result.systems[id].score ?? "Não avaliado",
            result.systems[id].score === null ? undefined : "pontos",
          ),
        ),
      ),
      section("respiratory", "Detalhes respiratórios", [
        metric("ratio", "Relação PaO₂/FiO₂", result.systems.respiratory.pao2Fio2Ratio),
        metric("fio2", "FiO₂ (fração)", result.systems.respiratory.fio2Fraction),
        metric(
          "support",
          "Suporte respiratório considerado",
          finding(result.systems.respiratory.supportConsidered),
        ),
      ]),
      section(
        "cardiovascular",
        "Critérios cardiovasculares",
        [],
        result.systems.cardiovascular.matchedCriteria,
      ),
      section(
        "renal",
        "Detalhes renais",
        [
          metric(
            "creatinine",
            "Componente creatinina",
            result.systems.renal.creatinineScore,
            "pontos",
          ),
          metric("urine", "Componente diurese", result.systems.renal.urineOutputScore, "pontos"),
        ],
        [result.systems.renal.appliedRule],
      ),
    ],
  };
});
