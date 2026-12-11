import type { ApgarScoreInput } from "@pluma/medcalc-core/apps/neonatal-pediatrics/apgar-score/schema";

export const TIME_MINUTE_OPTIONS = [
  { value: "1", label: "1 min" },
  { value: "5", label: "5 min" },
  { value: "10", label: "10 min" },
  { value: "15", label: "15 min" },
  { value: "20", label: "20 min" },
] as const;

export const COMPONENTS = [
  {
    key: "appearance",
    title: "Aparência",
    options: [
      { value: 0, label: "Cianótico ou pálido" },
      { value: 1, label: "Corpo róseo, extremidades cianóticas" },
      { value: 2, label: "Completamente róseo" },
    ],
  },
  {
    key: "pulse",
    title: "Frequência cardíaca",
    options: [
      { value: 0, label: "Ausente" },
      { value: 1, label: "<100 bpm" },
      { value: 2, label: ">100 bpm" },
    ],
  },
  {
    key: "grimace",
    title: "Irritabilidade reflexa",
    options: [
      { value: 0, label: "Sem resposta" },
      { value: 1, label: "Careta ou resposta discreta" },
      { value: 2, label: "Tosse, espirro, choro ou resposta vigorosa" },
    ],
  },
  {
    key: "activity",
    title: "Tônus muscular",
    options: [
      { value: 0, label: "Flácido" },
      { value: 1, label: "Alguma flexão" },
      { value: 2, label: "Movimento ativo" },
    ],
  },
  {
    key: "respiration",
    title: "Respiração",
    options: [
      { value: 0, label: "Ausente" },
      { value: 1, label: "Irregular, lenta ou fraca" },
      { value: 2, label: "Choro vigoroso" },
    ],
  },
] as const satisfies readonly {
  key: keyof Omit<ApgarScoreInput, "timeMinute">;
  title: string;
  options: {
    value: 0 | 1 | 2;
    label: string;
  }[];
}[];
