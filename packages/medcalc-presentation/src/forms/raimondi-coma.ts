import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  raimondiComaInputSchema,
  type RaimondiComaInput,
} from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/raimondi-coma/schema";

const componentOptionsSchema = Schema.Struct({
  oneOf: Schema.Array(
    Schema.Union([
      Schema.Struct({ const: Schema.Finite.check(Schema.isInt()), title: Schema.String }),
      Schema.Struct({ const: Schema.Literal("not-testable") }),
    ]),
  ),
});

const definitionSchema = Schema.Struct({
  properties: Schema.Struct({
    ocular: componentOptionsSchema,
    verbalRespiration: componentOptionsSchema,
    motor: componentOptionsSchema,
  }),
});

export const raimondiComaFields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageMonths",
    label: "Idade no momento do TCE",
    min: 1,
    max: 36,
    step: 1,
    unit: "meses",
  },
  {
    kind: "checkbox",
    name: "closedHeadInjury",
    label: "Traumatismo craniano fechado confirmado (população original)",
  },
  {
    kind: "select",
    name: "ocular",
    label: "Resposta ocular",
    placeholder: "Selecione a resposta ocular",
    options: [],
    helper: "Se trauma ocular ou outro fator impedir o exame, use NT; o total ficará indisponível.",
  },
  {
    kind: "select",
    name: "verbalRespiration",
    label: "Choro/respiração",
    placeholder: "Selecione choro/respiração",
    options: [],
    helper:
      "Intubação não é pontuada por si: registre o choro/padrão respiratório observável ou NT se impossível.",
  },
  {
    kind: "select",
    name: "motor",
    label: "Resposta motora",
    placeholder: "Selecione a resposta motora",
    options: [],
    helper: "Sedação ou bloqueio neuromuscular que impeça a resposta deve ser registrado como NT.",
  },
];

export function raimondiComaFieldsFromSchema(inputSchema: unknown): SimpleCalculatorField[] {
  const { properties } = Schema.decodeUnknownSync(definitionSchema)(inputSchema);
  return raimondiComaFields.map((field) => {
    if (field.kind !== "select") return field;
    const name = field.name;
    if (name !== "ocular" && name !== "verbalRespiration" && name !== "motor")
      throw new Error(`Componente de Raimondi desconhecido: ${name}`);
    return {
      ...field,
      options: properties[name].oneOf.map((option) =>
        "title" in option
          ? { value: String(option.const), label: `${option.const} - ${option.title}` }
          : { value: option.const, label: "NT - não testável; documentar o impedimento" },
      ),
    };
  });
}

export function buildRaimondiComaInput(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): RaimondiComaInput | null {
  return parseInput(form, fields).input;
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, raimondiComaInputSchema, {
    numericSelects: ["ocular", "verbalRespiration", "motor"],
    numericSelectSentinels: {
      ocular: ["not-testable"],
      verbalRespiration: ["not-testable"],
      motor: ["not-testable"],
    },
  });
}
