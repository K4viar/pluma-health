import type { BishopScoreInput } from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/schema";

export const INITIAL_INPUT: BishopScoreInput = {
  dilationCm: 0,
  effacementPercent: 0,
  station: -3,
  consistency: "firm",
  position: "posterior",
};

export const STATION_OPTIONS = [
  { value: -3, label: "-3" },
  { value: -2, label: "-2" },
  { value: -1, label: "-1 ou 0" },
  { value: 1, label: "+1 ou +2" },
] as const;

export const CONSISTENCY_OPTIONS = [
  { value: "firm", label: "Firme" },
  { value: "medium", label: "Média" },
  { value: "soft", label: "Amolecida" },
] as const satisfies readonly {
  value: BishopScoreInput["consistency"];
  label: string;
}[];

export const POSITION_OPTIONS = [
  { value: "posterior", label: "Posterior" },
  { value: "midposition", label: "Média" },
  { value: "anterior", label: "Anterior" },
] as const satisfies readonly {
  value: BishopScoreInput["position"];
  label: string;
}[];

export const COMPONENT_LABELS = {
  dilation: "Dilatação",
  effacement: "Apagamento",
  station: "Estação",
  consistency: "Consistência",
  position: "Posição",
} as const;

export const LIMITATIONS = [
  "O escore não substitui avaliação obstétrica completa nem protocolo institucional.",
  "A interpretação deve ser integrada à indicação de indução, paridade, bem-estar fetal e condições maternas.",
  "O NICE usa ≤6 e >6 para escolher o método quando a indução já está indicada. Com ≥8, o colo costuma estar favorável. A tela mostra 7 separadamente. O protocolo EBSERH/MEAC 2025 adota <7 e >7 na sua tabela.",
  "A tabela EBSERH/MEAC 2025 também descreve a estação “0 ou abaixo” como 3 pontos. O aplicativo preserva a tabela original (−1/0 = 2 pontos e +1/+2 = 3 pontos). Na dilatação e no apagamento, cada faixa inclui os valores decimais até o próximo limite.",
];
