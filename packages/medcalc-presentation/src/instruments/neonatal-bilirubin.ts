import type {
  NeonatalBilirubinInput,
  NeuroRiskFactors,
  EpiRiskFactors,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/schema";
import type { BhutaniZone } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/types";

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
