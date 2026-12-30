import type { ClinicalRecord } from "@pluma/clinical-facts/record";
import type { ReviewCategory, SafetyReviewState } from "@pluma/contracts/patient-safety";
import type { ClinicalContext } from "./context";
import { enrichPrescribingContext } from "@pluma/clinical-domain/prescription-assessment";
export function safetyChart(
  context: ClinicalContext,
  patientId: string,
  preloaded?: {
    readonly summaryRecord?: ClinicalRecord<"clinicalSummary"> | null;
    readonly safetyRecords?: readonly ClinicalRecord<"patientSafety">[];
  },
) {
  const summaryRecord =
      preloaded && "summaryRecord" in preloaded
        ? (preloaded.summaryRecord ?? null)
        : context.find("clinicalSummary", patientId),
    summary = summaryRecord?.entity;
  const records = preloaded?.safetyRecords
    ? preloaded.safetyRecords.filter((record) => !record.deleted)
    : context.list("patientSafety", patientId);
  const conflicted = Boolean(
    (summaryRecord && context.vault.readStreamConflict(summaryRecord.streamId)) ||
    records.some((record) => context.vault.readStreamConflict(record.streamId)),
  );
  const entries = records
    .map(({ entity, revision, streamId }) => ({
      ...entity,
      sourceHead: revision.head,
      ...(conflicted && context.vault.readStreamConflict(streamId) && { conflicted: true }),
    }))
    .toSorted((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
  const review = (category: ReviewCategory): SafetyReviewState => {
    const narrative =
      (category === "allergy" ? summary?.allergies : summary?.currentMedications) ?? "";
    const narrativeRevision = summary?.safetyNarrativeRevisions?.[category] ?? null;
    const revision = context.intent({
      patientId,
      category,
      narrative,
      narrativeRevision,
      entries: records
        .flatMap(({ entity, revision: { factId } }) => {
          const version =
            entity.category === category ? factId : entity.exitedSafetyCategories?.[category];
          return version ? [[entity.id, version] as const] : [];
        })
        .toSorted(([a], [b]) => a.localeCompare(b)),
    });
    const hasActive = entries.some((e) => e.category === category && e.status === "active");
    const lastReview = summary?.safetyReviews?.[category] ?? null;
    const state = conflicted
      ? "needs_review"
      : lastReview?.revision === revision
        ? lastReview.disposition
        : narrative.trim() || narrativeRevision || lastReview
          ? "needs_review"
          : hasActive
            ? "structured_unreviewed"
            : "unknown";
    return {
      category,
      narrative,
      revision,
      hasActive,
      lastReview,
      state,
      ...(conflicted && { conflicted }),
    };
  };
  return { entries, reviews: [review("allergy"), review("medication")] };
}
export function prescribingLists(chart: ReturnType<typeof safetyChart>) {
  const active = chart.entries.filter((e) => e.status === "active");
  return enrichPrescribingContext({
    activeAllergies: active
      .filter((e) => e.category === "allergy")
      .map(({ label }) => ({ substance: label })),
    activeMedications: active
      .filter((e) => e.category === "medication")
      .map(({ label }) => ({ name: label })),
    requiresSafetyReview: chart.reviews.some((r) => r.state === "needs_review"),
  });
}
