import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  newBallardInputSchema,
  neuromuscularNames,
  physicalNames,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/new-ballard-score/schema";

const scoreNames = [...neuromuscularNames, ...physicalNames];
const optionSchema = Schema.Struct({
  title: Schema.String,
  oneOf: Schema.Array(
    Schema.Struct({ const: Schema.Finite.check(Schema.isInt()), title: Schema.String }),
  ).check(Schema.isMinLength(1)),
});
const descriptorSchema = Schema.Struct({
  properties: Schema.Struct(Object.fromEntries(scoreNames.map((name) => [name, optionSchema]))),
});

export function newBallardFieldsFromSchema(inputSchema: unknown): SimpleCalculatorField[] {
  const { properties } = Schema.decodeUnknownSync(descriptorSchema)(inputSchema);
  const item = (name: string, section: string): SimpleCalculatorField => {
    const property = properties[name];
    if (!property) throw new Error(`Opções indisponíveis para ${name}.`);
    return {
      kind: "select",
      name,
      section,
      label: property.title,
      placeholder: "Selecione o achado observado",
      options: property.oneOf.map(({ const: value, title }) => ({
        value: String(value),
        label: `${value} · ${title}`,
      })),
    };
  };
  return [
    {
      kind: "number",
      name: "postnatalHours",
      label: "Idade pós-natal no exame",
      min: 0,
      unit: "h",
    },
    ...neuromuscularNames.map((name) => item(name, "Maturidade neuromuscular")),
    ...physicalNames.map((name) => item(name, "Maturidade física")),
  ];
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, newBallardInputSchema, { numericSelects: scoreNames });
}
