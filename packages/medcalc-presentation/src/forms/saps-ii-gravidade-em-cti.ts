import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  sapsIiInputSchema,
  type SapsIiInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/saps-ii-gravidade-em-cti/schema";

const sapsIiChronicDiseaseOptions = [
  { value: "none", label: "Nenhuma" },
  { value: "metastatic-cancer", label: "Câncer metastático" },
  { value: "hematologic-malignancy", label: "Malignidade hematológica" },
  { value: "aids", label: "AIDS" },
];

const sapsIiAdmissionTypeOptions = [
  { value: "scheduled-surgical", label: "Cirúrgica programada ≥24 h antes" },
  { value: "medical", label: "Clínica" },
  {
    value: "unscheduled-surgical",
    label: "Cirúrgica não programada ou UTI pós-operatória imprevista",
  },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    section: "Contexto e sinais vitais",
    label: "Idade",
    min: 18,
    unit: "anos",
    placeholder: "18",
  },
  {
    kind: "select",
    name: "admissionType",
    section: "Contexto e sinais vitais",
    label: "Tipo de admissão",
    helper:
      "Programada: cirurgia e UTI previstas ≥24 h antes. Não programada inclui cirurgia decidida <24 h antes ou UTI pós-operatória imprevista.",
    options: sapsIiAdmissionTypeOptions,
  },
  {
    kind: "number",
    name: "heartRateBpm",
    section: "Contexto e sinais vitais",
    label: "Frequência cardíaca",
    min: 0,
    step: 1,
    unit: "bpm",
    placeholder: "80",
  },
  {
    kind: "number",
    name: "systolicBpMmHg",
    section: "Contexto e sinais vitais",
    label: "Pressão arterial sistólica",
    min: 0,
    step: 1,
    unit: "mmHg",
    placeholder: "120",
  },
  {
    kind: "number",
    name: "temperatureC",
    section: "Contexto e sinais vitais",
    label: "Temperatura máxima",
    min: 0,
    step: 0.1,
    unit: "°C",
    placeholder: "37",
  },
  {
    kind: "yes-no",
    name: "isMechanicallyVentilated",
    section: "Contexto e sinais vitais",
    label: "Ventilação mecânica ou CPAP nas últimas 24 h",
    clearFieldsOnChange: ["pao2Fio2Ratio"],
  },
  {
    kind: "number",
    name: "pao2Fio2Ratio",
    section: "Contexto e sinais vitais",
    label: "Relação PaO2/FiO2",
    helper: "Obrigatória apenas se houve ventilação mecânica ou CPAP nas últimas 24 h.",
    min: 0,
    step: 1,
    placeholder: "250",
  },
  {
    kind: "number",
    name: "bloodUreaNitrogenMgDl",
    section: "Laboratório e débito urinário",
    label: "Ureia nitrogenada (BUN)",
    helper:
      "Informe BUN, não ureia total. Se o laboratório reporta ureia em mg/dL, multiplique por 0,467.",
    min: 0,
    step: 1,
    unit: "mg/dL",
    placeholder: "10",
  },
  {
    kind: "number",
    name: "urineOutputMlDay",
    section: "Laboratório e débito urinário",
    label: "Diurese em 24 horas",
    min: 0,
    step: 10,
    unit: "mL",
    placeholder: "1200",
    helper: "Ex.: 1200 (sem ponto de milhar).",
  },
  {
    kind: "number",
    name: "sodiumMEqL",
    section: "Laboratório e débito urinário",
    label: "Sódio",
    min: 0,
    step: 1,
    unit: "mEq/L",
    placeholder: "140",
  },
  {
    kind: "number",
    name: "potassiumMEqL",
    section: "Laboratório e débito urinário",
    label: "Potássio",
    min: 0,
    step: 0.1,
    unit: "mEq/L",
    placeholder: "4",
  },
  {
    kind: "number",
    name: "bicarbonateMEqL",
    section: "Laboratório e débito urinário",
    label: "Bicarbonato",
    min: 0,
    step: 1,
    unit: "mEq/L",
    placeholder: "24",
  },
  {
    kind: "number",
    name: "bilirubinMgDl",
    section: "Laboratório e débito urinário",
    label: "Bilirrubina",
    min: 0,
    step: 0.1,
    unit: "mg/dL",
    placeholder: "0.8",
  },
  {
    kind: "number",
    name: "whiteBloodCell10e3PerUl",
    section: "Laboratório e débito urinário",
    label: "Leucócitos",
    min: 0,
    step: 0.1,
    unit: "10^3/uL",
    placeholder: "8",
  },
  {
    kind: "number",
    name: "glasgowComaScale",
    section: "Consciência e comorbidades",
    label: "Glasgow pré-sedação/paralisia",
    helper: "Use o menor valor confiável anterior à sedação ou ao bloqueio neuromuscular.",
    min: 3,
    max: 15,
    step: 1,
    placeholder: "15",
  },
  {
    kind: "select",
    name: "chronicDisease",
    section: "Consciência e comorbidades",
    label: "Doença crônica",
    helper:
      "Se houver mais de uma categoria, selecione a de maior pontuação; não some as categorias.",
    options: sapsIiChronicDiseaseOptions,
  },
];

export function buildInput(form: SimpleFormState): SapsIiInput | null {
  return parseInput(form).input;
}

const nonVentilatedFieldNames = fields
  .filter(({ name }) => name !== "pao2Fio2Ratio")
  .map(({ name }) => name);

export function parseInput(form: SimpleFormState) {
  const isVentilated = form["isMechanicallyVentilated"] === "yes";
  const parsed = parseSchemaForm(form, fields, sapsIiInputSchema, {
    optionalFields: isVentilated ? [] : ["pao2Fio2Ratio"],
    mapInput: ({ pao2Fio2Ratio, ...required }) => ({
      ...required,
      ...(pao2Fio2Ratio === undefined ? {} : { pao2Fio2Ratio }),
    }),
  });
  return isVentilated ? parsed : { ...parsed, activeFieldNames: nonVentilatedFieldNames };
}
