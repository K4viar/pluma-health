import { Schema, Struct } from "effect";
import { idSchema, isoDateTimeSchema } from "../shared";
import { documentHeadSchema } from "./document-identity";

const hexDigest = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));
const nonEmptyActor = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(200));
const deliveryReason = Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(500));
const deliveryNote = Schema.String.check(Schema.isMaxLength(500));

export const deliverableDocumentTypeSchema = Schema.Literals([
  "prescription",
  "examRequest",
  "medicalCertificate",
  "encounterDocument",
]);
export type DeliverableDocumentType = Schema.Schema.Type<typeof deliverableDocumentTypeSchema>;

export const documentDeliveryChannelSchema = Schema.Literals([
  "paper_handover",
  "electronic_signed_original",
]);
export type DocumentDeliveryChannel = Schema.Schema.Type<typeof documentDeliveryChannelSchema>;

export const documentDeliveryStatusSchema = Schema.Literals(["confirmed", "withdrawn"]);
export type DocumentDeliveryStatus = Schema.Schema.Type<typeof documentDeliveryStatusSchema>;

export const deliveredSignedOriginalSchema = Schema.Struct({
  documentId: idSchema,
  sha256: hexDigest,
  detachedSignatureDocumentId: Schema.optionalKey(idSchema),
  detachedSignatureSha256: Schema.optionalKey(hexDigest),
}).check(
  Schema.makeFilter(
    (value) =>
      Boolean(value.detachedSignatureDocumentId) === Boolean(value.detachedSignatureSha256),
    { message: "Assinatura destacada exige documento e resumo SHA-256." },
  ),
);
export type DeliveredSignedOriginal = Schema.Schema.Type<typeof deliveredSignedOriginalSchema>;

export const documentDeliveryWithdrawalSchema = Schema.Struct({
  withdrawnAt: isoDateTimeSchema,
  withdrawnByUserId: nonEmptyActor,
  withdrawnByName: nonEmptyActor,
  reason: deliveryReason,
});
export type DocumentDeliveryWithdrawal = Schema.Schema.Type<
  typeof documentDeliveryWithdrawalSchema
>;

export const documentDeliveryRecordSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  patientDemographicsHead: documentHeadSchema,
  documentType: deliverableDocumentTypeSchema,
  documentId: idSchema,
  sourceHead: documentHeadSchema,
  issueReviewDigest: documentHeadSchema,
  issueMode: Schema.Literals(["paper", "electronic_candidate"]),
  channel: documentDeliveryChannelSchema,
  status: documentDeliveryStatusSchema,
  confirmedAt: isoDateTimeSchema,
  confirmedByUserId: nonEmptyActor,
  confirmedByName: nonEmptyActor,
  signedOriginal: Schema.NullOr(deliveredSignedOriginalSchema),
  note: deliveryNote,
  withdrawal: Schema.NullOr(documentDeliveryWithdrawalSchema),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
})
  .check(
    Schema.makeFilter(
      (value) =>
        (value.issueMode === "paper"
          ? value.channel === "paper_handover" && value.signedOriginal === null
          : value.channel === "electronic_signed_original" && value.signedOriginal !== null) &&
        (value.status === "confirmed" ? value.withdrawal === null : value.withdrawal !== null),
      { message: "Modalidade, canal, original assinado ou retirada inconsistentes." },
    ),
  )
  .mapFields(Struct.map(Schema.mutableKey));
export type DocumentDeliveryRecord = Schema.Schema.Type<typeof documentDeliveryRecordSchema>;

export const documentDeliveryViewSchema = Schema.Struct({
  ...documentDeliveryRecordSchema.fields,
  currentRevision: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));
export type DocumentDeliveryView = Schema.Schema.Type<typeof documentDeliveryViewSchema>;

export const confirmDocumentDeliveryInputSchema = Schema.Struct({
  action: Schema.Literal("confirm"),
  requestId: idSchema,
  patientId: idSchema,
  documentType: deliverableDocumentTypeSchema,
  documentId: idSchema,
  expectedSourceHead: documentHeadSchema,
  channel: documentDeliveryChannelSchema,
  signedOriginal: Schema.optionalKey(deliveredSignedOriginalSchema),
  note: Schema.optionalKey(deliveryNote),
})
  .check(
    Schema.makeFilter(
      (value) =>
        value.channel === "paper_handover"
          ? value.signedOriginal === undefined
          : value.signedOriginal !== undefined,
      {
        message:
          "Entrega eletrônica exige o arquivo original assinado; entrega em papel não aceita original digital.",
      },
    ),
  )
  .mapFields(Struct.map(Schema.mutableKey));

export const withdrawDocumentDeliveryInputSchema = Schema.Struct({
  action: Schema.Literal("withdraw"),
  requestId: idSchema,
  patientId: idSchema,
  documentType: deliverableDocumentTypeSchema,
  documentId: idSchema,
  deliveryId: idSchema,
  expectedUpdatedAt: isoDateTimeSchema,
  reason: deliveryReason,
}).mapFields(Struct.map(Schema.mutableKey));

export const recordDocumentDeliveryInputSchema = Schema.Union([
  confirmDocumentDeliveryInputSchema,
  withdrawDocumentDeliveryInputSchema,
]);
export type RecordDocumentDeliveryInput = Schema.Schema.Type<
  typeof recordDocumentDeliveryInputSchema
>;

export const recordDocumentDeliveryOutputSchema = Schema.Struct({
  delivery: documentDeliveryViewSchema,
}).mapFields(Struct.map(Schema.mutableKey));
export type RecordDocumentDeliveryOutput = Schema.Schema.Type<
  typeof recordDocumentDeliveryOutputSchema
>;

export const documentDeliveryListQuerySchema = Schema.Struct({
  patientId: idSchema,
  documentType: Schema.optional(deliverableDocumentTypeSchema),
  documentId: Schema.optional(idSchema),
})
  .check(Schema.makeFilter((value) => !value.documentId || Boolean(value.documentType)))
  .mapFields(Struct.map(Schema.mutableKey));
export type DocumentDeliveryListQuery = Schema.Schema.Type<typeof documentDeliveryListQuerySchema>;

export const documentDeliveryListOutputSchema = Schema.Struct({
  deliveries: Schema.Array(documentDeliveryViewSchema).pipe(Schema.mutable),
}).mapFields(Struct.map(Schema.mutableKey));
export type DocumentDeliveryListOutput = Schema.Schema.Type<
  typeof documentDeliveryListOutputSchema
>;
