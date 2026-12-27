import type {
  NeonatalBilirubinInput,
  NeuroRiskFactors,
  EpiRiskFactors,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import type {
  BhutaniZone,
  MeasureType,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";
import {
  AMBIGUOUS_THOUSANDS_MESSAGE,
  parseUnambiguousFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";

export const BILIRUBIN_MIN_MG_DL = 0;
export const BILIRUBIN_MAX_MG_DL = 60;
export const BILIRUBIN_MIN_AGE_HOURS = 0;
export const BILIRUBIN_MAX_AGE_HOURS = 359;

export function parseBilirubinValue(raw: string): {
  readonly value: number | null;
  readonly error?: string;
} {
  if (!raw.trim()) return { value: null };
  const parsed = parseUnambiguousFiniteNumber(raw);
  if (parsed.ambiguous) {
    return { value: null, error: `Bilirrubina: ${AMBIGUOUS_THOUSANDS_MESSAGE}` };
  }
  if (parsed.value === null) {
    return { value: null, error: "Bilirrubina: informe um número válido em mg/dL." };
  }
  if (parsed.value < BILIRUBIN_MIN_MG_DL || parsed.value > BILIRUBIN_MAX_MG_DL) {
    return {
      value: null,
      error: `Bilirrubina: informe um valor entre ${BILIRUBIN_MIN_MG_DL} e ${BILIRUBIN_MAX_MG_DL} mg/dL.`,
    };
  }
  return { value: parsed.value };
}

export function parseBilirubinAgeHours(raw: string): {
  readonly value: number | null;
  readonly error?: string;
} {
  if (!raw.trim()) return { value: null };
  const parsed = parseUnambiguousFiniteNumber(raw);
  if (parsed.ambiguous) {
    return { value: null, error: `Idade na coleta: ${AMBIGUOUS_THOUSANDS_MESSAGE}` };
  }
  if (parsed.value === null) {
    return { value: null, error: "Idade na coleta: informe um número válido em horas." };
  }
  if (parsed.value < BILIRUBIN_MIN_AGE_HOURS || parsed.value > BILIRUBIN_MAX_AGE_HOURS) {
    return {
      value: null,
      error: `Idade na coleta: informe um valor entre ${BILIRUBIN_MIN_AGE_HOURS} e ${BILIRUBIN_MAX_AGE_HOURS} horas.`,
    };
  }
  return { value: parsed.value };
}

export function parseBilirubinIntegerInput(
  raw: string,
  label: string,
  bounds: { readonly min: number; readonly max?: number },
): {
  readonly value: number | null;
  readonly error?: string;
} {
  if (!raw.trim()) return { value: null };
  const parsed = parseUnambiguousFiniteNumber(raw);
  if (parsed.ambiguous) {
    return { value: null, error: `${label}: ${AMBIGUOUS_THOUSANDS_MESSAGE}` };
  }
  if (parsed.value === null || !Number.isInteger(parsed.value)) {
    return { value: null, error: `${label}: informe um número inteiro válido.` };
  }
  if (parsed.value < bounds.min || (bounds.max !== undefined && parsed.value > bounds.max)) {
    return {
      value: null,
      error:
        bounds.max !== undefined
          ? `${label}: informe um número inteiro entre ${bounds.min} e ${bounds.max}.`
          : `${label}: informe um número inteiro maior ou igual a ${bounds.min}.`,
    };
  }
  return { value: parsed.value };
}

export function validateBilirubinMeasurementDraft(draft: {
  readonly age: string;
  readonly value: string;
  readonly type: MeasureType | null;
}): {
  readonly sample: {
    readonly ageHours: number;
    readonly value: number;
    readonly unit: "mg/dL";
    readonly type: MeasureType;
  } | null;
  readonly errors: {
    readonly age?: string;
    readonly value?: string;
    readonly type?: string;
  };
} {
  const age = parseBilirubinAgeHours(draft.age);
  const value = parseBilirubinValue(draft.value);
  const errors: { age?: string; value?: string; type?: string } = {};
  if (age.error) errors.age = age.error;
  if (value.error) errors.value = value.error;
  if (!draft.type) errors.type = "Selecione BST ou BTc.";
  if (age.value === null || value.value === null || !draft.type) {
    return { sample: null, errors };
  }
  return {
    sample: {
      ageHours: age.value,
      value: value.value,
      unit: "mg/dL",
      type: draft.type,
    },
    errors,
  };
}

export const PROTOCOL_LABELS: Record<NeonatalBilirubinInput["protocol"], string> = {
  aap: "AAP 2022",
  bhutani: "Bhutani",
  sbp: "SBP",
};

export const MEASURE_TYPE_LABELS: Record<NeonatalBilirubinInput["measureType"], string> = {
  bst: "Bilirrubina sérica total",
  btc: "Bilirrubina transcutânea",
};

export const AAP_RISK_FACTOR_LABELS: Record<keyof NeuroRiskFactors, string> = {
  isoimmune: "Doença hemolítica isoimune, deficiência de G6PD ou outra hemólise",
  sepsis: "Sepse",
  albumin: "Albumina < 3.0 g/dL",
  instability: "Instabilidade clínica significativa nas últimas 24 horas",
};

export const SBP_TERM_FACTORS = [
  ["isoimmune", "Doença hemolítica, deficiência de G6PD ou asfixia perinatal"],
  ["lethargy", "Letargia, instabilidade térmica, sepse ou acidose"],
  ["albumin", "Albumina sérica < 3 g/dL"],
] as const satisfies readonly (readonly [keyof EpiRiskFactors, string])[];

export const SBP_PRETERM_FACTORS = [
  ["hemolysis", "Doença hemolítica ou deficiência de G6PD"],
  ["lowAlbumin", "Albumina sérica < 2,5 g/dL"],
  ["rapidRise", "Aumento rápido da bilirrubina total"],
  [
    "clinicalInstability",
    "pH < 7,15, ventilação mecânica, sepse/meningite ou apneia/bradicardia com necessidade de ventilação ou drogas vasoativas nas últimas 24 horas",
  ],
] as const satisfies readonly (readonly [keyof EpiRiskFactors, string])[];

export const BHUTANI_ZONE_LABELS: Record<BhutaniZone, string> = {
  indeterminate: "Zona indeterminada",
  low: "Zona de Baixo Risco",
  lowInter: "Zona de Risco Intermediário-Baixo",
  highInter: "Zona de Risco Intermediário-Alto",
  high: "Zona de Alto Risco",
};

export const BHUTANI_ZONE_TITLES: Record<BhutaniZone, string> = {
  indeterminate: "Amostra próxima de uma linha do nomograma",
  low: "Zona de Baixo Risco (< P40)",
  lowInter: "Zona de Risco Intermediário-Baixo (P40–P75)",
  highInter: "Zona de Risco Intermediário-Alto (P75–P95)",
  high: "Zona de Alto Risco (≥ P95)",
};

export const SUSPENSION_STATUS_LABELS = {
  "not-applicable": "Suspensão não avaliada",
  continue: "Manter fototerapia",
  eligible: "Limiar de suspensão atingido",
  review: "Reavaliar a fototerapia em curso",
} as const;

export function getSuspensionBadgeLabel(
  status: keyof typeof SUSPENSION_STATUS_LABELS | null,
): string | null {
  if (status !== "eligible") {
    return null;
  }

  return SUSPENSION_STATUS_LABELS.eligible.toUpperCase();
}
