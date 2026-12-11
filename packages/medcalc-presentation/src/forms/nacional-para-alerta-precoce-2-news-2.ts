import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  news2InputSchema,
  type News2Input,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/schema";

const news2Spo2ScaleOptions = [
  { value: "scale-1", label: "Escala 1 (padrão)" },
  { value: "scale-2", label: "Escala 2 (hipercapnia confirmada; alvo 88-92%)" },
];

const news2ConsciousnessOptions = [
  { value: "alert", label: "Alerta" },
  { value: "new-confusion", label: "Nova confusão" },
  { value: "voice", label: "Resposta à voz" },
  { value: "pain", label: "Resposta à dor" },
  { value: "unresponsive", label: "Irresponsivo" },
];

const scale2QualificationFields = [
  "hasBloodGasConfirmedHypercapnicRespiratoryFailure",
  "hasDocumentedScale2Decision",
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    section: "Elegibilidade e contexto",
    label: "Idade",
    min: 16,
    max: 130,
    unit: "anos",
    placeholder: "65",
  },
  {
    kind: "yes-no",
    booleanPolicy: "required-explicit",
    name: "isPregnant",
    section: "Elegibilidade e contexto",
    label: "Gestação atual",
  },
  {
    kind: "yes-no",
    booleanPolicy: "required-explicit",
    name: "hasSpinalCordInjury",
    section: "Elegibilidade e contexto",
    label: "Lesão medular",
    helper: "NEWS2 pode ser pouco confiável, sobretudo em tetraplegia ou paraplegia alta.",
  },
  {
    kind: "number",
    name: "respiratoryRate",
    section: "Respiração e oxigenação",
    label: "Frequência respiratória",
    min: 0,
    unit: "irpm",
    placeholder: "16",
  },
  {
    kind: "number",
    name: "oxygenSaturationPercent",
    section: "Respiração e oxigenação",
    label: "SpO₂",
    min: 0,
    max: 100,
    step: 0.1,
    unit: "%",
    placeholder: "98",
  },
  {
    kind: "select",
    name: "spo2Scale",
    section: "Respiração e oxigenação",
    label: "Escala SpO₂",
    options: news2Spo2ScaleOptions,
    clearFieldsOnChange: scale2QualificationFields,
  },
  {
    kind: "yes-no",
    name: "hasBloodGasConfirmedHypercapnicRespiratoryFailure",
    section: "Respiração e oxigenação",
    label: "Insuficiência hipercápnica confirmada por gasometria atual ou prévia",
    helper: "Obrigatório somente para usar a Escala 2.",
  },
  {
    kind: "yes-no",
    name: "hasDocumentedScale2Decision",
    section: "Respiração e oxigenação",
    label: "Decisão clínica para Escala 2 e alvo 88-92% documentada no prontuário",
    helper: "Obrigatório somente para usar a Escala 2.",
  },
  {
    kind: "yes-no",
    name: "supplementalOxygen",
    section: "Respiração e oxigenação",
    label: "Oxigênio suplementar",
  },
  {
    kind: "number",
    name: "temperatureC",
    section: "Hemodinâmica, consciência e temperatura",
    label: "Temperatura",
    min: 0,
    step: 0.1,
    unit: "°C",
    placeholder: "37",
  },
  {
    kind: "number",
    name: "systolicBp",
    section: "Hemodinâmica, consciência e temperatura",
    label: "PAS",
    min: 0,
    unit: "mmHg",
    placeholder: "120",
  },
  {
    kind: "number",
    name: "heartRate",
    section: "Hemodinâmica, consciência e temperatura",
    label: "Frequência cardíaca",
    min: 0,
    unit: "bpm",
    placeholder: "70",
  },
  {
    kind: "select",
    name: "consciousness",
    section: "Hemodinâmica, consciência e temperatura",
    label: "Consciência",
    options: news2ConsciousnessOptions,
    helper:
      "Se não for possível confirmar se a confusão é nova ou habitual, considere-a nova até avaliação.",
  },
];

export function buildInput(form: SimpleFormState): News2Input | null {
  return parseInput(form).input;
}

const scale1Fields = fields.filter(({ name }) => !scale2QualificationFields.includes(name));
const scale1FieldNames = scale1Fields.map(({ name }) => name);

export function parseInput(form: SimpleFormState) {
  if (form["spo2Scale"] === "scale-2") return parseSchemaForm(form, fields, news2InputSchema);
  return {
    ...parseSchemaForm(form, scale1Fields, news2InputSchema),
    activeFieldNames: scale1FieldNames,
  };
}
