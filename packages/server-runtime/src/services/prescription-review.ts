import type { CreatePrescriptionInput } from "@pluma/contracts/prescription";
import { AppError } from "@pluma/shared/errors";
import type { SafetyAlert } from "@pluma/contracts/rx/proposal";

export function warningMessages(alerts: readonly SafetyAlert[]) {
  const blocking = alerts.filter(({ severity }) => severity === "blocking");
  if (blocking.length > 0)
    throw new AppError(blocking.map(({ message }) => message).join(" "), 409);
  return [
    ...new Set(
      alerts.filter(({ severity }) => severity === "warning").map(({ message }) => message),
    ),
  ];
}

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
