import { Schema, Struct } from "effect";
import { idSchema, isoDateTimeSchema } from "../shared";

export const deliverableDocumentTypeSchema = Schema.Literals([
  "prescription",
  "examRequest",
  "medicalCertificate",
  "encounterDocument",
]);
export type DeliverableDocumentType = Schema.Schema.Type<typeof deliverableDocumentTypeSchema>;

export const recordDocumentDeliveryInputSchema = Schema.Struct({
  documentType: deliverableDocumentTypeSchema,
  documentId: idSchema,
  delivered: Schema.Boolean,
}).mapFields(Struct.map(Schema.mutableKey));

export const recordDocumentDeliveryOutputSchema = Schema.Struct({
  documentType: deliverableDocumentTypeSchema,
  documentId: idSchema,
  deliveredAt: Schema.NullOr(isoDateTimeSchema),
}).mapFields(Struct.map(Schema.mutableKey));

export type RecordDocumentDeliveryInput = Schema.Schema.Type<
  typeof recordDocumentDeliveryInputSchema
>;
export type RecordDocumentDeliveryOutput = Schema.Schema.Type<
  typeof recordDocumentDeliveryOutputSchema
>;
