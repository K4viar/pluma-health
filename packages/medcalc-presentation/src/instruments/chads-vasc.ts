import type {
  ChadsVascInput,
  ChadsVascRawResult,
} from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/schema";

export const AGE_GROUP_OPTIONS = [
  { value: "<65", label: "<65" },
  { value: "65-74", label: "65-74" },
  { value: "≥75", label: "≥75" },
] satisfies {
  value: ChadsVascInput["ageGroup"];
  label: string;
}[];

export const SEX_OPTIONS = [
  { value: "male", label: "M" },
  { value: "female", label: "F" },
] satisfies {
  value: ChadsVascInput["sex"];
  label: string;
}[];

export const RISK_FACTOR_ITEMS = [
  {
    key: "strokeTia",
    label: "AVE/TIA/Embolia prévia",
    detail: "História prévia de AVC isquêmico, AIT ou tromboembolismo sistêmico.",
  },
  {
    key: "congestiveHeartFailure",
    label: "Insuficiência Cardíaca",
    detail: "Insuficiência cardíaca congestiva ou disfunção sistólica ventricular esquerda.",
  },
  {
    key: "hypertension",
    label: "Hipertensão Arterial",
    detail: "Hipertensão arterial previamente diagnosticada.",
  },
  {
    key: "diabetes",
    label: "Diabetes Mellitus",
    detail: "Diabetes mellitus em tratamento ou previamente diagnosticado.",
  },
  {
    key: "vascularDisease",
    label: "Doença Vascular",
    detail: "IAM prévio, doença arterial periférica ou placa aórtica.",
  },
] satisfies {
  key: keyof Pick<
    ChadsVascInput,
    "strokeTia" | "congestiveHeartFailure" | "hypertension" | "diabetes" | "vascularDisease"
  >;
  label: string;
  detail: string;
}[];

export const RISK_LEVEL_LABELS: Record<ChadsVascRawResult["riskLevel"], string> = {
  low: "Baixo",
  moderate: "Moderado",
  high: "Alto",
};

export const FACTOR_LABELS: Record<ChadsVascRawResult["activeFactorKeys"][number], string> = {
  congestiveHeartFailure: "Insuficiência cardíaca",
  hypertension: "Hipertensão arterial",
  age75plus: "Idade ≥75 anos",
  age65to74: "Idade 65-74 anos",
  diabetes: "Diabetes mellitus",
  vascularDisease: "Doença vascular",
  strokeTia: "AVE/TIA prévio",
  female: "Sexo feminino",
};

export const HISTORICAL_CONTEXT_NOTE =
  "Não use estes dados para substituir a recomendação CHA₂DS₂-VA acima.";
