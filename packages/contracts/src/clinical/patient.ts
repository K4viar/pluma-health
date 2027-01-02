import { EmailString } from "../primitives/validators";
import { Schema, SchemaGetter, Struct } from "effect";

import {
  calendarDateSchema,
  idSchema,
  isoDateTimeSchema,
  localDateSchema,
  paginationQuerySchema,
} from "../shared";
import { withFieldDefault } from "../schema";

export const PatientSexSchema = Schema.Literals([
  "female",
  "male",
  "intersex",
  "other",
  "unknown",
  "not_disclosed",
]);

export function isValidCpf(value: string): boolean {
  const digits = normalizeCpf(value);
  if (digits.length !== 11 || /^(\d)\1{10}$/u.test(digits)) {
    return false;
  }

  const calculateDigit = (length: number): number => {
    const sum = digits
      .slice(0, length)
      .split("")
      .reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0);
    const remainder = (sum * 10) % 11;
    return remainder === 10 ? 0 : remainder;
  };

  return calculateDigit(9) === Number(digits[9]) && calculateDigit(10) === Number(digits[10]);
}

export function normalizeCpf(value: string): string {
  return value.replace(/\D/gu, "");
}

const CpfSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(80),
  Schema.makeFilter(isValidCpf, { message: "CPF inválido" }),
);
const canonicalCpf = CpfSchema.pipe(
  Schema.decodeTo(CpfSchema.check(Schema.isPattern(/^\d{11}$/u)), {
    decode: SchemaGetter.transform(normalizeCpf),
    encode: SchemaGetter.passthrough(),
  }),
);
const emailSchema = Schema.Union([EmailString, Schema.Literal("")]);

const saoPauloDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function saoPauloCivilDate(now: Date = new Date()): string {
  const parts = saoPauloDateFormatter.formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
}

const birthDateSchema = calendarDateSchema.check(
  Schema.makeFilter((date) => date <= saoPauloCivilDate(), {
    message: "A data de nascimento não pode ser futura.",
  }),
);

export const CreatePatientInputSchema = Schema.Struct({
  fullName: Schema.String.check(Schema.isMinLength(2), Schema.isMaxLength(200)),
  dateOfBirth: birthDateSchema.pipe(Schema.brand("LocalDateString")),
  sexGender: PatientSexSchema,
  documentId: CpfSchema,
  phone: withFieldDefault(Schema.String.check(Schema.isMaxLength(80)), () => ""),
  email: withFieldDefault(emailSchema, () => ""),
  address: withFieldDefault(Schema.String.check(Schema.isMaxLength(500)), () => ""),
  notes: withFieldDefault(Schema.String.check(Schema.isMaxLength(4000)), () => ""),
});

export const patientSchema = Schema.Struct({
  id: idSchema,
  fullName: Schema.String,
  dateOfBirth: localDateSchema,
  sexGender: PatientSexSchema,
  documentId: Schema.String,
  phone: Schema.String,
  email: emailSchema,
  address: Schema.String,
  notes: Schema.String,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

const createPatientFields = {
  ...CreatePatientInputSchema.fields,
  dateOfBirth: birthDateSchema,
  documentId: canonicalCpf,
};

export const createPatientInputSchema = Schema.Struct(createPatientFields).mapFields(
  Struct.map(Schema.mutableKey),
);

export const updatePatientInputSchema = Schema.Struct({
  ...createPatientFields,
  fullName: Schema.optional(createPatientFields.fullName),
  dateOfBirth: Schema.optional(createPatientFields.dateOfBirth),
  sexGender: Schema.optional(createPatientFields.sexGender),
  documentId: Schema.optional(createPatientFields.documentId),
  expectedUpdatedAt: isoDateTimeSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export const patientListQuerySchema = paginationQuerySchema.pipe(
  Schema.fieldsAssign(
    Schema.Struct({
      search: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
    }).mapFields(Struct.map(Schema.mutableKey)).fields,
  ),
);

export const patientListOutputSchema = Schema.Struct({
  patients: Schema.Array(patientSchema).pipe(Schema.mutable),
  total: Schema.Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
}).mapFields(Struct.map(Schema.mutableKey));

export const patientOutputSchema = Schema.Struct({
  patient: patientSchema,
}).mapFields(Struct.map(Schema.mutableKey));

export type Patient = Schema.Schema.Type<typeof patientSchema>;
export type CreatePatientInput = Schema.Schema.Type<typeof createPatientInputSchema>;
export type UpdatePatientInput = typeof updatePatientInputSchema.Encoded;
