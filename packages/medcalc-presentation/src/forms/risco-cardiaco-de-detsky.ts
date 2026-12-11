import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  detskyInputSchema,
  type DetskyInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-detsky/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    placeholder: "60",
    unit: "anos",
    min: 40,
    max: 120,
    step: 1,
    helper:
      "A coorte de validação incluiu pacientes com idade ≥40 anos submetidos a cirurgia não cardíaca.",
  },
  {
    kind: "select",
    name: "miTiming",
    label: "Infarto prévio",
    placeholder: "Não",
    options: [
      { value: "none", label: "Não" },
      { value: "more-than-6-months", label: ">6 meses" },
      { value: "within-6-months", label: "≤6 meses" },
    ],
  },
  {
    kind: "select",
    name: "anginaStatus",
    label: "Classe CCS de angina",
    placeholder: "Não",
    options: [
      { value: "none", label: "Não" },
      { value: "ccs-iii", label: "CCS III" },
      { value: "ccs-iv", label: "CCS IV" },
    ],
    helper:
      "CCS III: angina ao caminhar 1–2 quarteirões ou subir um lance de escada; CCS IV: angina com qualquer atividade.",
  },
  {
    kind: "yes-no",
    name: "hasUnstableAnginaWithinSixMonths",
    label: "Angina instável nos últimos 6 meses",
    helper: "Critério separado da classe CCS no índice original.",
  },
  {
    kind: "select",
    name: "pulmonaryEdemaTiming",
    label: "Edema pulmonar alveolar",
    placeholder: "Não",
    options: [
      { value: "none", label: "Não" },
      { value: "ever", label: "Prévio (>1 semana)" },
      { value: "within-week", label: "≤1 semana" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasSuspectedCriticalAorticStenosis",
    label: "Estenose aórtica crítica suspeita",
    helper: "Use a suspeita clínica ou ecocardiográfica de estenose aórtica crítica/grave.",
  },
  {
    kind: "yes-no",
    name: "hasNonSinusRhythmOrMoreThanPacs",
    label: "Ritmo não sinusal ou extrassístoles atriais",
    helper:
      "ECG pré-operatório: qualquer ritmo não sinusal ou ritmo sinusal com extrassístoles atriais.",
  },
  {
    kind: "yes-no",
    name: "hasMoreThanFivePvcsPerMinute",
    label: ">5 extrassístoles ventriculares/min",
    helper: "Mais de cinco por minuto no ECG ou monitorização pré-operatória.",
  },
  { kind: "yes-no", name: "hasEmergencySurgery", label: "Cirurgia de emergência" },
  {
    kind: "yes-no",
    name: "hasPoorGeneralMedicalStatus",
    label: "Estado geral ruim",
    helper:
      "Critério histórico de Goldman; marque se qualquer um estiver presente: PaO₂ <60 mmHg, PaCO₂ >50 mmHg, K <3 mmol/L, HCO₃ <20 mmol/L, BUN >50 mg/dL, creatinina >3 mg/dL, AST anormal, hepatopatia crônica ou restrição ao leito por causa não cardíaca.",
  },
];

export function buildInput(form: SimpleFormState): DetskyInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, detskyInputSchema);
}
