import { Schema, Struct } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  lawtonInputSchema,
  type LawtonInput,
} from "@pluma/medcalc-core/apps/functional-palliative/functional-performance-status/modes/lawton/schema";

const domainKey = Schema.Literals(Struct.keys(lawtonInputSchema.fields));
const lawtonFormDescriptor = Schema.Struct({
  required: Schema.Array(domainKey)
    .check(
      Schema.isMinLength(domainKey.literals.length),
      Schema.isMaxLength(domainKey.literals.length),
    )
    .check(
      Schema.makeFilter((keys) =>
        new Set(keys).size === keys.length ? undefined : "Invalid input",
      ),
    ),
  properties: Schema.Record(
    domainKey,
    Schema.Struct({
      title: Schema.String,
      oneOf: Schema.Array(Schema.Struct({ const: Schema.String, title: Schema.String })).check(
        Schema.isMinLength(1),
      ),
    }),
  ),
});

export function lawtonFieldsFromSchema(inputSchema: unknown): SimpleCalculatorField[] {
  const { required, properties } = Schema.decodeUnknownSync(lawtonFormDescriptor)(inputSchema);
  return required.map((name) => ({
    kind: "select",
    name,
    label: properties[name].title,
    placeholder: "Selecione o maior nível funcional",
    options: properties[name].oneOf.map(({ const: value, title }) => ({ value, label: title })),
  }));
}

export function buildLawtonInput(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): LawtonInput | null {
  return parseInput(form, fields).input;
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, lawtonInputSchema);
}
