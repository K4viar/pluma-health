import { Schema } from "effect";
import { documentIssueSnapshotSchema } from "@pluma/contracts/clinical/document-issue";
import type { ClinicalRevision } from "@pluma/contracts/revision";

const kinds = new Set(["prescription", "examRequest", "medicalCertificate", "encounterDocument"]);

/** Use immutable revision evidence only. Never substitute the logged-in clinician's identity. */
export function documentRevisionIdentity(revision: ClinicalRevision) {
  if (!kinds.has(revision.entityType)) return null;
  const value = revision.nextSnapshot;
  const issue =
    value && typeof value === "object" && !Array.isArray(value) ? value.issue : undefined;
  const confirmed = Schema.decodeUnknownResult(documentIssueSnapshotSchema)(issue);
  const common = {
    actorUserId: revision.actorUserId,
    sourceHead: revision.sourceHead ?? null,
  };
  return confirmed._tag === "Success"
    ? {
        ...common,
        kind: "reviewed" as const,
        issuer: confirmed.success.identity.issuer.name,
        identityComplete: confirmed.success.identity.kind === "complete",
        mode: confirmed.success.mode,
        registration: confirmed.success.identity.issuer.registrationVerification,
        origin:
          confirmed.success.provenance.kind === "ai_proposal"
            ? "Proposta de IA revisada pelo profissional"
            : confirmed.success.provenance.kind === "protocol_amendment"
              ? "Revisão de protocolo"
              : "Registro manual",
      }
    : { ...common, kind: "unconfirmed" as const };
}
