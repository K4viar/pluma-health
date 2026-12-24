import type { CreatePrescriptionInput } from "@pluma/contracts/prescription";
import { AppError } from "@pluma/shared/errors";

export function requireWarningOverride(
  warnings: string[],
  override: CreatePrescriptionInput["warningOverride"] | undefined,
) {
  if (!override && warnings.length === 0) return null;
  if (
    !override?.acknowledged ||
    override.reason.trim().length < 5 ||
    override.reviewedWarnings.length !== warnings.length ||
    warnings.some((warning) => !override.reviewedWarnings.includes(warning))
  ) {
    throw new AppError(
      "Revise os alertas e registre o motivo da decisão clínica antes de emitir.",
      409,
    );
  }
  return warnings.length > 0 ? override : null;
}
