import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import { toJsonSchema } from "@medsuite/contracts/schema-export";
import { generateText, jsonSchema, NoObjectGeneratedError, Output, dynamicTool, stepCountIs } from "ai";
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
    readonly signal?: AbortSignal;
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
    try: async (effectSignal) => {
      const abortSignal = options?.signal
        ? AbortSignal.any([effectSignal, options.signal])
        : effectSignal;
      abortSignal.throwIfAborted();
      const run = (repair: boolean) =>
        generateText({
          model,
          system: repair
            ? system +
              "\nA resposta anterior não respeitou o formato. Retorne apenas o objeto JSON conforme o esquema. Omita dados não confirmados; não invente identificadores."
            : system,
          prompt,
          output,
          abortSignal,
          ...(options?.maxOutputTokens !== undefined
            ? { maxOutputTokens: options.maxOutputTokens }
            : {}),
          maxRetries: 1,
          telemetry: { isEnabled: false },
        });
      try {
        return (await run(false)).output;
      } catch (error) {
        abortSignal.throwIfAborted();
        if (!NoObjectGeneratedError.isInstance(error)) throw error;
        return (await run(true)).output;
      }
    },
    catch: (error) =>
      error instanceof ZdrPolicyViolationError
        ? error
        : new AiPipelineError({ message: "Falha ao obter uma resposta válida do modelo." }),
  });
}

export const selectedIds = Schema.Struct({ ids: Schema.Array(Schema.String) });

// Native SDK tool execution is bound to the one selected calculator. The
// model cannot select another instrument or write clinical state.
export function requestCalculatorTool<A, I, R, E>(
  model: Exclude<Parameters<typeof generateText>[0]["model"], string>,
  schema: Schema.Codec<A, I>,
  system: string,
  prompt: string,
  execute: (input: A) => Effect.Effect<R, E>,
) {
  return Effect.tryPromise({
    try: async (abortSignal) => {
      let output: R | undefined;
      let invoked = false;
      const decode = Schema.decodeUnknownResult(schema, { onExcessProperty: "ignore" });
      const inputSchema = jsonSchema<unknown>(toJsonSchema(schema), {
        validate(value) {
          const parsed = decode(value);
          return parsed._tag === "Success"
            ? { success: true, value: parsed.success }
            : { success: false, error: new Error("Entrada inválida.") };
        },
      });
      await generateText({
        model,
        system:
          system +
          "\nUse a ferramenta calcular exatamente uma vez, mesmo quando faltarem dados. O resultado oficial vem da ferramenta; não calcule por conta própria.",
        prompt,
        abortSignal,
        maxOutputTokens: 3500,
        maxRetries: 0,
        telemetry: { isEnabled: false },
        tools: {
          calcular: dynamicTool({
            description:
              "Avalia as entradas documentadas na calculadora selecionada. Retorna resultado formal ou campos pendentes; não grava prontuário.",
            inputSchema,
            execute: async (input, options) => {
              if (invoked) throw new Error("Somente uma execução por proposta.");
              invoked = true;
              output = await Effect.runPromise(
                execute(Schema.decodeUnknownSync(schema, { onExcessProperty: "ignore" })(input)),
                {
                  signal: options.abortSignal ?? abortSignal,
                },
              );
              return output;
            },
          }),
        },
        toolChoice: { type: "tool", toolName: "calcular" },
        stopWhen: stepCountIs(2),
        prepareStep: ({ stepNumber }) =>
          stepNumber > 0 ? { toolChoice: "none" as const, activeTools: [] } : {},
      });
      if (output === undefined) throw new Error("A ferramenta não retornou resultado.");
      return output;
    },
    catch: (error) =>
      error instanceof ZdrPolicyViolationError
        ? error
        : new AiPipelineError({
            message:
              "Não foi possível executar a calculadora por chamada de ferramenta. Verifique o suporte do provedor.",
          }),
  });
}
