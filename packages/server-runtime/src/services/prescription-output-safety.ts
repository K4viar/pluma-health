import type { Prescription } from "@pluma/contracts/prescription";
import { AppError } from "@pluma/shared/errors";
import type { ClinicalContext } from "../native-clinical/context";
import { requireCurrentPrescriptionSafety } from "../native-clinical/prescription-safety";
import { prescriptionAmendmentPatientFromContext } from "../native-clinical/prescription-context";

/**
 * Formal output is a new clinical action, not retrieval of an existing archived original.
 * Recheck the current safety evidence and protocol inputs against the clinician's
 * immutable approval; a document head alone does not bind newly arrived chart facts.
 */
export function requirePrescriptionClinicalOutput(
  context: ClinicalContext,
  prescription: Prescription,
): void {
  const issue = prescription.issue;
  if (
    !issue ||
    issue.kind !== "prescription" ||
    issue.mode === "clinical_record" ||
    issue.identity.kind !== "complete" ||
    context.intent({
      kind: "prescription",
      purpose: { kind: "prescription" },
      medications: prescription.medications,
      notes: prescription.notes,
      outsideEncounterReason: prescription.outsideEncounterReason,
    }) !== issue.contentDigest
  ) {
    throw new AppError(
      "A receita não corresponde à revisão clínica aprovada. Revise novamente.",
      409,
    );
  }
  requireCurrentPrescriptionSafety(context, prescription);
  if (issue.provenance.kind !== "manual") {
    if (
      !prescription.consultationId ||
      prescription.protocolId !== issue.provenance.protocolId ||
      !issue.protocolContextRevision ||
      context.intent(
        prescriptionAmendmentPatientFromContext(context, prescription.consultationId),
      ) !== issue.protocolContextRevision
    ) {
      throw new AppError(
        "Os dados clínicos do protocolo mudaram. Revise a receita antes de emitir.",
        409,
      );
    }
  } else if (prescription.protocolId) {
    throw new AppError("Revise a origem do protocolo antes de emitir a receita.", 409);
  }
}
