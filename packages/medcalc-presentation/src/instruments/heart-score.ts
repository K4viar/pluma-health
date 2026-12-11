import type { HeartScoreInput } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/schema";

export const SCORE_GROUPS = [
  {
    key: "history",
    title: "H - History",
    shortLabel: "History",
    subtitle: "Anamnese e grau de suspeição para SCA",
  },
  { key: "ecg", title: "E - ECG", shortLabel: "ECG", subtitle: "Alterações eletrocardiográficas" },
  { key: "age", title: "A - Age", shortLabel: "Age", subtitle: "Faixa etária" },
  {
    key: "riskFactors",
    title: "R - Risk Factors",
    shortLabel: "Risk factors",
    subtitle: "Carga de fatores de risco cardiovasculares",
  },
  {
    key: "troponin",
    title: "T - Troponin",
    shortLabel: "Troponin",
    subtitle: "Relação com o limite superior da normalidade",
  },
] as const satisfies readonly {
  key: keyof HeartScoreInput;
  title: string;
  shortLabel: string;
  subtitle: string;
}[];

export const LIMITATIONS = [
  "Não aplicar quando ECG diagnóstico ou troponina elevada em contexto clínico compatível já estabelecerem a rota de SCA.",
  "O componente History é subjetivo e tem variabilidade interobservador relevante.",
  "Esta implementação usa as categorias da troponina convencional do HEART; não converta diretamente resultados de troponina de alta sensibilidade para estas faixas.",
  "Score baixo não exclui SCA; ainda há risco residual de MACE e a decisão deve integrar julgamento clínico.",
  "Protocolos com troponina de alta sensibilidade usam pontos de corte e deltas específicos do ensaio, associados ao ECG e ao tempo desde o início dos sintomas.",
];

export const CURRENT_GUIDELINE_NOTE =
  "A Diretriz Brasileira de Dor Torácica de 2025 considera o HEART preferencial na suspeita de SCA ainda não definida. Esta tela reproduz a versão com troponina convencional; para troponina de alta sensibilidade, use o protocolo validado para o ensaio local.";
