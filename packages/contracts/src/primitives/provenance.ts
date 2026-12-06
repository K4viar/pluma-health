import { Schema } from "effect";
import { NonEmptyString } from "../schema";
import { calendarDateSchema, isoDateTimeSchema } from "../shared";

export const EvidenceSourceKind = Schema.Literals([
  "manual_note",
  "structured_chart",
  "audio_transcript",
  "lab_result",
  "vital_sign",
  "clinician_input",
]);
export type EvidenceSourceKind = Schema.Schema.Type<typeof EvidenceSourceKind>;

export const EvidenceRef = Schema.Struct({
  sourceKind: EvidenceSourceKind,
  sourceId: Schema.NullOr(NonEmptyString),
  excerpt: Schema.optional(NonEmptyString),
  page: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  observedAt: Schema.optional(Schema.Union([isoDateTimeSchema, calendarDateSchema])),
  speaker: Schema.optional(
    Schema.Literals(["clinician", "patient", "companion", "other", "unknown"]),
  ),
  timestampMs: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  checkedSources: Schema.optional(Schema.NonEmptyArray(NonEmptyString)),
  note: Schema.optional(NonEmptyString),
});
export type EvidenceRef = Schema.Schema.Type<typeof EvidenceRef>;

export const EngineStamp = Schema.Struct({
  engine: Schema.Literals(["medcalc-lean", "medcalc-ts", "rx-protocols", "clinical-domain"]),
  engineVersion: NonEmptyString,
  calculatorVersion: Schema.optional(NonEmptyString),
  leanProofArtifact: Schema.optional(NonEmptyString),
  computedAt: isoDateTimeSchema,
});
export type EngineStamp = Schema.Schema.Type<typeof EngineStamp>;
