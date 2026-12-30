import type { ClinicalContext } from "./context";
import { listPatientLabTimeline } from "@pluma/projections/longitudinal";
import { AppError } from "@pluma/shared/errors";

/** Hiding just the disputed row allows an older result or a derived renal estimate to take its place. */
export function currentLabTimeline(timeline: ReturnType<typeof listPatientLabTimeline>) {
  if (timeline.some((entry) => entry.lab.pendingConflict))
    throw new AppError(
      "Há resultados laboratoriais com versões divergentes. Consulte as revisões e resolva o conflito antes de usar o prontuário como fonte atual.",
      409,
    );
  return timeline;
}

export function labReceipt(
  context: ClinicalContext,
  patientId: string,
  timeline: ReturnType<typeof listPatientLabTimeline>,
) {
  return {
    patientId,
    version: context.intent(
      currentLabTimeline(timeline).map(({ lab }) => [lab.id, lab.sourceHead]),
    ),
  };
}
/** Re-evaluate in the same final transaction that returns or persists generated text. */
export function verifyLabReceipt(
  context: ClinicalContext,
  receipt: ReturnType<typeof labReceipt> | null,
) {
  if (!receipt) return;
  const current = labReceipt(
    context,
    receipt.patientId,
    listPatientLabTimeline(context.vault, receipt.patientId),
  );
  if (current.version !== receipt.version)
    throw new AppError(
      "Os resultados laboratoriais mudaram durante a geração. Confira as fontes e tente novamente.",
      409,
    );
}
