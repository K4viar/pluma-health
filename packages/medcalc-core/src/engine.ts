import type { EngineStamp } from "@pluma/contracts/primitives/provenance";
import { Effect, Schema } from "effect";
import {
  evaluateLeanEnvelope,
  type ClinicalEngineAdapter,
  type ClinicalEngineRuntime,
  type ClinicalVerificationReport,
} from "./lean/index";
import type { LocalMedCalcMcpClient } from "./mcp/client";
import { getCalculator, isEngineCalculatorId } from "./registry";
import { getCalculatorInputSchema } from "./input-schema";

export class CalculatorError extends Schema.TaggedError<CalculatorError>()("CalculatorError", {
  code: Schema.Literals(["unknown_calculator", "invalid_input", "engine_unavailable"]),
  reason: Schema.String,
  fieldErrors: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export interface CalculatorEvaluation {
  readonly calculatorId: string;
  readonly value: unknown;
  readonly engineRuntime: ClinicalEngineRuntime;
  readonly verification: ClinicalVerificationReport;
  /** The chart writer supplies computedAt when it stamps the persisted result. */
  readonly engineStamp: Omit<EngineStamp, "computedAt">;
}

export function calculateEffect(
  calculatorId: string,
  input: unknown,
  adapter?: ClinicalEngineAdapter,
  transport?: LocalMedCalcMcpClient,
): Effect.Effect<CalculatorEvaluation, CalculatorError> {
  if (!isEngineCalculatorId(calculatorId)) {
    return Effect.fail(
      new CalculatorError({ code: "unknown_calculator", reason: "Calculadora desconhecida." }),
    );
  }
  const expectedClinicalVersion = getCalculator(calculatorId)?.version;
  return Effect.gen(function* () {
    const validated = yield* Schema.decodeUnknownEffect(getCalculatorInputSchema(calculatorId))(
      input,
    ).pipe(
      Effect.mapError(
        () =>
          new CalculatorError({
            code: "invalid_input",
            reason: "Entrada incompatível com a calculadora.",
          }),
      ),
    );
    const envelope = yield* Effect.tryPromise({
      try: (signal) =>
        transport
          ? transport.callCalculator(calculatorId, validated, {
              signal,
              expectedClinicalVersion,
            })
          : evaluateLeanEnvelope(
              calculatorId,
              validated,
              { signal, expectedClinicalVersion },
              adapter,
            ),
      catch: (error) =>
        new CalculatorError({
          code: "engine_unavailable",
          reason:
            error instanceof Error && error.message.trim()
              ? error.message
              : "Núcleo clínico Lean indisponível.",
        }),
    });
    if (envelope.calculatorId !== calculatorId) {
      return yield* new CalculatorError({
        code: "engine_unavailable",
        reason: "A resposta do motor clínico não corresponde ao instrumento solicitado.",
      });
    }
    if (!envelope.ok) {
      return yield* new CalculatorError({
        code: envelope.code === "UNKNOWN_CALCULATOR" ? "unknown_calculator" : "invalid_input",
        reason: envelope.reason,
        ...(envelope.fieldErrors ? { fieldErrors: envelope.fieldErrors } : {}),
      });
    }
    if (
      expectedClinicalVersion !== undefined &&
      envelope.clinicalVersion !== expectedClinicalVersion
    ) {
      return yield* new CalculatorError({
        code: "engine_unavailable",
        reason: "A versão clínica devolvida pelo motor divergiu da versão esperada.",
      });
    }
    return {
      calculatorId: envelope.calculatorId,
      value: envelope.value,
      engineRuntime: envelope.engineRuntime,
      verification: envelope.verification,
      engineStamp: {
        engine: "medcalc-lean",
        engineVersion: envelope.engineVersion,
        calculatorVersion: envelope.clinicalVersion,
      },
    };
  });
}

export function calculate(calculatorId: string, input: unknown, adapter?: ClinicalEngineAdapter) {
  return Effect.runPromise(Effect.result(calculateEffect(calculatorId, input, adapter)));
}
