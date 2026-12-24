import { withFieldDefault } from "./schema";
import { CoercedNumber } from "./primitives/validators";
import { Struct, Schema } from "effect";
import { medicationPresentationSchema } from "./rx/prescription-safety";

export const clinicalReferenceQuerySchema = Schema.Struct({
  search: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  limit: withFieldDefault(
    CoercedNumber.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(20),
    ),
    () => 10,
  ),
}).mapFields(Struct.map(Schema.mutableKey));

const cidReferenceSchema = Schema.Struct({
  code: Schema.String,
  description: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export const cidReferenceListOutputSchema = Schema.Struct({
  items: Schema.Array(cidReferenceSchema).pipe(Schema.mutable),
  source: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));

export const medicationReferenceListOutputSchema = Schema.Struct({
  items: Schema.Array(medicationPresentationSchema).pipe(Schema.mutable),
  source: Schema.String,
}).mapFields(Struct.map(Schema.mutableKey));
