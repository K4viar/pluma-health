import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  rsiDosingInputSchema,
  type RsiDosingInput,
  type RsiWeightBasis,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    placeholder: "Adulto ≥18",
    helper:
      "Este suporte é somente para adultos (18–120 anos); não use para crianças, neonatos ou adolescentes.",
    min: 18,
    max: 120,
    step: 1,
    unit: "anos",
  },
  {
    kind: "select",
    name: "medication",
    label: "Medicamento",
    placeholder: "Selecione o medicamento",
    helper:
      "Use o peso indicado para o agente escolhido. Compare todos apenas quando o protocolo utilizar o mesmo peso para os cinco.",
    options: [
      { value: "etomidate", label: "Etomidato" },
      { value: "ketamine", label: "Cetamina" },
      { value: "propofol", label: "Propofol" },
      { value: "succinylcholine", label: "Succinilcolina" },
      { value: "rocuronium", label: "Rocurônio" },
      { value: "all", label: "Todos, com o mesmo peso confirmado para os cinco" },
    ],
  },
  {
    kind: "number",
    name: "weightKg",
    label: "Peso usado no cálculo",
    placeholder: "70",
    helper:
      "Informe um peso positivo em kg que o protocolo define para a dose. Não há conversão automática para peso ideal ou ajustado nem teto universal de peso.",
    min: 0,
    step: 0.1,
    unit: "kg",
  },
  {
    kind: "select",
    name: "weightBasis",
    label: "Base do peso informado",
    placeholder: "Selecione a base do peso",
    helper:
      "O painel não escolhe o escalar por fármaco. Informe o peso que o protocolo escolhido determina (PCT, ideal, ajustado ou outro) e não reutilize o total sem confirmar essa escolha para cada agente.",
    options: [
      { value: "total-body-weight", label: "Peso corporal total (PCT), se o protocolo indicar" },
      { value: "protocol-defined", label: "Peso ideal/ajustado ou outro definido pelo protocolo" },
    ],
  },
  {
    kind: "yes-no",
    name: "rsiSafetyConfirmed",
    label: "Indicação e preparo da RSI confirmados?",
    helper:
      "Marque “Sim” somente se a RSI for apropriada e houver equipe treinada, monitorização, oxigênio/ventilação, acesso IV e plano/material de resgate disponíveis.",
  },
];

export function buildInput(form: SimpleFormState): RsiDosingInput | null {
  return parseInput(form).input;
}

export type RsiWeightBasisValue = RsiWeightBasis;

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, rsiDosingInputSchema);
}
