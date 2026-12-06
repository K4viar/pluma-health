import { ZdrPolicyViolationError } from "@medsuite/contracts/primitives/errors";
import { toJsonSchema } from "@medsuite/contracts/schema-export";
import {
  generateText,
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  dynamicTool,
  stepCountIs,
  type JSONSchema7,
} from "ai";
import { Effect, Schema } from "effect";

export class AiPipelineError extends Schema.TaggedError<AiPipelineError>()("AiPipelineError", {
  message: Schema.String,
  code: Schema.optional(Schema.Literal("score_router_unconfigured")),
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

type CalculatorToolDescriptor = {
  name: string;
  description: string;
  inputSchema?: JSONSchema7;
};

type CalculatorToolJob<A, R, E> = CalculatorToolDescriptor & {
  execute: (input: A) => Effect.Effect<R, E>;
};

// One model turn, an explicit allowlist of read-only calculator tools, and
// at most one invocation per tool. Results are never inferred from model prose.
export function requestCalculatorTools<A, I, R, E>(
  model: Exclude<Parameters<typeof generateText>[0]["model"], string>,
  schema: Schema.Codec<A, I>,
  system: string,
  prompt: string,
  jobs: readonly CalculatorToolJob<A, R, E>[],
) {
  return Effect.tryPromise({
    try: async (abortSignal) => {
      const outputs = new Map<string, R>();
      const invoked = new Set<string>();
      const decode = Schema.decodeUnknownResult(schema, { onExcessProperty: "ignore" });
      const tools = Object.fromEntries(
        jobs.map((job) => [
          job.name,
          dynamicTool({
            description: job.description,
            inputSchema: jsonSchema(job.inputSchema ?? toJsonSchema(schema), {
              validate(value) {
                const parsed = decode(value);
                return parsed._tag === "Success"
                  ? { success: true, value: parsed.success }
                  : { success: false, error: new Error("Entrada inválida.") };
              },
            }),
            execute: async (input, options) => {
              if (invoked.has(job.name)) throw new Error("Somente uma execução por proposta.");
              invoked.add(job.name);
              const output = await Effect.runPromise(
                job.execute(
                  Schema.decodeUnknownSync(schema, { onExcessProperty: "ignore" })(input),
                ),
                { signal: options.abortSignal ?? abortSignal },
              );
              outputs.set(job.name, output);
              return output;
            },
          }),
        ]),
      );
      const first = jobs[0];
      if (!first) return outputs;
      await generateText({
        model,
        system:
          system +
          (jobs.length === 1
            ? `\nChame ${first.name} uma vez, mesmo com dados ausentes. Não calcule o resultado.`
            : "\nChame cada uma das ferramentas selecionadas exatamente uma vez, mesmo com dados ausentes. Não escolha outros instrumentos nem calcule resultados."),
        prompt,
        abortSignal,
        maxOutputTokens: Math.min(8192, 3500 * jobs.length),
        maxRetries: 0,
        telemetry: { isEnabled: false },
        tools,
        toolChoice: jobs.length === 1 ? { type: "tool", toolName: first.name } : "required",
        stopWhen: stepCountIs(1),
      });
      if ([...invoked].some((name) => !outputs.has(name)))
        throw new Error("Uma ferramenta não retornou resultado.");
      return outputs;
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
) {
  return requestCalculatorTools(model, schema, system, prompt, [{ ...descriptor, execute }]).pipe(
    Effect.flatMap((outputs) => {
      const output = outputs.get(descriptor.name);
      return output === undefined
        ? Effect.fail(new AiPipelineError({ message: "A ferramenta não retornou resultado." }))
        : Effect.succeed(output);
    }),
  );
}
