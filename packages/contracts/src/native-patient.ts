import { Schema, Struct } from "effect";
import { CreatePatientInputSchema, isValidCpf, normalizeCpf } from "./clinical/patient";
import { roleSchema } from "./permissions";
import {
  UuidString,
  LocalDateString,
  DateTimeString,
  ActorIdString,
  withFieldDefault,
} from "./schema";

export const NativeActorSchema = Schema.Struct({
  id: ActorIdString,
  name: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  role: roleSchema,
});
export type NativeActor = Schema.Schema.Type<typeof NativeActorSchema>;

export const NativeRevisionSchema = Schema.Struct({
  factId: UuidString,
  head: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)),
  version: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  ),
});
export type NativeRevision = Schema.Schema.Type<typeof NativeRevisionSchema>;

const RequiredDemographicsSchema = CreatePatientInputSchema.mapFields((fields) =>
  Struct.map({ ...fields, dateOfBirth: LocalDateString }, Schema.toType),
);
export const NativePatientDemographicsSchema = RequiredDemographicsSchema.check(
  Schema.makeFilter(
    (value) =>
      value.documentId === normalizeCpf(value.documentId) && value.fullName.trim().length >= 2,
  ),
);
export type NativePatientDemographics = Schema.Schema.Type<typeof NativePatientDemographicsSchema>;
export const NativeRegisterPatientInputSchema = Schema.Struct({
  requestId: UuidString,
  demographics: CreatePatientInputSchema.check(
    Schema.makeFilter((value) => value.fullName.trim().length >= 2),
  ),
});
export const NativeCorrectPatientInputSchema = Schema.Struct({
  ...NativeRegisterPatientInputSchema.fields,
  expectedRevision: NativeRevisionSchema,
  reason: Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500)),
});
export type NativeRegisterPatientInput = Schema.Schema.Type<
  typeof NativeRegisterPatientInputSchema
>;
export type NativeCorrectPatientInput = Schema.Schema.Type<typeof NativeCorrectPatientInputSchema>;

export const NativePatientSchema = RequiredDemographicsSchema.pipe(
  Schema.fieldsAssign(
    Schema.Struct({
      id: UuidString,
      createdAt: DateTimeString,
      updatedAt: DateTimeString,
      revision: NativeRevisionSchema,
    }).fields,
  ),
).check(
  Schema.makeFilter(
    (value) =>
      value.documentId === normalizeCpf(value.documentId) && value.fullName.trim().length >= 2,
  ),
);
export type NativePatient = Schema.Schema.Type<typeof NativePatientSchema>;

export const NativeRecordAccessInputSchema = Schema.Struct({
  patientId: UuidString,
  requestId: UuidString,
  purpose: Schema.Literals(["chart", "history"]),
});
export const NativeRecordAccessSchema = Schema.Struct({
  id: UuidString,
  type: Schema.Literal("RecordAccessed.v1"),
  patientId: UuidString,
  actor: NativeActorSchema,
  purpose: NativeRecordAccessInputSchema.fields.purpose,
  accessedAt: DateTimeString,
  revision: NativeRevisionSchema,
});
export type NativeRecordAccess = Schema.Schema.Type<typeof NativeRecordAccessSchema>;

export const NativePatientSearchInputSchema = Schema.Struct({
  search: withFieldDefault(Schema.String.check(Schema.isMaxLength(120)), () => ""),
  limit: withFieldDefault(
    Schema.Number.check(Schema.isInt(), Schema.isBetween({ minimum: 1, maximum: 100 })),
    () => 50,
  ),
  offset: withFieldDefault(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    ),
    () => 0,
  ),
});
export type NativePatientSearchInput = typeof NativePatientSearchInputSchema.Encoded;
const maskedCpfPattern = /^\*\*\*\.\d{3}\.\d{3}-\*\*$/u;

const SearchDemographicsSchema = RequiredDemographicsSchema.mapFields((fields) => ({
  ...fields,
  documentId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
}));

export const NativePatientSearchItemSchema = SearchDemographicsSchema.pipe(
  Schema.fieldsAssign(
    Schema.Struct({
      id: UuidString,
      createdAt: DateTimeString,
      updatedAt: DateTimeString,
      revision: NativeRevisionSchema,
    }).fields,
  ),
).check(
  Schema.makeFilter(
    (value) =>
      ((value.documentId === normalizeCpf(value.documentId) && isValidCpf(value.documentId)) ||
        maskedCpfPattern.test(value.documentId)) &&
      value.fullName.trim().length >= 2,
  ),
);
export type NativePatientSearchItem = Schema.Schema.Type<typeof NativePatientSearchItemSchema>;

export const NativePatientSearchResultSchema = Schema.Struct({
  patients: Schema.Array(NativePatientSearchItemSchema),
  total: Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
});
export type NativePatientSearchResult = Schema.Schema.Type<typeof NativePatientSearchResultSchema>;

export type NativeRegisterPatientRequest = typeof NativeRegisterPatientInputSchema.Encoded;
export type NativeCorrectPatientRequest = typeof NativeCorrectPatientInputSchema.Encoded;
export const NativePatientOutputSchema = Schema.Struct({ patient: NativePatientSchema });
