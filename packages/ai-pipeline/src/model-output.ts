import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import { toJsonSchema } from "@medsuite/contracts/schema-export";
import { generateText, jsonSchema, Output } from "ai";
import { Effect, Schema } from "effect";

export class AiPipelineError extends Schema.TaggedError<AiPipelineError>()("AiPipelineError", {
  message: Schema.String,
}) {}

export function requestObject<A, I>(
  model: Exclude<Parameters<typeof generateText>[0]["model"], string>,
  schema: Schema.Codec<A, I>,
  system: string,
  prompt: string,
  options?: {
    readonly maxOutputTokens?: number;
    readonly stripUnknownFields?: boolean;
  },
) {
  const decode = Schema.decodeUnknownResult(schema, {
    onExcessProperty: options?.stripUnknownFields ? "ignore" : "error",
  });
  const output = Output.object({
    schema: jsonSchema<A>(toJsonSchema(schema), {
      validate(value) {
        const result = decode(value);
        return result._tag === "Success"
          ? { success: true, value: result.success }
          : { success: false, error: new AiPipelineError({ message: "Resposta de IA inválida." }) };
      },
    }),
  });
  return Effect.tryPromise({
    try: async (abortSignal) =>
      (
        await generateText({
          model,
          system,
          prompt,
          output,
          abortSignal,
          ...(options?.maxOutputTokens !== undefined
            ? { maxOutputTokens: options.maxOutputTokens }
            : {}),
          maxRetries: 0,
          telemetry: { isEnabled: false },
        })
      ).output,
    catch: (error) =>
      error instanceof ZdrPolicyViolationError
        ? error
        : new AiPipelineError({ message: "Falha ao obter uma resposta válida do modelo." }),
  });
}

export const selectedIds = Schema.Struct({ ids: Schema.Array(Schema.String) });
