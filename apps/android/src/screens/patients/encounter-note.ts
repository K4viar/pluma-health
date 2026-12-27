import {
  consultationOutputSchema,
  type Consultation,
  type EncounterDraft,
} from "@pluma/contracts/consultation";
import {
  noteReceiptIds,
  finishNoteReceipts,
  syncedReceiptIds,
  withheldScribeReceiptIds,
} from "@pluma/client-runtime/scribe-review";
import { readYjsNote, type EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import { clinicalReviewFields } from "@pluma/client-runtime/rx-library";
import { stableJsonStringify } from "@pluma/shared/json";
import type { Hub } from "../../hub";

export const encounterFields = [
  ["title", "Título"],
  ["consultationDate", "Data"],
  ["reasonForEncounter", "Motivo"],
  ["assessment", "Avaliação"],
  ["plan", "Conduta"],
] as const;

export function encounterForm(encounter: Consultation | EncounterDraft) {
  const { title, consultationDate, reasonForEncounter, assessment, plan, clinicalReview } =
    encounter;
  return {
    title,
    consultationDate,
    reasonForEncounter,
    assessment,
    plan,
    clinicalReview: { ...clinicalReview },
  };
}

type Form = ReturnType<typeof encounterForm>;

export function reconcileEncounter(
  form: Form,
  baseline: Consultation | null,
  current: Consultation,
): Form {
  if (!baseline) return form;
  const merged = { ...form, clinicalReview: { ...form.clinicalReview } };
  for (const [key] of encounterFields) {
    if (form[key] === baseline[key]) merged[key] = current[key];
  }
  if (merged.consultationDate !== current.consultationDate) return merged;
  if (form.consultationDate !== merged.consultationDate)
    return { ...merged, clinicalReview: { ...current.clinicalReview } };
  const originalReview =
    baseline.consultationDate === form.consultationDate ? baseline.clinicalReview : undefined;
  for (const [key] of clinicalReviewFields) {
    if (form.clinicalReview[key] === originalReview?.[key]) {
      const value = current.clinicalReview?.[key];
      if (value === undefined) delete merged.clinicalReview[key];
      else merged.clinicalReview[key] = value;
    }
  }
  return merged;
}

export async function saveReviewedEncounter(
  hub: Hub,
  client: EncounterRealtimeClient,
  baseline: Consultation,
  form: Form,
  complete: boolean,
  onSaved: (saved: Consultation) => void,
  expectedDraftRevision: string | null,
) {
  const epoch = hub.http.accessEpoch();
  const connected = () =>
    epoch === hub.http.accessEpoch() && client.getConnectionState() === "connected";
  if (!connected()) throw new Error("Aguarde a sincronização da evolução.");
  if (
    complete &&
    ![form.reasonForEncounter, form.assessment, form.plan].every((value) => value.trim())
  )
    throw new Error("Preencha motivo, avaliação e conduta antes de concluir.");
  const readLocalNote = () => stableJsonStringify(readYjsNote(client.doc));
  const reviewed = readLocalNote();
  const scope =
    epoch === null ? null : { epoch, choiceAt: baseline.aiPreferenceRecordedAt ?? null };
  let receiptIds = scope ? noteReceiptIds(client.doc, scope) : [];
  const synced = scope ? syncedReceiptIds(client.doc, scope) : [];
  if (synced.length) {
    const { receipts } = await hub.clinical.scribeReceipts(baseline.id);
    const draftOnly = new Set(
      receipts
        .filter(
          (r) =>
            r.status === "draft_only" &&
            r.consultationId === baseline.id &&
            r.patientId === baseline.patientId,
        )
        .map((r) => r.id),
    );
    receiptIds = [...new Set([...receiptIds, ...synced.filter((id) => draftOnly.has(id))])].slice(
      0,
      32,
    );
  }
  const snapshot = await hub.clinical.commitYjsSnapshot(baseline.id, {
    expectedUpdatedAt: baseline.updatedAt,
    ...(receiptIds.length > 0 && { scribeReceiptIds: receiptIds }),
  });
  const withheldReceiptIds = withheldScribeReceiptIds(
    receiptIds,
    snapshot.recordedScribeReceiptIds,
  );
  finishNoteReceipts(client.doc, receiptIds);
  if (!connected()) throw new Error("O acesso ao atendimento mudou.");
  const { consultation: current } = await hub.request(
    `/api/consultations/${encodeURIComponent(baseline.id)}`,
    consultationOutputSchema,
  );
  if (
    current.id !== baseline.id ||
    current.patientId !== baseline.patientId ||
    current.status !== "in_progress" ||
    current.yjsSnapshotBlobId !== snapshot.snapshotBlobId ||
    stableJsonStringify(encounterForm(current)) !== stableJsonStringify(encounterForm(baseline))
  )
    throw new Error("O atendimento mudou. Recarregue e revise a versão atual.");
  if (
    reviewed !== stableJsonStringify(current.richTextContentJson) ||
    reviewed !== readLocalNote() ||
    !connected()
  )
    throw new Error("A evolução mudou. Aguarde a sincronização e revise novamente.");
  const { consultation } = await hub.consultations.updateConsultation(baseline.id, {
    ...form,
    clinicalReviewDate: form.consultationDate,
    expectedUpdatedAt: current.updatedAt,
    expectedDraftRevision,
  });
  if (!connected()) throw new Error("O acesso ao atendimento mudou.");
  onSaved(consultation);
  if (complete) {
    if (reviewed !== readLocalNote())
      throw new Error("A evolução mudou durante a revisão. Confira antes de concluir.");
    await hub.consultations.completeConsultation(baseline.id, {
      expectedUpdatedAt: consultation.updatedAt,
    });
  }
  return { withheldReceiptIds };
}
