import { isDeepStrictEqual } from "node:util";
import type { Prescription } from "@pluma/contracts/prescription";
import type { PrescriptionDeliveryOperation } from "@pluma/contracts/rx/regime";
import {
  medicationCatalogVersion,
  resolveMedicationLines,
} from "@pluma/clinical-domain/medication-catalog";
import {
  assessPrescriptionRegime,
  prescriptionDeliveryDecision,
} from "@pluma/clinical-domain/prescription-regime";
import { AppError } from "@pluma/shared/errors";

export function requirePrescriptionDelivery(
  prescription: Prescription,
  operation: Exclude<PrescriptionDeliveryOperation, "internal_record">,
  issuedAt: string,
) {
  const issue = prescription.issue;
  const assessment = issue?.regimeAssessment;
  const decision = prescriptionDeliveryDecision(assessment, operation, issuedAt);
  if (decision.status === "blocked") throw new AppError(decision.guidance, 409);
  const requiredMode = operation === "paper" ? "paper" : "electronic_candidate";
  if (!issue || issue.mode !== requiredMode || issue.identity.kind !== "complete")
    throw new AppError("A modalidade solicitada precisa de uma revisão documental própria.", 409);
  const current = resolveMedicationLines(prescription.medications);
  if (
    issue.prescriptionSafety?.coverage.catalogVersion !== medicationCatalogVersion ||
    !isDeepStrictEqual(issue.prescriptionSafety.resolvedLines, current) ||
    !isDeepStrictEqual(assessment, assessPrescriptionRegime(current))
  )
    throw new AppError("A classificação dos medicamentos mudou. Revise a receita novamente.", 409);
  return issue;
}
