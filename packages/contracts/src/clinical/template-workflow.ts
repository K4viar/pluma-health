import { Schema } from "effect";

export const clinicalVisitTypeSchema = Schema.Literals([
  "initial",
  "follow_up",
  "acute",
  "preventive",
  "other",
]);
export type ClinicalVisitType = typeof clinicalVisitTypeSchema.Type;
export const clinicalVisitTypes = [
  ["initial", "Primeira consulta"],
  ["follow_up", "Retorno"],
  ["acute", "Queixa aguda"],
  ["preventive", "Prevenção"],
  ["other", "Outro"],
] as const satisfies ReadonlyArray<readonly [ClinicalVisitType, string]>;
export const templateWorkflowKindSchema = Schema.Literals([
  "evolution",
  "phrase",
  "plan",
  "exam_request",
  "return_plan",
]);
export type TemplateWorkflowKind = typeof templateWorkflowKindSchema.Type;
const visitTypes = Schema.Array(clinicalVisitTypeSchema).check(
  Schema.isMaxLength(5),
  Schema.makeFilter((values) => new Set(values).size === values.length),
);
export const clinicalShortcutSchema = Schema.String.check(Schema.isPattern(/^;[a-z0-9_-]{1,40}$/u));
export const templateWorkflowSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("evolution"), visitTypes }),
  Schema.Struct({
    kind: Schema.Literal("phrase"),
    target: Schema.Literals(["evolution", "assessment", "plan"]),
    shortcut: clinicalShortcutSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("plan"),
    visitTypes,
    shortcut: Schema.optionalKey(clinicalShortcutSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("exam_request"),
    examNames: Schema.Array(
      Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(300)),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  }),
  Schema.Struct({ kind: Schema.Literal("return_plan") }),
]);
export type TemplateWorkflow = typeof templateWorkflowSchema.Type;
