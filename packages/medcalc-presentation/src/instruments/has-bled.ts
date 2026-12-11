import type { HasBledInput } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/schema";

export const GROUPED_ITEMS = [
  {
    title: "Fatores clínicos centrais",
    items: [
      { key: "hypertension", label: "Hipertensão", detail: "PAS não controlada >160 mmHg" },
      {
        key: "priorStroke",
        label: "AVC prévio",
        detail: "História documentada de acidente vascular cerebral",
      },
      {
        key: "bleedingHistoryOrPredisposition",
        label: "Sangramento prévio/predisposição",
        detail: "Sangramento maior prévio ou predisposição, como anemia",
      },
      {
        key: "labileInr",
        label: "INR lábil",
        detail: "INR instável/alto ou tempo em faixa terapêutica inadequado (por exemplo, <60%)",
      },
      { key: "ageOver65", label: "Idade > 65 anos", detail: "Paciente com mais de 65 anos" },
    ],
  },
  {
    title: "Subitens adicionais",
    items: [
      {
        key: "abnormalRenalFunction",
        label: "Função renal anormal",
        detail: "Diálise, transplante renal ou creatinina ≥200 μmol/L",
      },
      {
        key: "abnormalLiverFunction",
        label: "Função hepática anormal",
        detail: "Cirrose ou bilirrubina >2× LSN junto com AST/ALT/fosfatase alcalina >3× LSN",
      },
      {
        key: "drugsPredisposingBleeding",
        label: "Drogas predisponentes",
        detail: "Uso concomitante de antiagregante plaquetário ou AINE",
      },
      { key: "alcoholUse", label: "Álcool", detail: "Consumo de ≥8 doses por semana" },
    ],
  },
] satisfies {
  title: string;
  items: {
    key: keyof HasBledInput;
    label: string;
    detail: string;
  }[];
}[];
