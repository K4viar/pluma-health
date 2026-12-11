import { toJsonSchema } from "@pluma/contracts/schema-export";
import type { Schema } from "effect";
import { portedSchemas } from "./ported-schemas";
import type { CalculatorId } from "./registry";

export function getCalculatorInputSchema(id: CalculatorId): Schema.Codec<unknown, unknown> {
  return portedSchemas[id];
}

export function getCalculatorInputJsonSchema(
  id: CalculatorId,
  target: "draft-07" | "draft-2020-12" = "draft-2020-12",
) {
  return {
    ...toJsonSchema(getCalculatorInputSchema(id), {
      target: target === "draft-07" ? "jsonSchema7" : "jsonSchema2020-12",
      onExcessProperty: "ignore",
      generateDescriptions: false,
    }),
    type: "object" as const,
  };
}
