import {
  readClinicalRecordPayload,
  type ClinicalEntity,
  type ClinicalRecord,
} from "@pluma/clinical-facts/record";
import {
  clinicalTemplateFields,
  hasClinicalTemplatePolicy,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import type { ClinicalContext } from "./context";

type Basis = ClinicalEntity<"scribeDecision">["draftBasis"];
type Form = Pick<
  ClinicalEntity<"consultation">,
  "title" | "consultationDate" | "clinicalReview" | "reasonForEncounter" | "assessment" | "plan"
>;

function formDigest(ctx: ClinicalContext, form: Form, recorded: Form) {
  return ctx.intent([
    form.title,
    form.consultationDate,
    form.reasonForEncounter,
    form.assessment,
    form.plan,
    ...(["pregnancy", "lactation", "unstableCreatinine", "kidneyReplacementTherapy"] as const).map(
      (k) =>
        form.clinicalReview?.[k] ??
        (form.consultationDate === recorded.consultationDate
          ? recorded.clinicalReview?.[k]
          : undefined) ??
        "unknown",
    ),
  ]);
}

// Ignore editor-only presentation defaults, not source wording, section structure or template instructions.
function blockDigests(ctx: ClinicalContext, note: unknown) {
  if (!note || typeof note !== "object" || !("content" in note) || !Array.isArray(note.content))
    return [];
  return note.content.flatMap((node: unknown) => {
    if (!node || typeof node !== "object" || !("type" in node)) return [];
    const text = richTextToPlainText(node),
      fields = clinicalTemplateFields(node),
      policy = hasClinicalTemplatePolicy(node);
    if (node.type === "paragraph" && !text && !fields.length && !policy) return [];
    const a = "attrs" in node && node.attrs && typeof node.attrs === "object" ? node.attrs : {};
    return [
      ctx.intent([
        node.type,
        node.type === "heading" && "level" in a ? a.level : null,
        text,
        fields,
        policy,
      ]),
    ];
  });
}
function anchor(ctx: ClinicalContext, list: readonly string[]) {
  return { count: list.length, digest: ctx.intent(list) };
}
function hasPrefix(ctx: ClinicalContext, list: readonly string[], basis: Basis["roomNote"]) {
  return list.length >= basis.count && ctx.intent(list.slice(0, basis.count)) === basis.digest;
}
function drafts(ctx: ClinicalContext, patient: string, id: string) {
  return ctx
    .list("encounterDraft", patient)
    .filter((d) => d.entity.consultationId === id && d.entity.authorUserId === ctx.actor.id);
}
export function scribeDraftBasis(
  ctx: ClinicalContext,
  encounter: ClinicalRecord<"consultation">,
  roomNote: unknown,
): Basis {
  const current = drafts(ctx, encounter.entity.patientId, encounter.entityId);
  const draft = current[0];
  const form = draft?.entity ?? encounter.entity;
  return {
    head: draft?.revision.head ?? null,
    form: formDigest(ctx, form, encounter.entity),
    privateNote: anchor(ctx, blockDigests(ctx, form.richTextContentJson)),
    roomNote: anchor(ctx, blockDigests(ctx, roomNote)),
  };
}

export function provesPrivateDraftEcho(
  ctx: ClinicalContext,
  prior: ClinicalRecord<"consultation">,
  basis: Basis,
  savedNote: unknown,
) {
  const current = drafts(ctx, prior.entity.patientId, prior.entityId);
  if (current.length > 1) return false;
  const draft = current[0],
    saved = blockDigests(ctx, savedNote);
  if (
    !hasPrefix(ctx, saved, basis.privateNote) ||
    !hasPrefix(ctx, saved, basis.roomNote) ||
    formDigest(ctx, draft?.entity ?? prior.entity, prior.entity) !== basis.form
  )
    return false;
  if (!draft || draft.revision.head === basis.head)
    return (draft?.revision.head ?? null) === basis.head;
  // Every intervening native autosave must be a linear, append-only mirror. An edit
  // to the clinical form, discard, fork, or changed source text cannot be hidden by reverting it.
  const stream = ctx.vault.readStream(draft.streamId);
  const index = basis.head === null ? -1 : stream.findIndex((f) => f.contentHash === basis.head);
  if (basis.head !== null && index < 0) return false;
  let head = basis.head,
    previousCount = basis.privateNote.count;
  for (const fact of stream.slice(index + 1)) {
    if (
      fact.header.previousStreamHash !== head ||
      fact.content.type !== "EncounterDraftSaved.v1" ||
      fact.content.actorId !== ctx.actor.id
    )
      return false;
    const p = readClinicalRecordPayload(fact.content.payload);
    if (
      p.kind !== "encounterDraft" ||
      p.tombstone ||
      !("authorUserId" in p.entity) ||
      !("assessment" in p.entity) ||
      p.entity.authorUserId !== ctx.actor.id ||
      p.entity.consultationId !== prior.entityId ||
      formDigest(ctx, p.entity, prior.entity) !== basis.form
    )
      return false;
    const blocks = blockDigests(ctx, p.entity.richTextContentJson);
    if (
      blocks.length < previousCount ||
      blocks.length > saved.length ||
      !blocks.every((digest, i) => digest === saved[i])
    )
      return false;
    previousCount = blocks.length;
    head = fact.contentHash;
  }
  return head === draft.revision.head;
}
