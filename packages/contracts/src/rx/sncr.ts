import { Schema } from "effect";
import { isoDateTimeSchema } from "../shared";
import { sncrRegimeSchema } from "./regime";

// This validates syntax, not an authentic number, attribution, validity or provenance.
export const officialSncrNumberSyntaxSchema = Schema.String.check(
  Schema.isPattern(/^(?:[0-9]{14}|[0-9]{16})$/u),
  Schema.makeFilter((value) => value.length === 14 || value.length === 16),
);
const syntheticId = Schema.String.check(
  Schema.isPattern(/^SIM:[a-zA-Z0-9:_-]{1,180}$/u),
  Schema.makeFilter((value) => value.trim() === value),
);
const syntheticKey = syntheticId.check(Schema.isMaxLength(64));
const simulationNamespace = Schema.Literal("simulation");

export const simulatedSncrNumberSchema = Schema.Struct({
  namespace: simulationNamespace,
  runId: syntheticKey,
  value: syntheticId,
});
export type SimulatedSncrNumber = typeof simulatedSncrNumberSchema.Type;
export const simulatedSncrScopeSchema = Schema.Struct({
  prescriber: syntheticId,
  registration: syntheticId,
  service: syntheticId,
  regime: sncrRegimeSchema,
});
export type SimulatedSncrScope = typeof simulatedSncrScopeSchema.Type;
export const simulatedSncrIntentSchema = Schema.Struct({
  patient: syntheticId,
  actor: syntheticId,
  source: syntheticId,
  sourceHead: syntheticId,
  review: syntheticId,
});
export type SimulatedSncrIntent = typeof simulatedSncrIntentSchema.Type;

const notificationRegime = Schema.Literals(["NRA", "NRB", "NRB2", "NRR", "NRT"]);
export const simulatedSncrConfigurationSchema = Schema.Struct({
  namespace: simulationNamespace,
  runId: syntheticKey,
  notificationQuotas: Schema.Array(
    Schema.Struct({
      prescriber: syntheticId,
      regime: notificationRegime,
      capacity: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100_000 })),
    }),
  ),
});
export type SimulatedSncrConfiguration = typeof simulatedSncrConfigurationSchema.Type;

export const simulatedBatchOutcomeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("granted"),
    receipt: syntheticId,
    numbers: Schema.Array(simulatedSncrNumberSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(1000),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("denied"), reason: Schema.NonEmptyString }),
  Schema.Struct({ kind: Schema.Literal("unknown"), reason: Schema.NonEmptyString }),
]);
export type SimulatedBatchOutcome = typeof simulatedBatchOutcomeSchema.Type;
const common = {
  namespace: simulationNamespace,
  operationId: syntheticKey,
  at: isoDateTimeSchema,
};
const scoped = { ...common, scope: simulatedSncrScopeSchema };
const bound = {
  ...scoped,
  number: simulatedSncrNumberSchema,
  intent: simulatedSncrIntentSchema,
};
const reason = Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(200));
export const simulatedSncrCommandSchema = Schema.Union([
  Schema.Struct({
    ...scoped,
    kind: Schema.Literal("request_batch"),
    count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
  }),
  Schema.Struct({
    ...scoped,
    kind: Schema.Literal("receive_batch"),
    requestOperationId: syntheticKey,
    outcome: simulatedBatchOutcomeSchema,
  }),
  Schema.Struct({
    ...scoped,
    kind: Schema.Literal("reserve"),
    intent: simulatedSncrIntentSchema,
  }),
  Schema.Struct({
    ...bound,
    kind: Schema.Literal("issue_simulated"),
  }),
  Schema.Struct({ ...bound, kind: Schema.Literal("abandon"), reason }),
  Schema.Struct({ ...bound, kind: Schema.Literal("cancel_local"), reason }),
  Schema.Struct({
    ...scoped,
    kind: Schema.Literal("observe_authority_cancellation"),
    number: simulatedSncrNumberSchema,
    authorityObservation: syntheticId,
  }),
]);
export type SimulatedSncrCommand = typeof simulatedSncrCommandSchema.Type;
export const simulatedSncrJournalSchema = Schema.Struct({
  version: Schema.Literal(1),
  configuration: simulatedSncrConfigurationSchema,
  commands: Schema.Array(simulatedSncrCommandSchema),
});
export type SimulatedSncrJournal = typeof simulatedSncrJournalSchema.Type;

// Manual SNCR 3rd ed., September 2026, pp. 10–15. These are offline allocation
// payload checks only. No API client, authentication, or official allocation is composed.
const conselho = Schema.Literals(["CRM", "CRO", "CRMV"]);
const uf = Schema.Literals([
  "AC",
  "AL",
  "AP",
  "AM",
  "BA",
  "CE",
  "DF",
  "ES",
  "GO",
  "MA",
  "MT",
  "MS",
  "MG",
  "PA",
  "PB",
  "PR",
  "PE",
  "PI",
  "RJ",
  "RN",
  "RS",
  "RO",
  "RR",
  "SC",
  "SP",
  "SE",
  "TO",
]);
const documento = Schema.String.check(
  Schema.isPattern(/^[0-9]+$/u),
  Schema.makeFilter((value) => value.trim() === value && /[1-9]/u.test(value)),
);
function validNumericCnpj(value: string) {
  if (!/^[0-9]{14}$/u.test(value) || value.length !== 14 || new Set(value).size === 1) return false;
  const weights = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
  const digit = (count: 12 | 13) => {
    let sum = 0;
    for (let i = 0; i < count; i++) sum += Number(value[i]) * weights[i + (13 - count)]!;
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return Number(value[12]) === digit(12) && Number(value[13]) === digit(13);
}
const registration = { conselho, uf, documento };
export const sncrNotificationAllocationSyntaxSchema = Schema.Struct({
  ...registration,
  receita: notificationRegime,
  quantidade: Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 50 })),
});
export const sncrRetentionAllocationSyntaxSchema = Schema.Struct({
  ...registration,
  tipo: Schema.Literals(["RCE", "RET"]),
  cnpj: Schema.String.check(Schema.makeFilter(validNumericCnpj)),
});
