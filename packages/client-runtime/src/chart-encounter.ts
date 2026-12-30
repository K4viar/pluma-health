import type { Consultation } from "@pluma/contracts/consultation";

type ChartScope = { readonly patientId: string; readonly accessEpoch: number };
export type VerifiedChartEncounter =
  | (ChartScope & {
      readonly kind: "active";
      readonly encounter: Consultation;
      readonly revision: string;
    })
  | (ChartScope & { readonly kind: "outside" });
export type ChartEncounter =
  | VerifiedChartEncounter
  | { readonly kind: "unresolved"; readonly reason: "loading" | "error" | "stale" };
type Snapshot = {
  readonly status: "pending" | "error" | "success";
  readonly fetchStatus: "idle" | "fetching" | "paused";
  readonly isFetchedAfterMount: boolean;
  readonly isPlaceholderData: boolean;
  readonly data: { readonly consultations: readonly Consultation[] } | undefined;
};

/** Validate before caching, since the same list also feeds read-only history. */
export function requirePatientChartList<T extends { consultations: readonly Consultation[] }>(
  patientId: string,
  result: T,
): T {
  if (result.consultations.some((item) => item.patientId !== patientId))
    throw new Error("O histórico recebido não pertence a este prontuário.");
  return result;
}

/** An old, partial or foreign list does not establish that this patient has no active encounter. */
export function resolveChartEncounter(
  patientId: string,
  accessEpoch: number | null,
  snapshot: Snapshot,
): ChartEncounter {
  if (accessEpoch === null || snapshot.fetchStatus === "paused")
    return { kind: "unresolved", reason: "stale" };
  if (snapshot.status === "error") return { kind: "unresolved", reason: "error" };
  if (snapshot.status === "pending") return { kind: "unresolved", reason: "loading" };
  if (!snapshot.isFetchedAfterMount || snapshot.isPlaceholderData || !snapshot.data)
    return { kind: "unresolved", reason: "stale" };
  let active: Consultation | undefined;
  for (const encounter of snapshot.data.consultations) {
    if (encounter.patientId !== patientId) return { kind: "unresolved", reason: "error" };
    if (encounter.status !== "in_progress") continue;
    if (active) return { kind: "unresolved", reason: "error" };
    active = encounter;
  }
  return active
    ? { kind: "active", patientId, accessEpoch, encounter: active, revision: active.updatedAt }
    : { kind: "outside", patientId, accessEpoch };
}
/** Editor identity excludes the revision, so routine updates preserve work in progress. */
export function chartEncounterKey(scope: VerifiedChartEncounter) {
  return JSON.stringify([
    scope.accessEpoch,
    scope.patientId,
    scope.kind === "active" ? scope.encounter.id : null,
  ]);
}
export function assertSameChartEncounter(expected: ChartEncounter, current: ChartEncounter) {
  if (
    expected.kind !== "unresolved" &&
    current.kind !== "unresolved" &&
    expected.patientId === current.patientId &&
    expected.accessEpoch === current.accessEpoch &&
    ((expected.kind === "outside" && current.kind === "outside") ||
      (expected.kind === "active" &&
        current.kind === "active" &&
        expected.encounter.id === current.encounter.id &&
        expected.revision === current.revision))
  )
    return;
  throw new Error("O contexto do atendimento mudou. Confira o prontuário antes de continuar.");
}
/** The query can be invalidated, or the chart unmounted, before React's next render. */
export function assertChartSnapshotCurrent(
  expected: ChartEncounter,
  patientId: string,
  accessEpoch: number | null,
  cached:
    (Pick<Snapshot, "status" | "data" | "fetchStatus"> & { isInvalidated: boolean }) | undefined,
) {
  assertSameChartEncounter(
    expected,
    !cached || cached.isInvalidated
      ? { kind: "unresolved", reason: "stale" }
      : resolveChartEncounter(patientId, accessEpoch, {
          ...cached,
          isFetchedAfterMount: true,
          isPlaceholderData: false,
        }),
  );
}
