import type { QSofaInput } from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/schema";

export const CALCULATOR_MODES = [
  {
    id: "sofa",
    label: "SOFA-1",
    description: "SOFA clássico para adultos: total disponível somente após avaliar os 6 sistemas.",
  },
  {
    id: "qsofa",
    label: "qSOFA",
    description:
      "Estratificação complementar em adultos com 3 critérios; não usar como ferramenta única de rastreio.",
  },
] as const;

export const CARDIOVASCULAR_INPUT_HELPER =
  "Confirme explicitamente se não há agente em uso. Considere fármacos apenas com infusão contínua clinicamente relevante por pelo menos 1 hora.";

export const SOFA_INPUT_WINDOW_HELPER =
  "Para cada sistema, use o pior valor observado nas 24 horas da avaliação.";

export const SOFA_GLASGOW_INPUT_HELPER =
  "Use o Glasgow pré-sedação quando disponível; se a sedação interferir no exame, registre uma estimativa clínica documentada do valor sem sedação.";

export const DOBUTAMINE_INPUT_HELPER =
  "Qualquer dose pontua 2 apenas se houver infusão contínua clinicamente relevante por pelo menos 1 hora.";

export const RENAL_INPUT_HELPER =
  "Se creatinina e diurese forem informadas, o escore renal usa a pior pontuação entre ambas. A diurese considerada é de 24 horas (mL/dia).";

export const CARDIOVASCULAR_RESULT_HELPER =
  "A maior pontuação entre PAM e drogas elegíveis prevalece; doses só contam com infusão contínua >= 1 hora.";

export const RENAL_RESULT_HELPER =
  "Se creatinina e diurese estiverem disponíveis, prevalece a pior pontuação renal.";

export const SYSTEM_FIELDS = [
  {
    key: "respiratory",
    title: "Respiratório",
    description: "PaO2/FiO2 com exigência de suporte respiratório para 3-4 pontos.",
  },
  {
    key: "coagulation",
    title: "Coagulação",
    description: "Contagem de plaquetas em x10³/µL.",
  },
  {
    key: "hepatic",
    title: "Hepático",
    description: "Bilirrubina total em mg/dL.",
  },
  {
    key: "cardiovascular",
    title: "Cardiovascular",
    description:
      "PAM e maior pontuação entre vasopressores/inotrópicos em infusão contínua relevante.",
  },
  {
    key: "neurologic",
    title: "Neurológico",
    description: "Escala de Coma de Glasgow.",
  },
  {
    key: "renal",
    title: "Renal",
    description: "Pior pontuação entre creatinina e diurese de 24 horas.",
  },
] as const satisfies readonly {
  key: "respiratory" | "coagulation" | "hepatic" | "cardiovascular" | "neurologic" | "renal";
  title: string;
  description: string;
}[];

export const QSOFA_FIELDS = [
  {
    key: "alteredMentalStatus",
    label: "Alteração do estado mental",
    helper: "Avalie o estado mental. Glasgow < 15 pode indicar alteração.",
    resultLabel: "Estado mental alterado",
  },
  {
    key: "respiratoryRateGte22",
    label: "Frequência respiratória ≥ 22 irpm",
    helper: "FR ≥ 22 incursões/min",
    resultLabel: "FR ≥ 22",
  },
  {
    key: "systolicBloodPressureLte100",
    label: "Pressão arterial sistólica ≤ 100 mmHg",
    helper: "PAS ≤ 100 mmHg",
    resultLabel: "PAS ≤ 100",
  },
] as const satisfies readonly {
  key: keyof Pick<
    QSofaInput,
    "alteredMentalStatus" | "respiratoryRateGte22" | "systolicBloodPressureLte100"
  >;
  label: string;
  helper: string;
  resultLabel: string;
}[];

export const LIMITATIONS = [
  "SOFA-1 e qSOFA foram desenvolvidos para adultos; este módulo não implementa adaptações pediátricas ou obstétricas.",
  "Este módulo calcula o SOFA-1. O SOFA-2 (2025) usa outros limiares e critérios de suporte de órgãos.",
  "O SOFA-1 total requer os seis sistemas. Domínios disponíveis podem ser exibidos quando a avaliação está incompleta, sem subtotal ou classificação clínica.",
  "Para os fármacos vasoativos, considere apenas infusão clinicamente relevante e contínua por pelo menos 1 hora.",
  "SOFA-1 e qSOFA não substituem julgamento clínico, diagnóstico de sepse ou decisões terapêuticas.",
  "A SSC 2026 recomenda NEWS/NEWS2, MEWS ou SIRS em vez de qSOFA quando uma única ferramenta hospitalar de rastreio é usada.",
  "O protocolo brasileiro do ILAS também não recomenda qSOFA como triagem isolada por sua baixa sensibilidade.",
];
