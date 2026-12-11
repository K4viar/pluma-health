import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  sevilleInputSchema,
  type SevilleInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sevilla-candidemia/schema";

export const sevilleYesNoOptions = [
  { value: "yes", label: "Sim" },
  { value: "no", label: "Não" },
];

export const sevilleFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "candidaColonization",
    label: "Colonização por Candida",
    placeholder: "Selecione...",
    options: [
      { value: "absent", label: "Ausente" },
      { value: "one-or-two-sites", label: "1-2 sítios" },
      { value: "three-or-more-sites", label: "3 ou mais sítios" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasCandiduriaGreaterThan10kCfuMl",
    label: "Candidúria >10⁴ UFC/mL",
    placeholder: "Selecione...",
  },
  {
    kind: "select",
    name: "icuStay",
    label: "Tempo de UTI",
    placeholder: "Selecione...",
    options: [
      { value: "less-than-7-days", label: "<7 dias" },
      { value: "7-to-15-days", label: "7-15 dias" },
      { value: "more-than-15-days", label: ">15 dias" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasBroadSpectrumAntibioticsLongerThan7Days",
    label: "Antibiótico amplo espectro por >7 dias",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasApacheIiGreaterThan15AtIcuAdmission",
    label: "APACHE II na admissão à UTI >15",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasMajorAbdominalSurgeryOrPancreatitis",
    label: "Cirurgia abdominal maior ou pancreatite",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasHemodialysisOrContinuousHemodiafiltration",
    label: "Hemodiálise ou hemodiafiltração contínua",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasPrednisoneEquivalentGreaterThan500MgPast15Days",
    label: "Prednisona-equivalente >500 mg nos 15 dias prévios",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasAtLeastTwoInvasiveDevices",
    label: "Pelo menos 2 dispositivos invasivos",
    helper: "Inclua ventilação mecânica, cateteres, sondas e drenos.",
    placeholder: "Selecione...",
  },
  {
    kind: "yes-no",
    name: "hasParenteralNutrition",
    label: "Nutrição parenteral",
    placeholder: "Selecione...",
  },
  {
    kind: "select",
    name: "clinicalStatus",
    label: "Estado clínico atual",
    helper:
      "Definições históricas Sepsis-2: sepse = infecção + SIRS; sepse grave = sepse com disfunção orgânica, hipoperfusão ou hipotensão.",
    placeholder: "Selecione...",
    options: [
      { value: "asymptomatic", label: "Assintomático" },
      { value: "sepsis", label: "Sepse" },
      { value: "severe-sepsis", label: "Sepse grave (Sepsis-2)" },
      { value: "septic-shock", label: "Choque séptico" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasImprovementAfterVascularAccessRemoval",
    label: "Melhora após retirada do acesso vascular",
    placeholder: "Selecione...",
  },
];

export function buildSevilleInput(form: SimpleFormState): SevilleInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, sevilleFields, sevilleInputSchema);
}
