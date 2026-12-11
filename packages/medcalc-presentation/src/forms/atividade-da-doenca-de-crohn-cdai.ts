import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  cdaiInputSchema,
  type AbdominalMass,
  type CdaiInput,
} from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/atividade-da-doenca-de-crohn-cdai/schema";

const abdominalMassOptions: { value: AbdominalMass; label: string }[] = [
  { value: "none", label: "Ausente" },
  { value: "questionable", label: "Duvidosa" },
  { value: "definite", label: "Definida" },
];

export const cdaiFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "isAdult",
    label: "Paciente com 18 anos ou mais?",
    helper: "Esta implementação do CDAI clássico é restrita a adultos.",
    placeholder: "Confirme a faixa etária...",
  },
  {
    kind: "integer",
    name: "liquidStoolsSevenDays",
    label: "Evacuações líquidas",
    helper: "Total de evacuações líquidas ou amolecidas em 7 dias.",
    min: 0,
    step: 1,
  },
  {
    kind: "integer",
    name: "abdominalPainSevenDaySum",
    label: "Soma da dor abdominal",
    helper: "Some 7 avaliações diárias: 0 ausente, 1 leve, 2 moderada, 3 intensa.",
    min: 0,
    max: 21,
    step: 1,
  },
  {
    kind: "integer",
    name: "wellbeingSevenDaySum",
    label: "Soma do bem-estar",
    helper: "Some 7 avaliações diárias: 0 bem, 1 pouco abaixo, 2 ruim, 3 muito ruim, 4 péssimo.",
    min: 0,
    max: 28,
    step: 1,
  },
  {
    kind: "integer",
    name: "complicationsCount",
    label: "Grupos de complicações presentes",
    helper:
      "Conte no máximo 1 por grupo: (1) artrite/artralgia; (2) irite/uveíte; (3) eritema nodoso, pioderma gangrenoso ou aftas; (4) fissura, fístula ou abscesso anal; (5) outra fístula; (6) febre >37,8 °C.",
    min: 0,
    max: 6,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "hasAntidiarrhealUse",
    label: "Difenoxilato ou loperamida para diarreia?",
    helper:
      "O domínio clássico pontua especificamente uso de difenoxilato ou loperamida para diarreia.",
    placeholder: "Selecione o uso",
  },
  {
    kind: "select",
    name: "abdominalMass",
    label: "Massa abdominal",
    placeholder: "Selecione a massa",
    options: abdominalMassOptions,
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo para hematócrito de referência",
    placeholder: "Selecione o sexo",
    options: [
      { value: "female", label: "Feminino" },
      { value: "male", label: "Masculino" },
    ],
  },
  {
    kind: "number",
    name: "hematocritPercent",
    label: "Hematócrito",
    unit: "%",
    min: 0.1,
    max: 100,
    step: 0.1,
  },
  { kind: "number", name: "currentWeightKg", label: "Peso atual", unit: "kg", min: 1, step: 0.1 },
  {
    kind: "number",
    name: "standardWeightKg",
    label: "Peso corporal padrão/ideal",
    helper:
      "Use o peso padrão esperado para sexo e altura conforme a tabela/nomograma adotado; não substitua automaticamente pelo peso habitual.",
    unit: "kg",
    min: 1,
    step: 0.1,
  },
];

export function buildCdaiInput(form: SimpleFormState): CdaiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, cdaiFields, cdaiInputSchema);
}
