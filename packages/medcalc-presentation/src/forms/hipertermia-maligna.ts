import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  malignantHyperthermiaInputSchema,
  type MalignantHyperthermiaInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/hipertermia-maligna/schema";

const definitionSchema = Schema.Struct({
  properties: Schema.Record(
    Schema.String,
    Schema.Union([
      Schema.Struct({ title: Schema.String, type: Schema.Literal("boolean") }),
      Schema.Struct({
        title: Schema.String,
        oneOf: Schema.Array(
          Schema.Struct({
            const: Schema.Union([Schema.String, Schema.Boolean]),
            title: Schema.String,
          }),
        ).check(Schema.isMinLength(1)),
      }),
    ]),
  ),
});

export function malignantHyperthermiaFieldsFromSchema(
  inputSchema: unknown,
): SimpleCalculatorField[] {
  const { properties } = Schema.decodeUnknownSync(definitionSchema)(inputSchema);
  return Object.entries(properties).map(([name, definition]) => {
    if ("type" in definition) return { kind: "yes-no", name, label: definition.title };
    return {
      kind: "select",
      name,
      label: definition.title,
      placeholder: definition.oneOf[0]?.title === "Ausente" ? "Ausente" : "Selecione",
      options: definition.oneOf.map((option) => ({
        value: typeof option.const === "string" ? option.const : option.const ? "yes" : "no",
        label: option.title,
      })),
    };
  });
}

export function buildInput(
  form: SimpleFormState,
  fields: readonly SimpleCalculatorField[],
): MalignantHyperthermiaInput | null {
  return parseInput(form, fields).input;
}

export function parseInput(form: SimpleFormState, fields: readonly SimpleCalculatorField[]) {
  return parseSchemaForm(form, fields, malignantHyperthermiaInputSchema, {
    booleanSelects: ["hasBaseDeficitOver8", "hasArterialPhBelow725"],
  });
}
