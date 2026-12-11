import { Schema } from "effect";
import type { SimpleCalculatorField } from "../index";
import { parseSchemaForm } from "../index";

import {
  wellsPeInputSchema,
  percInputSchema,
  ageAdjustedDimerInputSchema,
  yearsInputSchema,
  wellsDvtInputSchema,
  type VteDiagnosticInput,
} from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/schema";

export type VteDiagnosticMode = VteDiagnosticInput["mode"];
export type VteDiagnosticBooleanField =
  | "clinicalSignsDvt"
  | "peMostLikelyDiagnosis"
  | "heartRateGt100"
  | "immobilizationOrSurgery"
  | "previousDvtOrPe"
  | "hemoptysis"
  | "activeCancer"
  | "lowClinicalProbability"
  | "heartRateLt100"
  | "oxygenSaturationGte95"
  | "noHemoptysis"
  | "noEstrogenUse"
  | "noPriorDvtOrPe"
  | "noUnilateralLegSwelling"
  | "noRecentSurgeryOrTrauma"
  | "paralysisParesisOrCast"
  | "bedriddenOrMajorSurgery"
  | "localizedTenderness"
  | "entireLegSwollen"
  | "calfSwellingGte3cm"
  | "pittingEdema"
  | "collateralSuperficialVeins"
  | "previousDvt"
  | "alternativeDiagnosisAtLeastAsLikely";

export type VteDiagnosticFormInput = Record<VteDiagnosticBooleanField, boolean | undefined> & {
  mode: VteDiagnosticMode;
  ageYears: string;
  dDimer: string;
  dDimerUnit: "feu-ng-ml" | "ddu-ng-ml";
  pretestProbability: "" | "low" | "intermediate" | "high";
};

export const VTE_CHECK_FIELDS: Record<
  VteDiagnosticMode,
  readonly (readonly [VteDiagnosticBooleanField, string])[]
> = {
  "wells-pe": [
    ["clinicalSignsDvt", "Sinais de TVP: edema de perna e dor à palpação das veias profundas"],
    ["peMostLikelyDiagnosis", "TEP é o diagnóstico mais provável"],
    ["heartRateGt100", "FC > 100 bpm"],
    ["immobilizationOrSurgery", "Imobilização ≥ 3 dias ou cirurgia nas últimas 4 semanas"],
    ["previousDvtOrPe", "TVP/TEP prévios"],
    ["hemoptysis", "Hemoptise"],
    ["activeCancer", "Câncer em tratamento ≤6 meses ou paliativo"],
  ],
  perc: [
    [
      "lowClinicalProbability",
      "Baixa probabilidade pré-teste (<15% por julgamento clínico; ex.: Wells <2)",
    ],
    ["heartRateLt100", "FC < 100 bpm"],
    ["oxygenSaturationGte95", "SpO2 em ar ambiente ≥95%"],
    ["noHemoptysis", "Sem hemoptise"],
    ["noEstrogenUse", "Sem estrogênio"],
    ["noPriorDvtOrPe", "Sem TVP/TEP prévio"],
    ["noUnilateralLegSwelling", "Sem edema unilateral de perna"],
    ["noRecentSurgeryOrTrauma", "Sem cirurgia/trauma com hospitalização nas últimas 4 semanas"],
  ],
  "age-adjusted-d-dimer": [],
  years: [
    ["clinicalSignsDvt", "Sinais de TVP: edema de perna e dor à palpação das veias profundas"],
    ["hemoptysis", "Hemoptise"],
    ["peMostLikelyDiagnosis", "TEP é o diagnóstico mais provável"],
  ],
  "wells-dvt": [
    ["activeCancer", "Câncer em tratamento, tratado nos últimos 6 meses ou paliativo"],
    [
      "paralysisParesisOrCast",
      "Paresia, paralisia ou imobilização gessada recente de membro inferior",
    ],
    [
      "bedriddenOrMajorSurgery",
      "Acamado ≥3 dias ou cirurgia maior com anestesia geral/regional nas últimas 12 semanas",
    ],
    ["localizedTenderness", "Dor à palpação no trajeto venoso profundo"],
    ["entireLegSwollen", "Perna inteira edemaciada"],
    [
      "calfSwellingGte3cm",
      "Panturrilha ≥3 cm maior que o lado assintomático, 10 cm abaixo da tuberosidade tibial",
    ],
    ["pittingEdema", "Edema com cacifo no membro sintomático"],
    ["collateralSuperficialVeins", "Veias superficiais colaterais não varicosas"],
    ["previousDvt", "TVP prévia"],
    ["alternativeDiagnosisAtLeastAsLikely", "Diagnóstico alternativo tão provável quanto TVP"],
  ],
};

const EMPTY_BOOLEAN_FIELDS: Record<VteDiagnosticBooleanField, undefined> = {
  clinicalSignsDvt: undefined,
  peMostLikelyDiagnosis: undefined,
  heartRateGt100: undefined,
  immobilizationOrSurgery: undefined,
  previousDvtOrPe: undefined,
  hemoptysis: undefined,
  activeCancer: undefined,
  lowClinicalProbability: undefined,
  heartRateLt100: undefined,
  oxygenSaturationGte95: undefined,
  noHemoptysis: undefined,
  noEstrogenUse: undefined,
  noPriorDvtOrPe: undefined,
  noUnilateralLegSwelling: undefined,
  noRecentSurgeryOrTrauma: undefined,
  paralysisParesisOrCast: undefined,
  bedriddenOrMajorSurgery: undefined,
  localizedTenderness: undefined,
  entireLegSwollen: undefined,
  calfSwellingGte3cm: undefined,
  pittingEdema: undefined,
  collateralSuperficialVeins: undefined,
  previousDvt: undefined,
  alternativeDiagnosisAtLeastAsLikely: undefined,
};

export function createEmptyVteDiagnosticForm(
  mode: VteDiagnosticMode = "wells-pe",
): VteDiagnosticFormInput {
  return {
    mode,
    ageYears: "",
    dDimer: "",
    dDimerUnit: "feu-ng-ml",
    pretestProbability: "",
    ...EMPTY_BOOLEAN_FIELDS,
  };
}

export function changeDimerUnit(
  input: VteDiagnosticFormInput,
  dDimerUnit: VteDiagnosticFormInput["dDimerUnit"],
): VteDiagnosticFormInput {
  return { ...input, dDimer: "", dDimerUnit };
}

export function getUnconfirmedVteFields(
  input: VteDiagnosticFormInput,
): VteDiagnosticBooleanField[] {
  return VTE_CHECK_FIELDS[input.mode]
    .map(([field]) => field)
    .filter((field) => typeof input[field] !== "boolean");
}

const schemas: Record<VteDiagnosticMode, Schema.Decoder<VteDiagnosticInput>> = {
  "wells-pe": wellsPeInputSchema,
  perc: percInputSchema,
  "age-adjusted-d-dimer": ageAdjustedDimerInputSchema,
  years: yearsInputSchema,
  "wells-dvt": wellsDvtInputSchema,
};

export function parseVteDiagnosticForm(input: VteDiagnosticFormInput) {
  const fields: SimpleCalculatorField[] = [
    { kind: "integer", name: "ageYears", label: "Idade" },
    ...VTE_CHECK_FIELDS[input.mode].map(([name, label]) => ({
      kind: "checkbox" as const,
      name,
      label,
    })),
  ];
  if (input.mode === "age-adjusted-d-dimer" || input.mode === "years") {
    fields.push(
      { kind: "number", name: "dDimer", label: "D-dímero" },
      {
        kind: "select",
        name: "dDimerUnit",
        label: "Unidade do D-dímero",
        options: [
          { value: "feu-ng-ml", label: "ng/mL FEU" },
          { value: "ddu-ng-ml", label: "ng/mL DDU" },
        ],
      },
    );
    fields.push({
      kind: "select",
      name: "pretestProbability",
      label: "Probabilidade pré-teste",
      options: [
        { value: "low", label: "Baixa" },
        { value: "intermediate", label: "Intermediária" },
        { value: "high", label: "Alta" },
      ],
    });
  }
  return parseSchemaForm(input, fields, schemas[input.mode], { context: { mode: input.mode } });
}

export function buildVteDiagnosticInput(input: VteDiagnosticFormInput): VteDiagnosticInput | null {
  return parseVteDiagnosticForm(input).input;
}
