import { Schema } from "effect";
import { idSchema, isoDateTimeSchema } from "../shared";
import { documentHeadSchema } from "./document-identity";
import { carePlanViewSchema } from "./care-plan";
import { patientSafetyListOutputSchema } from "./safety";
import { pendingItemSchema } from "./workspace-ops";

const changeSummarySchema = Schema.Struct({
  title: Schema.String,
  status: Schema.String,
  details: Schema.Array(Schema.String),
});
export const returnChangeSchema = Schema.Struct({
  kind: Schema.Literals(["problem", "medication", "goal", "intervention"]),
  id: idSchema,
  state: Schema.Literals(["created", "updated", "conflicted"]),
  before: Schema.NullOr(changeSummarySchema),
  after: Schema.NullOr(changeSummarySchema),
  reason: Schema.String,
  actorUserId: Schema.NullOr(Schema.String),
  recordedAt: isoDateTimeSchema,
  sourceHead: documentHeadSchema,
});
export type ReturnChange = typeof returnChangeSchema.Type;
export const returnReviewSchema = Schema.Struct({
  patientId: idSchema,
  consultationId: idSchema,
  consultationSourceHead: documentHeadSchema,
  previous: Schema.NullOr(
    Schema.Struct({
      consultationId: idSchema,
      sourceHead: documentHeadSchema,
      completedAt: isoDateTimeSchema,
      plan: Schema.String,
    }),
  ),
  safety: patientSafetyListOutputSchema,
  carePlan: carePlanViewSchema,
  changes: Schema.Array(returnChangeSchema),
  pending: Schema.Array(pendingItemSchema),
});
export type ReturnReview = typeof returnReviewSchema.Type;
