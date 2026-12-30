import { Schema } from "effect";
import type { ScribeClaim, ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import {
  scribeInsertionAllowed,
  ScribeDecisionReceipt,
  ScribeGeneration,
  type ScribeDecisionInput,
  type ScribeDecisionResult,
} from "@pluma/contracts/ai/scribe-decision";
import {
  scribeOriginDigest,
  scribeTextDigest,
  provesScribeRecording,
} from "@pluma/projections/scribe-proof";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import { stableId, vaultAccessId } from "../services/encounter-identity";
import type { ClinicalContext } from "./context";
import { templateOverrideId } from "./library";
import { scribeDraftBasis, provesPrivateDraftEcho } from "./scribe-draft-proof";
import { requireEncounterAi } from "./encounters";

const leaseDurationMs = 15 * 60_000;
const originOf = (claim: ScribeClaim) => ({
  claimId: claim.id,
  section: claim.section,
  support: claim.status,
  proposedDigest: scribeTextDigest(claim.text),
  evidence: claim.evidence.map((e) => ({
    sourceKind: e.sourceKind,
    sourceId: e.sourceId,
    sourceSnapshot: e.sourceSnapshot,
  })),
});
const changed = () =>
  new AppError("A proposta, a sessão ou as fontes mudaram. Gere uma nova proposta.", 409);
const binding = (ctx: ClinicalContext, session: string | undefined) =>
  ctx.intent([vaultAccessId(ctx.vault), ctx.actor.id, session ?? null]);
function normalizeForContainment(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
function noteContainsText(note: string | null | undefined, candidate: string) {
  if (!note) return false;
  if (note.includes(candidate)) return true;
  const target = normalizeForContainment(candidate);
  if (!target) return false;
  return ` ${normalizeForContainment(note)} `.includes(` ${target} `);
}
export function scribeSourceStamp(
  ctx: ClinicalContext,
  patientId: string,
  id: string,
  templateId?: string,
  stage: "review" | "apply" = "review",
) {
  const records = [
    ...ctx
      .listIncludingDeleted("transcriptFinal", patientId)
      .filter((r) => r.entity.encounterId === id),
    ...ctx.listIncludingDeleted("patientSafety", patientId),
    ...ctx.listIncludingDeleted("labResult", patientId),
    ...ctx.listIncludingDeleted("vitalSigns", patientId),
    ...ctx
      .listIncludingDeleted("encounterDraft", patientId)
      .filter((r) => r.entity.consultationId === id && r.entity.authorUserId === ctx.actor.id),
    ctx.find("clinicalSummary", patientId),
    templateId ? ctx.find("documentTemplate", templateOverrideId(ctx.actor.id, templateId)) : null,
    templateId ? ctx.find("documentTemplate", templateId) : null,
  ].filter((r) => r !== null);
  if (
    ctx.vault.readStreamConflict(patientId) ||
    ctx.vault.readStreamConflict(ctx.require("consultation", id).streamId) ||
    records.some((r) => ctx.vault.readStreamConflict(r.streamId))
  )
    throw changed();
  return ctx.intent([
    ctx.patient(patientId).revision.head,
    records
      .filter((r) => stage === "review" || r.kind !== "encounterDraft" || r.deleted)
      .map((r) => r.revision.head)
      .toSorted((a, b) => a.localeCompare(b)),
  ]);
}
type Lease = {
  proposal: ScribeDraftProposal;
  proof: string;
  noteHead: string;
  choiceAt: string;
  session: string | undefined;
  templateId?: string;
  actorId: string;
  vaultId: string;
  expiresAt: number;
  configuredModel: string | null;
};
export class ScribeDecisions {
  private readonly leases = new Map<string, Lease>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  clear() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.leases.clear();
  }
  register(ctx: ClinicalContext, lease: Omit<Lease, "expiresAt" | "actorId" | "vaultId">) {
    const p = lease.proposal;
    const generation: ScribeGeneration = {
      id: p.proposalId,
      consultationId: p.encounterId,
      patientId: p.patientId,
      actorId: ctx.actor.id,
      createdAt: ctx.now(),
      generation: p.generation,
      configuredModel: lease.configuredModel,
      noteSourceHead: lease.noteHead,
      evidenceDigest: lease.proof,
      claimCount: p.grounding?.claims.length ?? 0,
    };
    ctx.save(
      "scribeGeneration",
      p.proposalId,
      {
        ...generation,
        decisionId: stableId("scribe-decision", p.proposalId),
        claimOrigins: (p.grounding?.claims ?? []).map((c) => scribeOriginDigest(originOf(c))),
      },
      null,
      {
        reason: "Proposta do Scribe gerada; sem aplicação clínica.",
      },
    );
    const oldest = this.leases.keys().next();
    if (this.leases.size >= 512 && !oldest.done) {
      clearTimeout(this.timers.get(oldest.value));
      this.timers.delete(oldest.value);
      this.leases.delete(oldest.value);
    }
    this.leases.set(p.proposalId, {
      ...lease,
      actorId: ctx.actor.id,
      vaultId: vaultAccessId(ctx.vault),
      expiresAt: Date.now() + leaseDurationMs,
    });
    // No transcript or proposal is retained past expiry or lock, even if the app goes idle.
    const id = p.proposalId;
    clearTimeout(this.timers.get(id));
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.leases.delete(id);
      }, leaseDurationMs).unref(),
    );
  }
  decide(
    ctx: ClinicalContext,
    id: string,
    input: ScribeDecisionInput,
    session: string | undefined,
    currentProof: (templateId?: string) => {
      proof: string;
      roomId: string | undefined;
      roomNote: unknown;
      notes: readonly (string | null | undefined)[];
    },
  ): typeof ScribeDecisionResult.Type {
    ctx.writePermission();
    const encounter = ctx.require("consultation", id);
    const sessionBinding = binding(ctx, session);
    const intent = { id, input, sessionBinding };
    const replay = ctx.replay("scribeDecision", input.requestId, intent);
    if (replay)
      return {
        receipt: publicReceipt(replay.entity),
        insertions: [],
        replayed: true,
      };
    const choiceAt = requireEncounterAi(encounter.entity);
    if (!choiceAt || ctx.vault.readStreamConflict(encounter.streamId)) throw changed();
    const receiptId = stableId("scribe-decision", input.proposalId);
    const l = this.leases.get(input.proposalId);
    if (
      !l ||
      l.expiresAt <= Date.now() ||
      l.session !== session ||
      l.actorId !== ctx.actor.id ||
      l.vaultId !== vaultAccessId(ctx.vault) ||
      l.proposal.encounterId !== id ||
      l.proposal.patientId !== encounter.entity.patientId ||
      !l.proposal.grounding ||
      l.choiceAt !== choiceAt ||
      encounter.revision.head !== l.noteHead
    )
      throw changed();
    if (ctx.find("scribeDecision", receiptId))
      throw new AppError("Esta proposta já foi revisada.", 409);
    const current = currentProof(l.templateId);
    if (current.proof !== l.proof) throw changed();
    const decisions = new Map(input.decisions.map((d) => [d.claimId, d]));
    if (decisions.size !== input.decisions.length) throw new AppError("Afirmação repetida.", 400);
    const claims = l.proposal.grounding.claims;
    const seen = new Set(claims.map((c) => c.id));
    if (seen.size !== claims.length || [...decisions.keys()].some((k) => !seen.has(k)))
      throw changed();
    const insertions: { claimId: string; section: string; text: string }[] = [];
    const items: ScribeDecisionReceipt["items"][number][] = [];
    for (const claim of claims) {
      const decision = decisions.get(claim.id);
      if (!decision) continue;
      if (decision.action !== "reject" && !scribeInsertionAllowed(l.proposal, claim))
        throw new AppError("Afirmação sem revisão suficiente para inserção.", 409);
      const value =
        decision.action === "reject"
          ? null
          : decision.action === "edit"
            ? decision.text
            : claim.text;
      const lines = value?.split("\n").length ?? 0;
      if (value !== null && (value.length > 8000 || lines > 128))
        throw new AppError("Texto revisado extenso demais.", 400);
      if (value !== null)
        insertions.push({ claimId: claim.id, section: claim.section, text: value });
      items.push({
        ...originOf(claim),
        action: decision.action,
        insertion: value === null ? null : { digest: scribeTextDigest(value), lines },
      });
    }
    const alreadyInNote = insertions.some((item) =>
      current.notes.some((note) => noteContainsText(note, item.text)),
    );
    const receipt = Schema.decodeUnknownSync(ScribeDecisionReceipt)({
      id: receiptId,
      proposalId: input.proposalId,
      consultationId: id,
      patientId: encounter.entity.patientId,
      actorId: ctx.actor.id,
      createdAt: ctx.now(),
      generation: l.proposal.generation,
      configuredModel: l.configuredModel,
      policy: "scribe-claims-v1",
      evidenceDigest: l.proof,
      noteSourceHead: l.noteHead,
      items,
      status: insertions.length ? "draft_only" : "reviewed_only",
    });
    ctx.save(
      "scribeDecision",
      receiptId,
      {
        ...receipt,
        grantAt: choiceAt,
        sessionBinding,
        clinicalStamp: scribeSourceStamp(
          ctx,
          encounter.entity.patientId,
          id,
          l.templateId,
          "apply",
        ),
        draftBasis: scribeDraftBasis(ctx, encounter, current.roomNote),
        // An existing unsaved manual paragraph cannot be turned into a Scribe use by retagging it.
        recordingRoom:
          current.roomId && insertions.length && !alreadyInNote ? ctx.intent(current.roomId) : null,
        ...(l.templateId && { templateId: l.templateId }),
      },
      intent,
      { requestId: input.requestId, reason: "Decisão clínica sobre a proposta do Scribe." },
    );
    return { receipt, insertions: alreadyInNote ? [] : insertions, replayed: false };
  }
}
const publicReceipt = (entity: ScribeDecisionReceipt): ScribeDecisionReceipt =>
  Schema.decodeUnknownSync(ScribeDecisionReceipt)(entity);
export function listScribeReviews(ctx: ClinicalContext, id: string) {
  const { patientId } = ctx.require("consultation", id).entity;
  return {
    receipts: ctx
      .list("scribeDecision", patientId)
      .filter((r) => r.entity.consultationId === id)
      .map((r) => publicReceipt(r.entity)),
    generations: ctx
      .list("scribeGeneration", patientId)
      .filter((r) => r.entity.consultationId === id)
      .map((r) => Schema.decodeUnknownSync(ScribeGeneration)(r.entity)),
  };
}
export function recordScribeApplications(
  ctx: ClinicalContext,
  prior: ClinicalRecord<"consultation">,
  saved: ClinicalRecord<"consultation">,
  ids: readonly string[],
  roomId: string,
  snapshotDigest: string,
  session: string | undefined,
  allowedReceiptIds?: ReadonlySet<string>,
): readonly string[] {
  const recorded: string[] = [];
  for (const id of new Set(ids)) {
    if (allowedReceiptIds && !allowedReceiptIds.has(id)) continue;
    const r = ctx.find("scribeDecision", id);
    if (!r || r.deleted || ctx.vault.readStreamConflict(r.streamId)) continue;
    const v = r.entity;
    if (
      v.status !== "draft_only" ||
      v.patientId !== saved.entity.patientId ||
      v.consultationId !== saved.entity.id ||
      v.actorId !== ctx.actor.id ||
      v.noteSourceHead !== prior.revision.head ||
      v.recordingRoom !== ctx.intent(roomId) ||
      v.sessionBinding !== binding(ctx, session) ||
      v.grantAt !== saved.entity.aiPreferenceRecordedAt ||
      saved.entity.aiPreference !== "informed" ||
      !provesScribeRecording(
        v,
        prior.entity.richTextContentJson,
        saved.entity.richTextContentJson,
      ) ||
      !provesPrivateDraftEcho(ctx, prior, v.draftBasis, saved.entity.richTextContentJson)
    )
      continue;
    // A source dispute never prevents a manual save; only the attribution is withheld.
    try {
      if (
        v.clinicalStamp !==
        scribeSourceStamp(ctx, v.patientId, v.consultationId, v.templateId, "apply")
      )
        continue;
    } catch (err) {
      if (err instanceof AppError && err.status === 409) continue;
      throw err;
    }
    ctx.save(
      "scribeDecision",
      id,
      {
        ...v,
        status: "recorded",
        recordedSnapshotDigest: snapshotDigest,
        recordedRevision: {
          revisionId: saved.revision.factId,
          sourceHead: saved.revision.head,
          recordedAt: saved.recordedAt,
        },
      },
      null,
      {
        type: "ScribeDecisionRecorded.v1",
        reason: "Afirmações marcadas confirmadas na revisão gravada.",
      },
    );
    recorded.push(id);
  }
  return recorded;
}
