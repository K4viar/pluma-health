import { ValidationError } from "@pluma/contracts/errors";
import { CreatePatientInputSchema } from "@pluma/contracts/patient";
import { Effect, Schema } from "effect";
import { assertPatientLink } from "../rules";

function parseEffectClinicalInput<A, I>(
  schema: Schema.Codec<A, I>,
  input: unknown,
): Effect.Effect<A, ValidationError> {
  return Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(
      (issues) => new ValidationError({ message: "Entrada clinica invalida.", issues }),
    ),
  );
}

export function validateCreatePatientInput(input: unknown) {
  return parseEffectClinicalInput(CreatePatientInputSchema, input);
}

export function requirePatientLink(
  recordPatientId: string,
  expectedPatientId: string,
): Effect.Effect<void, ValidationError> {
  return assertPatientLink(recordPatientId, expectedPatientId).ok
    ? Effect.void
    : Effect.fail(
        new ValidationError({
          message: "O registro clinico nao pertence ao paciente informado.",
        }),
      );
}
