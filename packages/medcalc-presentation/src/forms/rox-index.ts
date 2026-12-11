import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";
import { roxInputSchema } from "@pluma/medcalc-core/apps/respiratory-oxygenation/rox-index/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "context",
    label: "Contexto de aplicação",
    options: [
      {
        value: "adult-pneumonia-hfnc",
        label: "Adulto com pneumonia e insuficiência respiratória hipoxêmica em CNAF",
      },
      { value: "other", label: "Outro contexto ou informação desconhecida" },
    ],
  },
  {
    kind: "number",
    name: "spo2Percent",
    label: "SpO₂ medida",
    unit: "%",
    min: 50,
    max: 100,
    helper:
      "Use porcentagem (ex.: 95), não fração. O formulário aceita 50–100%; valores fora dessa faixa não geram classificação.",
  },
  {
    kind: "number",
    name: "fio2Percent",
    label: "FiO₂ configurada na CNAF",
    unit: "%",
    min: 21,
    max: 100,
    helper: "Use 50 para FiO₂ de 50%, não 0,50. A conversão para fração é feita pelo cálculo.",
  },
  {
    kind: "number",
    name: "respiratoryRate",
    label: "Frequência respiratória",
    unit: "irpm",
    min: 1,
    max: 100,
  },
  {
    kind: "select",
    name: "timeHours",
    label: "Momento após o início da CNAF",
    helper:
      "Selecione a medição feita em 2, 6 ou 12 horas. Não arredonde outro horário para aplicar estes cortes.",
    options: [
      { value: "2", label: "2 horas" },
      { value: "6", label: "6 horas" },
      { value: "12", label: "12 horas" },
    ],
  },
];
export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, roxInputSchema);
}
