import type {
  PatientSafetyEntry,
  ReviewPatientSafetyInput,
  SafetyReviewState,
} from "@pluma/contracts/patient-safety";
export function reviewPresentation(review: SafetyReviewState) {
  const allergy = review.category === "allergy";
  return {
    category: allergy ? "Alergias" : "Medicações em uso",
    status: {
      unknown: "Desconhecido (sem confirmação)",
      structured_unreviewed: "Itens ativos registrados; lista não conciliada",
      needs_review: "Relato ou lista alterados; conciliação necessária antes de prescrever",
      none_known: "Ausência conhecida confirmada",
      active_list: "Lista ativa conciliada",
    }[review.state],
    action: review.hasActive
      ? allergy
        ? "Confirmar lista de alergias ativas"
        : "Confirmar lista de medicações ativas"
      : allergy
        ? "Confirmar que não há alergia conhecida"
        : "Confirmar que não há medicação em uso conhecida",
  };
}
export function createReviewCommands(newId: () => string) {
  const previous = new Map<SafetyReviewState["category"], ReviewPatientSafetyInput>();
  return (review: SafetyReviewState): ReviewPatientSafetyInput => {
    const existing = previous.get(review.category);
    if (existing?.expectedRevision === review.revision) return existing;
    const next: ReviewPatientSafetyInput = {
      requestId: newId(),
      category: review.category,
      expectedRevision: review.revision,
      disposition: review.hasActive ? "active_list" : "none_known",
    };
    previous.set(review.category, next);
    return next;
  };
}
type EntryDraft = Pick<PatientSafetyEntry, "label" | "category" | "details">;
export function rebaseSafetyDraft(
  original: EntryDraft,
  draft: EntryDraft,
  remote: EntryDraft,
): EntryDraft {
  return {
    category: draft.category === original.category ? remote.category : draft.category,
    label: draft.label === original.label ? remote.label : draft.label,
    details: draft.details === original.details ? remote.details : draft.details,
  };
}
