import type { GcsInput } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/gcs/schema";

interface Option<TValue> {
  value: TValue;
  shortLabel: string;
  label: string;
  description: string;
}

interface GroupConfig<TKey extends keyof GcsInput> {
  field: TKey;
  title: string;
  subtitle: string;
  options: readonly Option<GcsInput[TKey]>[];
}

export const EYE_OPTIONS = [
  {
    value: 4,
    shortLabel: "E4",
    label: "Espontânea",
    description: "Abre os olhos espontaneamente.",
  },
  {
    value: 3,
    shortLabel: "E3",
    label: "Ao som",
    description: "Abre os olhos após solicitação em voz normal ou alta.",
  },
  {
    value: 2,
    shortLabel: "E2",
    label: "À pressão",
    description: "Abre os olhos apenas após pressão padronizada.",
  },
  {
    value: 1,
    shortLabel: "E1",
    label: "Ausente",
    description: "Não abre os olhos.",
  },
  {
    value: "not-testable",
    shortLabel: "ENT",
    label: "Não testável",
    description: "Ex.: edema palpebral ou trauma ocular importante.",
  },
] as const satisfies readonly Option<GcsInput["eye"]>[];

export const VERBAL_OPTIONS = [
  {
    value: 5,
    shortLabel: "V5",
    label: "Orientado",
    description: "Conversa orientada no tempo, espaço e pessoa.",
  },
  {
    value: 4,
    shortLabel: "V4",
    label: "Confuso",
    description: "Conversa, mas está desorientado.",
  },
  {
    value: 3,
    shortLabel: "V3",
    label: "Palavras inapropriadas",
    description: "Emite palavras sem formar conversa adequada.",
  },
  {
    value: 2,
    shortLabel: "V2",
    label: "Sons incompreensíveis",
    description: "Apenas sons ou gemidos sem palavras compreensíveis.",
  },
  {
    value: 1,
    shortLabel: "V1",
    label: "Ausente",
    description: "Sem resposta verbal.",
  },
  {
    value: "intubated",
    shortLabel: "VNT",
    label: "Não testável — intubado",
    description:
      "Tubo endotraqueal ou traqueostomia impedem testar a resposta verbal; não pontue como V1.",
  },
  {
    value: "not-testable",
    shortLabel: "VNT",
    label: "Não testável",
    description: "Ex.: afasia grave, barreira de linguagem, sedação profunda.",
  },
] as const satisfies readonly Option<GcsInput["verbal"]>[];

export const MOTOR_OPTIONS = [
  {
    value: 6,
    shortLabel: "M6",
    label: "Obedece comandos",
    description: "Executa comando simples corretamente.",
  },
  {
    value: 5,
    shortLabel: "M5",
    label: "Localiza a pressão",
    description: "Leva a mão acima da clavícula em direção ao local da pressão na cabeça/pescoço.",
  },
  {
    value: 4,
    shortLabel: "M4",
    label: "Flexão normal à pressão",
    description: "Flexão rápida do braço, com padrão normal, após pressão na extremidade do dedo.",
  },
  {
    value: 3,
    shortLabel: "M3",
    label: "Flexão anormal",
    description: "Resposta em flexão anormal (decorticação).",
  },
  {
    value: 2,
    shortLabel: "M2",
    label: "Extensão anormal",
    description: "Resposta em extensão (descerebração).",
  },
  {
    value: 1,
    shortLabel: "M1",
    label: "Ausente",
    description: "Sem resposta motora.",
  },
  {
    value: "not-testable",
    shortLabel: "MNT",
    label: "Não testável",
    description: "Ex.: bloqueio neuromuscular, imobilização bilateral.",
  },
] as const satisfies readonly Option<GcsInput["motor"]>[];

export const GCS_GROUPS: readonly [
  GroupConfig<"eye">,
  GroupConfig<"verbal">,
  GroupConfig<"motor">,
] = [
  {
    field: "eye",
    title: "Abertura ocular",
    subtitle: "Selecione a melhor resposta observada.",
    options: EYE_OPTIONS,
  },
  {
    field: "verbal",
    title: "Resposta verbal",
    subtitle: "Considere a melhor resposta verbal possível.",
    options: VERBAL_OPTIONS,
  },
  {
    field: "motor",
    title: "Resposta motora",
    subtitle: "Considere a melhor resposta motora observada.",
    options: MOTOR_OPTIONS,
  },
] as const;
