import { Option, Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import type { FormInputResult } from "../index";
import { parseSchemaForm } from "../index";

import {
  camIcuInputSchema,
  camIcuRassScoreSchema,
  type CamIcuInput,
} from "@pluma/medcalc-core/apps/critical-care-sepsis/sedation-delirium/modes/cam-icu-delirium/schema";
const rassOptions = [
  { value: "-5", label: "-5 Inacordável" },
  { value: "-4", label: "-4 Sedação profunda" },
  { value: "-3", label: "-3 Sedação moderada" },
  { value: "-2", label: "-2 Sedação leve" },
  { value: "-1", label: "-1 Sonolento" },
  { value: "0", label: "0 Alerta e calmo" },
  { value: "1", label: "+1 Inquieto" },
  { value: "2", label: "+2 Agitado" },
  { value: "3", label: "+3 Muito agitado" },
  { value: "4", label: "+4 Combativo" },
];

export const fields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "rassScore",
    label: "RASS atual",
    placeholder: "Selecione o RASS",
    options: rassOptions,
  },
  {
    kind: "yes-no",
    name: "hasAcuteChangeOrFluctuation",
    label: "Mudança aguda ou curso flutuante nas últimas 24 h?",
  },
  {
    kind: "integer",
    name: "saveAhaartErrorCount",
    label: "Feature 2: erros no teste ABADBADAAI",
    min: 0,
    max: 10,
    helper:
      "Diga “ABADBADAAI”, uma letra por segundo, e peça para apertar sua mão em cada A. Conte omissões de A e apertos em outras letras; 3 ou mais erros tornam a feature 2 positiva.",
  },
  {
    kind: "integer",
    name: "disorganizedThinkingErrorCount",
    label: "Feature 4: erros nas 4 perguntas + comando",
    min: 0,
    max: 5,
    helper:
      "Pergunte: “O açúcar é doce?”, “Os peixes vivem na água?”, “O sorvete é quente?” e “As formigas são do tamanho de um elefante?”. Depois mostre dois dedos e peça para repetir com a outra mão (ou acrescentar um dedo se não puder mover ambos os braços). Conte cada resposta errada e 1 erro se não completar os dois passos; 2 ou mais erros tornam a feature 4 positiva.",
  },
];

export function buildInput(form: SimpleFormState): CamIcuInput | null {
  return parseInput(form).input;
}

const [unassessableInputSchema, assessableInputSchema] = camIcuInputSchema.members;
const rassFields = fields.filter(({ name }) => name === "rassScore");
const unassessableFields = rassFields.map(({ name }) => name);
const rassInputSchema = Schema.Struct({ rassScore: camIcuRassScoreSchema });
const numericSelects = ["rassScore"];

export function parseInput(form: SimpleFormState): FormInputResult<CamIcuInput> {
  const rass = parseSchemaForm(form, rassFields, rassInputSchema, { numericSelects });
  if (
    rass.input &&
    Option.isSome(Schema.decodeUnknownOption(unassessableInputSchema)(rass.input))
  ) {
    return {
      ...parseSchemaForm(form, rassFields, unassessableInputSchema, { numericSelects }),
      activeFieldNames: unassessableFields,
    };
  }
  return parseSchemaForm(form, fields, assessableInputSchema, { numericSelects });
}
