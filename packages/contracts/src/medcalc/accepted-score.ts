import { Schema } from "effect";
import { CalculatorId, ClinicianId, EncounterId, PatientId, ProposalId } from "../primitives/ids";
import { EngineStamp } from "../primitives/provenance";
import { NonEmptyString } from "../schema";
import { isoDateTimeSchema, jsonValueSchema } from "../shared";
import { CalculatorReference } from "./catalog";
import { TriStateField } from "./extraction";
import { ScoreTrace } from "./score-trace";

export const AcceptedScoreFact = Schema.Struct({
  factType: Schema.Literal("accepted_score"),
  scoreId: NonEmptyString,
  encounterId: EncounterId,
  patientId: PatientId,
  calculatorId: CalculatorId,
  calculatorName: NonEmptyString,
  calculatorVersion: NonEmptyString,
  inputs: Schema.Record(Schema.String, TriStateField),
  scoreDisplay: NonEmptyString,
  numericScore: Schema.optional(Schema.Finite),
  category: NonEmptyString,
  severity: NonEmptyString,
  interpretation: NonEmptyString,
  engineStamp: EngineStamp,
  engineResult: Schema.optional(jsonValueSchema),
  trace: Schema.optional(ScoreTrace),
  references: Schema.Array(CalculatorReference),
  acceptedByClinicianId: ClinicianId,
  acceptedAt: isoDateTimeSchema,
  proposalId: Schema.optional(ProposalId),
});
export type AcceptedScoreFact = Schema.Schema.Type<typeof AcceptedScoreFact>;
