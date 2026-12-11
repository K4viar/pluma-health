import { randomInt } from "node:crypto";
import type { Consultation } from "@pluma/contracts/consultation";
import assert from "node:assert/strict";
import type { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import type { TriStateField } from "@pluma/contracts/medcalc/extraction";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import { Schema } from "effect";
import { DATASET_CASE_IDS, type DatasetCaseId } from "./dataset";

export type CaptureMode = "mobile" | "desktop";

interface ScenarioLabSeed {
  readonly analyte: string;
  readonly value: number;
  readonly unit: string;
  readonly correction?: {
    readonly value: number;
    readonly reason: string;
  };
}

interface ScenarioVitalSeed {
  readonly bloodPressure?: string;
  readonly heartRateBpm?: number;
  readonly respiratoryRateBpm?: number;
  readonly temperatureC?: number;
  readonly oxygenSaturationPercent?: number;
  readonly weightKg?: number;
  readonly heightCm?: number;
  readonly notes?: string;
}

interface ScenarioSafetySeed {
  readonly category: "problem" | "allergy" | "medication" | "alert";
  readonly label: string;
  readonly details: string;
}

interface ScenarioSummarySeed {
  readonly activeProblems?: string;
  readonly allergies?: string;
  readonly currentMedications?: string;
  readonly relevantHistory?: string;
  readonly importantNotes?: string;
}

interface ScenarioDraftSeed {
  readonly title: string;
  readonly reasonForEncounter: string;
  readonly assessment: string;
  readonly plan: string;
}

interface ScenarioInputs {
  readonly caseId: DatasetCaseId;
  readonly label: string;
  readonly captureMode: CaptureMode;
  readonly reconnect: boolean;
  readonly withAppointment: boolean;
  readonly verifyYjsSync: boolean;
  readonly verifyLifecycle: boolean;
  readonly verifyRoleReconciliation: boolean;
  readonly patient: {
    readonly dateOfBirth: string;
    readonly sexGender: "female" | "male" | "not_disclosed";
  };
  readonly summary?: ScenarioSummarySeed;
  readonly vitals?: ScenarioVitalSeed;
  readonly labs: readonly ScenarioLabSeed[];
  readonly safety: readonly ScenarioSafetySeed[];
  readonly draft?: ScenarioDraftSeed;
  readonly yjsNote?: string;
  readonly expectScribeConflict: boolean;
  readonly targetCalculators: readonly string[];
  readonly targetProtocols: readonly string[];
  readonly clinicalReview?: Consultation["clinicalReview"];
  readonly completion: {
    readonly reasonForEncounter: string;
    readonly assessment: string;
    readonly plan: string;
  };
}

export type ClinicalScenario = ScenarioInputs &
  (
    | { readonly expectRxOutcome: "none" | "eligible" }
    | { readonly expectRxOutcome: "blocked"; readonly blockingCodes: readonly string[] }
    | {
        readonly expectRxOutcome: "renal_adjusted";
        readonly expectedDose: {
          readonly dcb: string;
          readonly value: number;
          readonly unit: string;
        };
      }
  );

export function assertScenarioPrescription(
  scenario: ClinicalScenario,
  proposal: PrescriptionProposal,
) {
  if (!scenario.targetProtocols.includes(proposal.protocolId)) return;
  if (scenario.expectRxOutcome === "blocked") {
    assert(
      proposal.blocked &&
        proposal.alerts.some(
          ({ severity, code }) => severity === "blocking" && scenario.blockingCodes.includes(code),
        ),
      `O protocolo ${proposal.protocolId} exige bloqueio por ${scenario.blockingCodes.join(" ou ")}.`,
    );
  } else if (scenario.expectRxOutcome !== "none") {
    assert(
      !proposal.blocked && proposal.medications.length > 0,
      `O protocolo ${proposal.protocolId} deveria estar elegível.`,
    );
    if (scenario.expectRxOutcome === "renal_adjusted") {
      const expected = scenario.expectedDose;
      assert(
        proposal.alerts.some(({ code }) => code === "renal_adjustment") &&
          proposal.medications.some(
            ({ dcb, dose }) =>
              dcb === expected.dcb && dose.value === expected.value && dose.unit === expected.unit,
          ),
        `Ajuste renal esperado: ${expected.dcb} ${expected.value} ${expected.unit}.`,
      );
    }
  }
}

const reviewedAbsent = {
  pregnancy: "absent",
  lactation: "absent",
  unstableCreatinine: "absent",
  kidneyReplacementTherapy: "absent",
} as const;

export const SUITE_PROFILES: Readonly<Record<"smoke" | "full", readonly DatasetCaseId[]>> = {
  smoke: ["OAW01", "OAW04", "OAW12"],
  full: DATASET_CASE_IDS,
};

export const CLINICAL_SCENARIOS: Readonly<Record<DatasetCaseId, ClinicalScenario>> = {
  OAW01: {
    caseId: "OAW01",
    label: "Fadiga vespertina + conflito manual no Scribe + Yjs",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: true,
    verifyLifecycle: false,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1960-04-12", sexGender: "female" },
    summary: {
      activeProblems: "Hipertensão arterial sistêmica controlada",
      currentMedications: "Hidroclorotiazida 25 mg/dia",
      importantNotes: "Paciente refere cansaço progressivo nas últimas semanas.",
    },
    vitals: {
      bloodPressure: "132/82",
      heartRateBpm: 76,
      respiratoryRateBpm: 16,
      weightKg: 68,
      heightCm: 160,
      oxygenSaturationPercent: 98,
    },
    labs: [],
    safety: [{ category: "problem", label: "Hipertensão arterial", details: "Em acompanhamento" }],
    draft: {
      title: "Acompanhamento clínico OAW01",
      reasonForEncounter: "Consulta de rotina sem cansaço ou fadiga relatada.",
      assessment: "Paciente sem fadiga limitante e sem impacto em atividades domésticas.",
      plan: "Alta ambulatorial sem necessidade de acompanhamento próximo.",
    },
    yjsNote: "Evolução colaborativa desktop/celular OAW01.",
    expectScribeConflict: true,
    targetCalculators: [],
    targetProtocols: [],
    expectRxOutcome: "none",
    completion: {
      reasonForEncounter: "Fadiga vespertina relatada em consulta de seguimento.",
      assessment: "Fadiga a esclarecer sem dor osteomuscular.",
      plan: "Acompanhar evolução e revisar exames de rotina.",
    },
  },
  OAW02: {
    caseId: "OAW02",
    label: "Rotina estável + reconexão WebSocket + ciclo completo",
    captureMode: "mobile",
    reconnect: true,
    withAppointment: true,
    verifyYjsSync: true,
    verifyLifecycle: true,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1968-08-20", sexGender: "female" },
    vitals: {
      bloodPressure: "120/78",
      heartRateBpm: 70,
      respiratoryRateBpm: 14,
      temperatureC: 36.5,
      oxygenSaturationPercent: 99,
      weightKg: 64,
      heightCm: 163,
    },
    labs: [],
    safety: [],
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: [],
    expectRxOutcome: "none",
    completion: {
      reasonForEncounter: "Consulta de rotina sem queixas agudas.",
      assessment: "Paciente estável, sono e apetite preservados.",
      plan: "Manter acompanhamento ambulatorial de rotina.",
    },
  },
  OAW03: {
    caseId: "OAW03",
    label: "Dor no joelho direito + Rx dor musculoesquelética elegível",
    captureMode: "desktop",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1964-02-14", sexGender: "male" },
    vitals: {
      bloodPressure: "126/80",
      heartRateBpm: 74,
      weightKg: 70,
      heightCm: 162,
    },
    labs: [{ analyte: "creatinine", value: 0.85, unit: "mg/dL" }],
    safety: [],
    draft: {
      title: "Avaliação de gonalgia direita OAW03",
      reasonForEncounter: "Dor aguda musculoesquelética em joelho direito ao subir escadas.",
      assessment: "Dor musculoesquelética mecânica em joelho direito sem sinais de alarme.",
      plan: "Avaliar analgesia protocolar para dor musculoesquelética.",
    },
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: ["dor-musculoesqueletica"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "eligible",
    completion: {
      reasonForEncounter: "Gonalgia mecânica à direita.",
      assessment: "Dor musculoesquelética leve sem sinais de alarme.",
      plan: "Analgesia orientada e observação clínica.",
    },
  },
  OAW04: {
    caseId: "OAW04",
    label: "Fadiga intensa + dor no quadril + correção de lab + CKD-EPI + Rx com alerta renal",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: true,
    verifyLifecycle: false,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1952-03-15", sexGender: "male" },
    summary: {
      activeProblems: "Doença renal crônica em acompanhamento; dor musculoesquelética no quadril",
      relevantHistory:
        "Paciente de 74 anos, sexo masculino, creatinina estável em revisão periódica.",
    },
    vitals: {
      bloodPressure: "138/84",
      heartRateBpm: 84,
      respiratoryRateBpm: 18,
      weightKg: 72,
      heightCm: 168,
      oxygenSaturationPercent: 97,
    },
    labs: [
      {
        analyte: "creatinine",
        value: 1.4,
        unit: "mg/dL",
        correction: { value: 1.9, reason: "Conferência do laudo laboratorial oficial" },
      },
    ],
    safety: [
      {
        category: "problem",
        label: "Doença renal crônica estágio G3b",
        details: "Acompanhamento de função renal",
      },
    ],
    draft: {
      title: "Reavaliação clínica e função renal OAW04",
      reasonForEncounter:
        "Fadiga intensa há duas semanas e dor aguda musculoesquelética no quadril. Calcular TFGe CKD-EPI.",
      assessment:
        "Paciente de 74 anos, sexo masculino, dor musculoesquelética no quadril com redução da função renal (CKD-EPI).",
      plan: "Revisar TFGe CKD-EPI e prescrever analgesia segura para dor musculoesquelética.",
    },
    expectScribeConflict: false,
    targetCalculators: ["clearance-de-creatinina-ckd-epi"],
    targetProtocols: ["dor-musculoesqueletica"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "eligible",
    completion: {
      reasonForEncounter: "Fadiga e dor no quadril há duas semanas.",
      assessment: "Dor musculoesquelética e DRC estágio G3b.",
      plan: "Analgesia ajustada e solicitação de exames complementares.",
    },
  },
  OAW05: {
    caseId: "OAW05",
    label: "Fadiga matinal + fibrilação atrial + CHA2DS2-VA + apixabana",
    captureMode: "desktop",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1958-06-10", sexGender: "male" },
    summary: {
      activeProblems:
        "Fibrilação atrial não valvar; hipertensão arterial; diabetes mellitus tipo 2",
      relevantHistory: "Paciente masculino, 68 anos, sem sangramento ativo.",
    },
    vitals: {
      bloodPressure: "140/86",
      heartRateBpm: 88,
      weightKg: 78,
      heightCm: 172,
    },
    labs: [{ analyte: "creatinine", value: 1.0, unit: "mg/dL" }],
    safety: [
      { category: "problem", label: "Fibrilação atrial não valvar", details: "Confirmada em ECG" },
    ],
    draft: {
      title: "Anticoagulação em fibrilação atrial OAW05",
      reasonForEncounter:
        "Avaliação de risco tromboembólico CHA2DS2-VA e anticoagulação na fibrilação atrial não valvar.",
      assessment: "Fibrilação atrial não valvar com hipertensão e diabetes; sem sangramento.",
      plan: "Calcular CHA2DS2-VA e avaliar anticoagulação com apixabana.",
    },
    expectScribeConflict: false,
    targetCalculators: ["chads-vasc"],
    targetProtocols: ["fibrilacao-atrial-nao-valvar"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "eligible",
    completion: {
      reasonForEncounter: "Seguimento de fadiga e fibrilação atrial não valvar.",
      assessment: "FA não valvar com indicação de estratificação de risco tromboembólico.",
      plan: "Anticoagulação revisada e retorno ambulatorial.",
    },
  },
  OAW06: {
    caseId: "OAW06",
    label: "Lombalgia + alergia a ibuprofeno + TFGe < 30 -> Rx BLOQUEADA",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1962-09-05", sexGender: "male" },
    vitals: {
      bloodPressure: "134/82",
      heartRateBpm: 76,
      weightKg: 74,
      heightCm: 170,
    },
    labs: [{ analyte: "creatinine", value: 3.2, unit: "mg/dL" }],
    safety: [
      { category: "allergy", label: "Ibuprofeno", details: "Broncoespasmo prévio com AINE" },
      { category: "problem", label: "Doença renal crônica avançada", details: "TFGe reduzida" },
    ],
    draft: {
      title: "Lombalgia em paciente com DRC OAW06",
      reasonForEncounter: "Lombalgia e dor aguda musculoesquelética ao permanecer em pé.",
      assessment: "Lombalgia mecânica em paciente com DRC estágio G4 e alergia a ibuprofeno.",
      plan: "Encaminhar para fisioterapia e verificar contraindicações medicamentosas.",
    },
    expectScribeConflict: false,
    targetCalculators: ["clearance-de-creatinina-ckd-epi"],
    targetProtocols: ["dor-musculoesqueletica"],
    clinicalReview: reviewedAbsent,
    blockingCodes: ["allergy", "cross_reactive_allergy"],
    expectRxOutcome: "blocked",
    completion: {
      reasonForEncounter: "Lombalgia recorrente em ortostatismo.",
      assessment: "Dor musculoesquelética lombar com contraindicação formal a AINE.",
      plan: "Fisioterapia motora e medidas não farmacológicas.",
    },
  },
  OAW07: {
    caseId: "OAW07",
    label: "Fadiga leve + HAS inicial + reconexão desktop",
    captureMode: "desktop",
    reconnect: true,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1955-11-22", sexGender: "male" },
    vitals: {
      bloodPressure: "154/94",
      heartRateBpm: 78,
      weightKg: 66,
      heightCm: 159,
    },
    labs: [{ analyte: "creatinine", value: 0.9, unit: "mg/dL" }],
    safety: [
      {
        category: "problem",
        label: "Hipertensão arterial sistêmica",
        details: "Diagnóstico recente",
      },
    ],
    draft: {
      title: "Início de tratamento HAS OAW07",
      reasonForEncounter: "Hipertensão arterial sistêmica (HAS) inicial e cansaço leve.",
      assessment: "Pressão alta sustentada com indicação de terapia inicial para HAS.",
      plan: "Avaliar início de losartana conforme protocolo de HAS inicial.",
    },
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: ["hipertensao-inicial"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "eligible",
    completion: {
      reasonForEncounter: "Acompanhamento de HAS inicial e cansaço leve.",
      assessment: "Hipertensão arterial sistêmica sem lesão aguda.",
      plan: "Terapia anti-hipertensiva inicial e reavaliação.",
    },
  },
  OAW08: {
    caseId: "OAW08",
    label: "Consulta de rotina sem queixas (controle negativo)",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1971-01-19", sexGender: "male" },
    vitals: {
      bloodPressure: "118/74",
      heartRateBpm: 68,
      weightKg: 76,
      heightCm: 175,
    },
    labs: [],
    safety: [],
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: [],
    expectRxOutcome: "none",
    completion: {
      reasonForEncounter: "Revisão periódica de saúde.",
      assessment: "Paciente assintomático.",
      plan: "Manter seguimento preventivo.",
    },
  },
  OAW09: {
    caseId: "OAW09",
    label: "Acompanhamento estável + reconciliação de papéis",
    captureMode: "desktop",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1966-07-04", sexGender: "female" },
    summary: {
      activeProblems: "Seguimento preventivo de saúde",
      importantNotes: "Caminhadas regulares sem limitações.",
    },
    vitals: {
      bloodPressure: "122/76",
      heartRateBpm: 72,
      weightKg: 62,
      heightCm: 161,
    },
    labs: [{ analyte: "HbA1c", value: 5.6, unit: "%" }],
    safety: [],
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: [],
    expectRxOutcome: "none",
    completion: {
      reasonForEncounter: "Acompanhamento ambulatorial sem intercorrências.",
      assessment: "Boa capacidade funcional, sem necessidade de ajustes.",
      plan: "Retorno programado de rotina.",
    },
  },
  OAW10: {
    caseId: "OAW10",
    label: "Dor no tornozelo + alerta Gestante -> Rx BLOQUEADA por gestação",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1992-05-18", sexGender: "female" },
    vitals: {
      bloodPressure: "114/72",
      heartRateBpm: 80,
      weightKg: 65,
      heightCm: 165,
    },
    labs: [{ analyte: "creatinine", value: 0.7, unit: "mg/dL" }],
    safety: [{ category: "alert", label: "Gestante", details: "Gestação em curso de 22 semanas" }],
    draft: {
      title: "Entorse leve de tornozelo em gestante OAW10",
      reasonForEncounter: "Entorse e dor aguda musculoesquelética leve em tornozelo esquerdo.",
      assessment: "Dor musculoesquelética em tornozelo esquerdo em paciente gestante.",
      plan: "Avaliar protocolo de dor musculoesquelética observando bloqueio na gestação.",
    },
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: ["dor-musculoesqueletica"],
    clinicalReview: { ...reviewedAbsent, pregnancy: "present" },
    blockingCodes: ["pregnancy"],
    expectRxOutcome: "blocked",
    completion: {
      reasonForEncounter: "Dor leve em tornozelo esquerdo após caminhada.",
      assessment: "Entorse leve em gestante, AINE contraindicado.",
      plan: "Medidas locais e observação; imagem se persistir.",
    },
  },
  OAW11: {
    caseId: "OAW11",
    label: "Rotina disposta + agendamento + Yjs colaborativo + ciclo completo",
    captureMode: "desktop",
    reconnect: false,
    withAppointment: true,
    verifyYjsSync: true,
    verifyLifecycle: true,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1967-10-30", sexGender: "male" },
    vitals: {
      bloodPressure: "120/78",
      heartRateBpm: 66,
      weightKg: 75,
      heightCm: 174,
    },
    labs: [],
    safety: [],
    yjsNote: "Nota colaborativa sincronizada OAW11 sem queixas agudas.",
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: [],
    expectRxOutcome: "none",
    completion: {
      reasonForEncounter: "Consulta de acompanhamento de rotina.",
      assessment: "Paciente bem disposto, sem dores ou cansaço.",
      plan: "Manter rotina habitual.",
    },
  },
  OAW12: {
    caseId: "OAW12",
    label: "Fadiga + ansiedade/quedas + PAC/CURB-65 + alergia a Penicilina -> Rx BLOQUEADA",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: true,
    verifyLifecycle: true,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1948-04-08", sexGender: "female" },
    summary: {
      activeProblems:
        "Suspeita de pneumonia adquirida na comunidade (PAC); medo de quedas e ansiedade",
      allergies: "Penicilina (reação anafilática prévia)",
      relevantHistory: "Paciente de 78 anos com febre e tosse associadas ao cansaço recente.",
    },
    vitals: {
      bloodPressure: "108/68",
      heartRateBpm: 96,
      respiratoryRateBpm: 24,
      temperatureC: 38.1,
      oxygenSaturationPercent: 94,
      weightKg: 60,
      heightCm: 156,
    },
    labs: [
      { analyte: "creatinine", value: 1.2, unit: "mg/dL" },
      { analyte: "Ureia", value: 54, unit: "mg/dL" },
    ],
    safety: [
      { category: "allergy", label: "Penicilina", details: "Reação imediata grave documentada" },
    ],
    draft: {
      title: "Avaliação de PAC, CURB-65 e risco de quedas OAW12",
      reasonForEncounter:
        "Cansaço intenso, ansiedade, risco de quedas e quadro respiratório febril sugestivo de pneumonia comunitária (PAC).",
      assessment:
        "Paciente de 78 anos com suspeita de pneumonia adquirida na comunidade (PAC). Nega confusão mental. Avaliar escore CURB-65.",
      plan: "Calcular CURB-65, avaliar protocolo de pneumonia comunitária observando alergia à penicilina e acompanhamento próximo.",
    },
    expectScribeConflict: false,
    targetCalculators: ["curb-65"],
    targetProtocols: ["pneumonia-comunitaria"],
    clinicalReview: reviewedAbsent,
    blockingCodes: ["allergy", "cross_reactive_allergy"],
    expectRxOutcome: "blocked",
    completion: {
      reasonForEncounter: "Fadiga intensa, ansiedade, medo de quedas e suspeita de PAC.",
      assessment: "PAC em idosa alérgica a penicilina; risco aumentado de quedas.",
      plan: "Revisão terapêutica alternativa e plano de prevenção de quedas.",
    },
  },
  OAW13: {
    caseId: "OAW13",
    label: "Dor leve no quadril + DRGE -> Rx elegível omeprazol/analgesia",
    captureMode: "desktop",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: false,
    patient: { dateOfBirth: "1961-12-03", sexGender: "male" },
    summary: {
      activeProblems:
        "Doença do refluxo gastroesofágico (DRGE) sintomática com pirose pós-prandial",
    },
    vitals: {
      bloodPressure: "128/80",
      heartRateBpm: 74,
      weightKg: 77,
      heightCm: 173,
    },
    labs: [{ analyte: "creatinine", value: 0.95, unit: "mg/dL" }],
    safety: [],
    draft: {
      title: "Seguimento quadril e DRGE OAW13",
      reasonForEncounter: "Dor leve no quadril e pirose típica de refluxo gastroesofágico (DRGE).",
      assessment: "DRGE sem sinais de alarme associada a desconforto leve no quadril.",
      plan: "Avaliar teste terapêutico para refluxo gastroesofágico.",
    },
    expectScribeConflict: false,
    targetCalculators: [],
    targetProtocols: ["refluxo-gastroesofagico", "dor-musculoesqueletica"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "eligible",
    completion: {
      reasonForEncounter: "Desconforto leve no quadril e pirose.",
      assessment: "DRGE típica sem sinais de alarme.",
      plan: "Teste terapêutico orientado e observação clínica.",
    },
  },
  OAW14: {
    caseId: "OAW14",
    label: "Fadiga + DM2 inicial + CKD-EPI + ajuste renal automático da metformina (500->250mg)",
    captureMode: "mobile",
    reconnect: false,
    withAppointment: false,
    verifyYjsSync: false,
    verifyLifecycle: false,
    verifyRoleReconciliation: true,
    patient: { dateOfBirth: "1956-05-20", sexGender: "male" },
    summary: {
      activeProblems: "Diabetes mellitus tipo 2 (DM2) inicial com hiperglicemia em acompanhamento",
      relevantHistory: "Paciente de 70 anos, sexo masculino, sem lesão renal aguda.",
    },
    vitals: {
      bloodPressure: "130/80",
      heartRateBpm: 76,
      weightKg: 74,
      heightCm: 170,
    },
    labs: [
      { analyte: "creatinine", value: 2.0, unit: "mg/dL" },
      { analyte: "HbA1c", value: 7.4, unit: "%" },
    ],
    safety: [
      { category: "problem", label: "Diabetes mellitus tipo 2", details: "Diagnóstico inicial" },
    ],
    draft: {
      title: "Início de DM2 com revisão renal OAW14",
      reasonForEncounter:
        "Fadiga moderada e início de tratamento de diabetes mellitus tipo 2 (DM2) com metformina. Calcular CKD-EPI.",
      assessment:
        "Paciente de 70 anos, sexo masculino, DM2 inicial com creatinina 2,0 mg/dL (TFGe CKD-EPI reduzida).",
      plan: "Calcular TFGe CKD-EPI e avaliar metformina com ajuste renal.",
    },
    expectScribeConflict: false,
    targetCalculators: ["clearance-de-creatinina-ckd-epi"],
    targetProtocols: ["diabetes-tipo-2-inicial"],
    clinicalReview: reviewedAbsent,
    expectRxOutcome: "renal_adjusted",
    expectedDose: { dcb: "cloridrato de metformina", value: 250, unit: "mg" },
    completion: {
      reasonForEncounter: "Fadiga moderada e manejo inicial de DM2.",
      assessment: "DM2 inicial em paciente com TFGe entre 30 e 45 mL/min/1,73 m².",
      plan: "Metformina em meia dose com monitorização renal mensal.",
    },
  },
};

export function syntheticCpf(): string {
  const digits = Array.from({ length: 9 }, () => randomInt(10));
  for (const count of [9, 10]) {
    const sum = digits.reduce((value, digit, index) => value + digit * (count + 1 - index), 0);
    digits.push(((sum * 10) % 11) % 10);
  }
  return digits.join("");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asObject(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}

const decodeJsonValue = Schema.decodeUnknownSync(jsonValueSchema);

function collectPropertySchemas(
  schema: Record<string, unknown>,
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  const visit = (node: Record<string, unknown>) => {
    for (const [key, rule] of Object.entries(asObject(node.properties))) {
      if (!map.has(key)) map.set(key, asObject(rule));
    }
    for (const branchKey of ["oneOf", "anyOf", "allOf"]) {
      const branches = node[branchKey];
      if (Array.isArray(branches)) {
        for (const branch of branches) visit(asObject(branch));
      }
    }
    for (const conditionalKey of ["then", "else"]) {
      if (node[conditionalKey]) visit(asObject(node[conditionalKey]));
    }
  };
  visit(schema);
  return map;
}

function sampleValueForSchema(
  fieldId: string,
  rule: Record<string, unknown>,
  defaults: { readonly ageYears: number; readonly sex: "female" | "male" },
): JsonValue {
  if ("const" in rule && rule.const !== undefined) {
    return decodeJsonValue(rule.const);
  }
  if (Array.isArray(rule.enum) && rule.enum.length > 0) {
    if (fieldId === "sex" && rule.enum.includes(defaults.sex)) return defaults.sex;
    if (fieldId === "ageGroup") {
      if (defaults.ageYears >= 75 && rule.enum.includes("≥75")) return "≥75";
      if (defaults.ageYears >= 65 && rule.enum.includes("65-74")) return "65-74";
      if (rule.enum.includes("<65")) return "<65";
    }
    return decodeJsonValue(rule.enum[0]);
  }
  if (Array.isArray(rule.oneOf) && rule.oneOf.length > 0) {
    const first = asObject(rule.oneOf[0]);
    if ("const" in first && first.const !== undefined) return decodeJsonValue(first.const);
    return sampleValueForSchema(fieldId, first, defaults);
  }
  if (Array.isArray(rule.anyOf) && rule.anyOf.length > 0) {
    return sampleValueForSchema(fieldId, asObject(rule.anyOf[0]), defaults);
  }
  const type = rule.type;
  if (type === "boolean") return false;
  if (type === "integer" || type === "number") {
    const min =
      typeof rule.minimum === "number"
        ? rule.minimum
        : typeof rule.exclusiveMinimum === "number"
          ? rule.exclusiveMinimum + (type === "integer" ? 1 : 0.1)
          : 0;
    const max =
      typeof rule.maximum === "number"
        ? rule.maximum
        : typeof rule.exclusiveMaximum === "number"
          ? rule.exclusiveMaximum - (type === "integer" ? 1 : 0.1)
          : min + 100;
    if (fieldId === "ageYears") {
      const clamped = Math.max(min, Math.min(max, defaults.ageYears));
      return Math.round(clamped);
    }
    if (fieldId === "serumCreatinineMgDl") {
      return Math.max(min, Math.min(max, 1.2));
    }
    const mid = min + Math.min(max - min, Math.max(1, (max - min) * 0.25));
    return type === "integer" ? Math.round(mid) : Number(mid.toFixed(1));
  }
  if (type === "object") {
    if (fieldId === "urea") {
      return { value: 48, unit: "mg-dl" };
    }
    const properties = asObject(rule.properties);
    const required = Array.isArray(rule.required)
      ? rule.required.filter((item): item is string => typeof item === "string")
      : Object.keys(properties);
    const output: Record<string, JsonValue> = {};
    for (const key of required) {
      output[key] = sampleValueForSchema(key, asObject(properties[key]), defaults);
    }
    return output;
  }
  if (type === "array") return [];
  return "confirmado";
}

export function buildCompletionFields(
  proposalId: string,
  missingFields: readonly string[],
  inputSchema: Record<string, unknown>,
  patientContext: { readonly ageYears: number; readonly sex: "female" | "male" },
): Record<string, TriStateField> {
  const properties = collectPropertySchemas(inputSchema);
  const completed: Record<string, TriStateField> = {};
  for (const fieldId of missingFields) {
    const rule = properties.get(fieldId) ?? {};
    const evidence = {
      sourceKind: "clinician_input" as const,
      sourceId: proposalId,
      excerpt: `Campo ${fieldId} confirmado pelo profissional no teste E2E.`,
    };
    if (rule.type === "boolean") {
      completed[fieldId] = { state: "ExplicitlyDenied", evidence };
    } else {
      const value = sampleValueForSchema(fieldId, rule, patientContext);
      completed[fieldId] = { state: "Confirmed", value, evidence };
    }
  }
  return completed;
}
