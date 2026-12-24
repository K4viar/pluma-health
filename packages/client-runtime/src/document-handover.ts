import type { DocumentIssueSnapshot, DocumentKind } from "@pluma/contracts/clinical/document-issue";
import type { PatientDocument } from "@pluma/contracts/patient-document";

export type HandoverResource = {
  label: string;
  state: "pending" | "failed" | "confirmed";
};
export type HandoverState =
  | { kind: "ready"; confirmed: string[] }
  | {
      kind: "loading" | "partial" | "unavailable";
      pending: string[];
      failed: string[];
      confirmed: string[];
    };

export function resolveDocumentHandover(resources: readonly HandoverResource[]): HandoverState {
  const pending = resources.filter((item) => item.state === "pending").map(({ label }) => label);
  const failed = resources.filter((item) => item.state === "failed").map(({ label }) => label);
  const confirmed = resources
    .filter((item) => item.state === "confirmed")
    .map(({ label }) => label);
  if (!pending.length && !failed.length) return { kind: "ready", confirmed };
  return {
    kind: confirmed.length ? "partial" : failed.length ? "unavailable" : "loading",
    pending,
    failed,
    confirmed,
  };
}

export function classifyHandoverResource(
  label: string,
  query: {
    isError: boolean;
    isSuccess: boolean;
    isFetching: boolean;
    isPaused: boolean;
    isPlaceholderData: boolean;
  },
): HandoverResource {
  return {
    label,
    state: query.isError
      ? "failed"
      : query.isSuccess && !query.isFetching && !query.isPaused && !query.isPlaceholderData
        ? "confirmed"
        : "pending",
  };
}

export function handoverStatusMessage(state: Exclude<HandoverState, { kind: "ready" }>): string {
  const title =
    state.kind === "partial"
      ? "Parte dos documentos ainda não foi confirmada."
      : state.kind === "unavailable"
        ? "Não foi possível confirmar os documentos."
        : "Carregando documentos…";
  return [
    title,
    ...(state.confirmed.length ? [`Listas confirmadas: ${state.confirmed.join(", ")}.`] : []),
    ...(state.failed.length ? [`Falha: ${state.failed.join(", ")}.`] : []),
    ...(state.pending.length ? [`Aguardando: ${state.pending.join(", ")}.`] : []),
    "As ações para todos os documentos aguardam a conferência completa.",
  ].join(" ");
}

export function extendDocumentHandover(
  state: HandoverState,
  resource: HandoverResource,
): HandoverState {
  return resolveDocumentHandover([
    ...state.confirmed.map((label) => ({ label, state: "confirmed" as const })),
    ...(state.kind === "ready"
      ? []
      : state.pending.map((label) => ({ label, state: "pending" as const }))),
    ...(state.kind === "ready"
      ? []
      : state.failed.map((label) => ({ label, state: "failed" as const }))),
    resource,
  ]);
}

export type DocumentHandoverCandidate = {
  kind: DocumentKind;
  id: string;
  patientId: string;
  sourceHead: string;
  issueReviewDigest: string;
  mode: "paper" | "electronic_candidate";
};

// A candidate only opens a review or exact archive. It is not authorization to render or emit.
export function documentHandoverCandidate(
  kind: DocumentKind,
  patientId: string,
  item: {
    id: string;
    patientId: string;
    sourceHead?: string | undefined;
    issue?:
      | Pick<
          DocumentIssueSnapshot,
          "kind" | "mode" | "identity" | "regimeAssessment" | "reviewDigest"
        >
      | undefined;
  },
): DocumentHandoverCandidate | undefined {
  const { issue, sourceHead } = item;
  if (
    patientId !== item.patientId ||
    !sourceHead ||
    !issue ||
    issue.kind !== kind ||
    issue.mode === "clinical_record" ||
    issue.identity.kind !== "complete" ||
    (issue.identity.subject.kind === "patient" && issue.identity.subject.patientId !== patientId) ||
    (kind === "prescription" &&
      (issue.regimeAssessment?.kind !== "single" || issue.regimeAssessment.regime !== "ordinary"))
  )
    return undefined;
  return {
    kind,
    id: item.id,
    patientId,
    sourceHead,
    issueReviewDigest: issue.reviewDigest,
    mode: issue.mode,
  };
}

export function hasSourceArchive(
  candidate: DocumentHandoverCandidate,
  archives: readonly PatientDocument[],
) {
  return archives.some(
    ({ patientId, signedPdf }) =>
      patientId === candidate.patientId &&
      signedPdf?.sourceKind === candidate.kind &&
      signedPdf.sourceId === candidate.id &&
      signedPdf.sourceHead === candidate.sourceHead,
  );
}

export function handoverOriginal(
  candidate: DocumentHandoverCandidate,
  archives: readonly PatientDocument[],
) {
  if (candidate.mode !== "electronic_candidate") return undefined;
  return archives.find(
    ({ patientId, signedPdf }) =>
      patientId === candidate.patientId &&
      signedPdf?.sourceKind === candidate.kind &&
      signedPdf.sourceId === candidate.id &&
      signedPdf.sourceHead === candidate.sourceHead &&
      signedPdf.issueReviewDigest === candidate.issueReviewDigest &&
      signedPdf.sourceOrigin !== "external_reviewed",
  );
}

export function matchesPaperOutput(
  candidate: DocumentHandoverCandidate,
  output: {
    status: string;
    kind: DocumentKind;
    sourceId: string;
    patientId: string;
    sourceHead: string;
    issueReviewDigest?: string | undefined;
  },
) {
  return (
    candidate.mode === "paper" &&
    output.status === "paper" &&
    output.kind === candidate.kind &&
    output.sourceId === candidate.id &&
    output.patientId === candidate.patientId &&
    output.sourceHead === candidate.sourceHead &&
    output.issueReviewDigest === candidate.issueReviewDigest
  );
}
