import { Schema } from "effect";
import { idSchema, isoDateTimeSchema } from "../shared";
import { documentHeadSchema } from "./document-identity";

import { LabValue } from "../ai/ocr";
const note = Schema.Trim.check(Schema.isMinLength(3), Schema.isMaxLength(1000));
const userId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200));
export const examOrderStatusSchema = Schema.Literals([
  "awaiting_result",
  "partial_result",
  "awaiting_review",
  "reviewed",
  "needs_review",
  "cancelled",
  "superseded",
]);
export const examOrderOriginSchema = Schema.Struct({
  kind: Schema.Literal("examOrderItem"),
  orderId: idSchema,
  itemId: idSchema,
  issuedSourceHead: documentHeadSchema,
});
export const examOrderEvidenceSchema = Schema.Struct({
  kind: Schema.Literals(["labResult", "patientDocument"]),
  id: idSchema,
  sourceHead: documentHeadSchema,
});
const evidence = Schema.Array(examOrderEvidenceSchema).check(Schema.isMaxLength(100));
const receipt = Schema.Literals(["awaiting", "partial", "complete"]);
const review = Schema.Struct({
  reviewedAt: isoDateTimeSchema,
  reviewedByUserId: userId,
  note,
  resultHeads: evidence,
  receipt,
  returnConsultationId: Schema.NullOr(idSchema),
  completed: Schema.Boolean,
});
const cancellation = Schema.Struct({
  at: isoDateTimeSchema,
  byUserId: userId,
  reason: note,
  kind: Schema.Literals(["cancelled", "superseded"]),
});
export const examOrderItemSchema = Schema.Struct({
  id: idSchema,
  patientId: idSchema,
  consultationId: Schema.NullOr(idSchema),
  orderId: idSchema,
  issuedSourceHead: documentHeadSchema,
  occurrence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  assigneeUserId: Schema.NullOr(userId),
  dueAt: Schema.NullOr(isoDateTimeSchema),
  createdByUserId: userId,
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  receipt,
  evidence,
  review: Schema.NullOr(review),
  cancellation: Schema.NullOr(cancellation),
});
export const examOrderItemViewSchema = Schema.Struct({
  ...examOrderItemSchema.fields,
  sourceHead: documentHeadSchema,
  trackingStatus: examOrderStatusSchema,
  open: Schema.Boolean,
  priorIssue: Schema.Boolean,
  conflict: Schema.Boolean,
});
export const examOrderCandidateSchema = Schema.Struct({
  ...examOrderEvidenceSchema.fields,
  label: Schema.String,
  occurredAt: Schema.String,
  measurement: Schema.optionalKey(
    Schema.Struct({ value: LabValue, unit: Schema.NullOr(Schema.String) }),
  ),
  archivedOriginId: Schema.optionalKey(idSchema),
});
export const examOrderListSchema = Schema.Struct({
  activation: Schema.optionalKey(
    Schema.Record(documentHeadSchema, Schema.Literals(["ready", "original_device", "conflict"])),
  ),
  items: Schema.Array(examOrderItemViewSchema),
  candidates: Schema.Array(examOrderCandidateSchema),
  visits: Schema.Array(Schema.Struct({ id: idSchema, startedAt: isoDateTimeSchema })),
  assignees: Schema.Array(Schema.Struct({ id: userId, name: Schema.String })),
});
const baseCommand = { requestId: idSchema, expectedSourceHead: documentHeadSchema };
export const examOrderCommandSchema = Schema.Union([
  Schema.Struct({
    ...baseCommand,
    kind: Schema.Literal("assign"),
    assigneeUserId: Schema.NullOr(userId),
    dueAt: Schema.NullOr(isoDateTimeSchema),
  }),
  Schema.Struct({
    ...baseCommand,
    kind: Schema.Literal("receive"),
    evidence,
    receipt,
    reason: note,
  }),
  Schema.Struct({
    ...baseCommand,
    kind: Schema.Literal("review"),
    evidence,
    receipt,
    note,
    completed: Schema.Boolean,
    returnConsultationId: Schema.NullOr(idSchema),
  }),
  Schema.Struct({
    ...baseCommand,
    kind: Schema.Literals(["cancelled", "superseded"]),
    reason: note,
  }),
]);
export const examOrderEnableSchema = Schema.Struct({
  requestId: idSchema,
  expectedSourceHead: documentHeadSchema,
});
export type ExamOrderItem = typeof examOrderItemSchema.Type;
export type ExamOrderItemView = typeof examOrderItemViewSchema.Type;
export type ExamOrderEvidence = typeof examOrderEvidenceSchema.Type;
export type ExamOrderStatus = typeof examOrderStatusSchema.Type;
export type ExamOrderCommand = typeof examOrderCommandSchema.Type;
export type ExamOrderList = typeof examOrderListSchema.Type;
export const examOrderStatusLabels: Record<ExamOrderStatus, string> = {
  awaiting_result: "Aguardando resultado",
  partial_result: "Resultado parcial",
  awaiting_review: "Aguardando revisão",
  reviewed: "Revisto",
  needs_review: "Resultado alterado ou conflito: rever",
  cancelled: "Cancelado",
  superseded: "Substituído",
};
