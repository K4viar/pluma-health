import { ZdrPolicyViolationError } from "@pluma/contracts/primitives/errors";
import { toJsonSchema } from "@pluma/contracts/schema-export";
import {
  dynamicTool,
  generateText,
  InvalidToolInputError,
  jsonSchema,
  NoObjectGeneratedError,
  NoSuchToolError,
  Output,
  stepCountIs,
  ToolChoiceViolationError,
  type JSONSchema7,
  type ModelMessage,
} from "ai";
import { Cause, Effect, Exit, Schema } from "effect";

export class AiPipelineError extends Schema.TaggedError<AiPipelineError>()("AiPipelineError", {
  message: Schema.String,
  code: Schema.optional(Schema.Literal("score_router_unconfigured")),
}) {}

const compactJsonRule =
  "\nResponda JSON compacto em uma linha, sem recuos ou espaços extras entre elementos; preserve integralmente o conteúdo dos textos e omita campos opcionais ausentes.";

export function requestObject<A, I>(
  model: Exclude<Parameters<typeof generateText>[0]["model"], string>,
  schema: Schema.Codec<A, I>,
  system: string,
  prompt: string | ModelMessage[],
  options?: {
    readonly maxOutputTokens?: number;
    readonly stripUnknownFields?: boolean;
    readonly signal?: AbortSignal;
    readonly repairInvalidOutput?: boolean;
    readonly outputSchema?: JSONSchema7;
    readonly initialReasoning?: "none" | "low";
  },
) {
  const decode = Schema.decodeUnknownResult(schema, {
    onExcessProperty: options?.stripUnknownFields ? "ignore" : "error",
  });
  const output = Output.object({
    schema: jsonSchema<A>(options?.outputSchema ?? toJsonSchema(schema), {
      validate(value) {
        const result = decode(value);
        return result._tag === "Success"
          ? { success: true, value: result.success }
          : { success: false, error: new AiPipelineError({ message: "Resposta de IA inválida." }) };
      },
    }),
  });
  const effectiveSystem = system + compactJsonRule;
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
            ? effectiveSystem +
              "\nA resposta anterior não respeitou o formato. Retorne apenas o objeto JSON conforme o esquema. Omita dados não confirmados; não invente identificadores."
            : effectiveSystem,
          ...(typeof prompt === "string" ? { prompt } : { messages: prompt }),
          output,
          abortSignal,
          ...(options?.maxOutputTokens !== undefined
            ? { maxOutputTokens: options.maxOutputTokens }
            : {}),
          ...(!repair && options?.initialReasoning && { reasoning: options.initialReasoning }),
          maxRetries: 1,
          telemetry: { isEnabled: false },
        });
      try {
        return (await run(false)).output;
      } catch (error) {
        abortSignal.throwIfAborted();
        if (options?.repairInvalidOutput === false || !NoObjectGeneratedError.isInstance(error))
          throw error;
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

type CalculatorToolDescriptor = {
  name: string;
  description: string;
  inputSchema?: JSONSchema7;
};

const missingToolOutputError = new Error("A ferramenta não retornou resultado.");

const isRepairableToolError = (error: unknown) =>
  error === missingToolOutputError ||
  InvalidToolInputError.isInstance(error) ||
  NoSuchToolError.isInstance(error) ||
  ToolChoiceViolationError.isInstance(error);

// One model turn (plus at most one bounded schema-repair retry), one allowlisted read-only
// calculator tool, and at most one invocation. Results are never inferred from model prose,
// and typed tool failures propagate intact.
export function requestCalculatorTool<A, I, R, E>(
  model: Exclude<Parameters<typeof generateText>[0]["model"], string>,
  schema: Schema.Codec<A, I>,
  system: string,
  prompt: string,
  execute: (input: A) => Effect.Effect<R, E>,
  descriptor: CalculatorToolDescriptor = {
    name: "calcular",
    description:
      "Avalia as entradas documentadas na calculadora selecionada. Retorna resultado formal ou campos pendentes; não grava prontuário.",
  },
): Effect.Effect<R, AiPipelineError | ZdrPolicyViolationError | E> {
  return Effect.suspend(() => {
    let toolFailure: { readonly error: E } | undefined;
    let toolDefect: { readonly error: unknown } | undefined;
    return Effect.tryPromise({
      try: async (abortSignal) => {
        const decode = Schema.decodeUnknownResult(schema, { onExcessProperty: "ignore" });
        const run = async (repair: boolean) => {
          let output: R | undefined;
          let validatedInput: { readonly value: A } | undefined;
          let invoked = false;
          const baseSystem =
            system +
            `\nChame ${descriptor.name} uma vez, mesmo com dados ausentes. Não calcule o resultado.`;
          await generateText({
            model,
            system: repair
              ? baseSystem +
                `\nA chamada anterior falhou na validação do esquema. Chame ${descriptor.name} exatamente uma vez com JSON válido conforme o esquema. Omita campos ausentes; em ExplicitlyDenied omita value ou use false.`
              : baseSystem,
            prompt,
            abortSignal,
            maxOutputTokens: 3500,
            maxRetries: 0,
            telemetry: { isEnabled: false },
            tools: {
              [descriptor.name]: dynamicTool({
                description: descriptor.description,
                inputSchema: jsonSchema<A>(descriptor.inputSchema ?? toJsonSchema(schema), {
                  validate(value) {
                    const parsed = decode(value);
                    if (parsed._tag === "Success") {
                      validatedInput = { value: parsed.success };
                      return { success: true, value: parsed.success };
                    }
                    return { success: false, error: new Error("Entrada inválida.") };
                  },
                }),
                execute: async (_input, options) => {
                  if (invoked) throw new Error("Somente uma execução por proposta.");
                  if (!validatedInput) throw new Error("Entrada inválida.");
                  invoked = true;
                  const exit = await Effect.runPromiseExit(execute(validatedInput.value), {
                    signal: options.abortSignal ?? abortSignal,
                  });
                  if (Exit.isFailure(exit)) {
                    const failed = Cause.findError(exit.cause);
                    if (failed._tag === "Success") {
                      toolFailure = { error: failed.success };
                      throw failed.success;
                    }
                    const defect = Cause.squash(exit.cause);
                    toolDefect = { error: defect };
                    throw defect;
                  }
                  output = exit.value;
                  return output;
                },
              }),
            },
            toolChoice: { type: "tool", toolName: descriptor.name },
            stopWhen: stepCountIs(1),
          });
          if (toolFailure) throw toolFailure.error;
          if (toolDefect) throw toolDefect.error;
          if (output === undefined) throw missingToolOutputError;
          return output;
        };
        try {
          return await run(false);
        } catch (error) {
          abortSignal.throwIfAborted();
          if (
            toolFailure ||
            toolDefect ||
            error instanceof ZdrPolicyViolationError ||
            !isRepairableToolError(error)
          )
            throw error;
          return await run(true);
        }
      },
      catch: (error): AiPipelineError | ZdrPolicyViolationError | E => {
        if (toolFailure) return toolFailure.error;
        if (error instanceof ZdrPolicyViolationError) return error;
        return new AiPipelineError({
          message:
            "Não foi possível executar a calculadora por chamada de ferramenta. Verifique o suporte do provedor.",
        });
      },
    });
  });
}
