import type { ClinicalFixture } from "../../../../../shared/clinical/index";

import type { Curb65Input, Curb65Result } from "./schema";

export const fixtures: ClinicalFixture<Curb65Input, Omit<Curb65Result, "scoreBands">>[] = [
  {
    id: "curb-low",
    label: "CURB baixo",
    description: "Baixo risco pelo CURB-65.",
    input: {
      mode: "curb-65",
      confusion: false,
      respiratoryRate: 18,
      systolicBloodPressure: 120,
      diastolicBloodPressure: 80,
      ageYears: 40,
      urea: { value: 5, unit: "mmol-l" },
    },
    expected: {
      mode: "curb-65",
      score: 0,
      criteria: {
        confusion: false,
        urea: false,
        respiratoryRate: false,
        bloodPressure: false,
        age65: false,
      },
      ureaEvaluated: true,
      interpretation: {
        severity: "low",
        summary: "0–1: baixo risco",
        recommendationLevel: "none",
        recommendations: [
          "CURB-65 0–1 pode apoiar alta com seguimento liderado pela atenção primária e orientações de sinais de alarme e retorno se não houver hipóxia, instabilidade ou outros fatores de gravidade.",
        ],
        warnings: [
          {
            level: "caution",
            message:
              "Versão Lim/NICE NG250: ureia >7 mmol/L (aprox. 42 mg/dL), FR ≥30 e PAD ≤60. A SBPT 2018 publica >50 mg/dL, >30 e <60, respectivamente; não misture os critérios entre versões.",
          },
          {
            level: "info",
            message:
              "O escore estratifica mortalidade em 30 dias; não mede oxigenação nem necessidade de suporte ventilatório/vasopressor e não substitui julgamento clínico.",
          },
        ],
      },
    },
  },
  {
    id: "curb-high",
    label: "CURB alto",
    description: "Alto risco pelo CURB-65.",
    input: {
      mode: "curb-65",
      confusion: true,
      respiratoryRate: 30,
      systolicBloodPressure: 89,
      diastolicBloodPressure: 60,
      ageYears: 65,
      urea: { value: 7.1, unit: "mmol-l" },
    },
    expected: {
      mode: "curb-65",
      score: 5,
      criteria: {
        confusion: true,
        urea: true,
        respiratoryRate: true,
        bloodPressure: true,
        age65: true,
      },
      ureaEvaluated: true,
      interpretation: {
        severity: "high",
        summary: "≥3: alto risco",
        recommendationLevel: "urgent",
        recommendations: [
          "CURB-65 ≥3: considere internação e encaminhamento à terapia intensiva quando apropriado; reavalie hipóxia, sepse e necessidade de suporte de órgãos.",
        ],
        warnings: [
          {
            level: "caution",
            message:
              "Versão Lim/NICE NG250: ureia >7 mmol/L (aprox. 42 mg/dL), FR ≥30 e PAD ≤60. A SBPT 2018 publica >50 mg/dL, >30 e <60, respectivamente; não misture os critérios entre versões.",
          },
          {
            level: "info",
            message:
              "O escore estratifica mortalidade em 30 dias; não mede oxigenação nem necessidade de suporte ventilatório/vasopressor e não substitui julgamento clínico.",
          },
        ],
      },
    },
  },
  {
    id: "crb-low",
    label: "CRB baixo",
    description: "Baixo risco pelo CRB-65.",
    input: {
      mode: "crb-65",
      confusion: false,
      respiratoryRate: 18,
      systolicBloodPressure: 120,
      diastolicBloodPressure: 80,
      ageYears: 40,
    },
    expected: {
      mode: "crb-65",
      score: 0,
      criteria: {
        confusion: false,
        urea: null,
        respiratoryRate: false,
        bloodPressure: false,
        age65: false,
      },
      ureaEvaluated: false,
      interpretation: {
        severity: "low",
        summary: "0: baixo risco no escore",
        recommendationLevel: "none",
        recommendations: [
          "CRB-65 0 pode apoiar cuidado liderado pela atenção primária, com orientações claras de sinais de alarme e retorno, se não houver fator clínico de maior gravidade.",
        ],
        warnings: [
          {
            level: "caution",
            message:
              "Versão Lim/NICE NG250: ureia >7 mmol/L (aprox. 42 mg/dL), FR ≥30 e PAD ≤60. A SBPT 2018 publica >50 mg/dL, >30 e <60, respectivamente; não misture os critérios entre versões.",
          },
          {
            level: "info",
            message:
              "O escore estratifica mortalidade em 30 dias; não mede oxigenação nem necessidade de suporte ventilatório/vasopressor e não substitui julgamento clínico.",
          },
        ],
      },
    },
  },
  {
    id: "crb-high",
    label: "CRB alto",
    description: "Alto risco pelo CRB-65.",
    input: {
      mode: "crb-65",
      confusion: true,
      respiratoryRate: 30,
      systolicBloodPressure: 89,
      diastolicBloodPressure: 60,
      ageYears: 65,
    },
    expected: {
      mode: "crb-65",
      score: 4,
      criteria: {
        confusion: true,
        urea: null,
        respiratoryRate: true,
        bloodPressure: true,
        age65: true,
      },
      ureaEvaluated: false,
      interpretation: {
        severity: "high",
        summary: "3–4: alto risco",
        recommendationLevel: "urgent",
        recommendations: [
          "Alto risco; apoia avaliação hospitalar urgente e revisão de gravidade conforme contexto.",
        ],
        warnings: [
          {
            level: "caution",
            message:
              "Versão Lim/NICE NG250: ureia >7 mmol/L (aprox. 42 mg/dL), FR ≥30 e PAD ≤60. A SBPT 2018 publica >50 mg/dL, >30 e <60, respectivamente; não misture os critérios entre versões.",
          },
          {
            level: "info",
            message:
              "O escore estratifica mortalidade em 30 dias; não mede oxigenação nem necessidade de suporte ventilatório/vasopressor e não substitui julgamento clínico.",
          },
        ],
      },
    },
  },
];
