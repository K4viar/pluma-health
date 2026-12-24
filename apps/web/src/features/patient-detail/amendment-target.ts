type ObservedDocument = { id: string; patientId: string; updatedAt: string };

export function amendmentTargetError(
  records: readonly ObservedDocument[] | undefined,
  patientId: string,
  id: string | null,
  expectedUpdatedAt: string | null,
): string | null {
  if (!id) return null;
  const target = records?.find((item) => item.id === id && item.patientId === patientId);
  return !expectedUpdatedAt || target?.updatedAt !== expectedUpdatedAt
    ? "O documento ou a revisão não pertence ao histórico atual deste paciente. Reabra o registro para revisar."
    : null;
}

// The draft envelope belongs to its editor's current consultation; the historical
// target belongs to this patient, but not necessarily to that consultation.
export function requireAmendmentTarget(
  records: readonly ObservedDocument[] | undefined,
  patientId: string,
  id: string,
  expectedUpdatedAt: string | null,
): string {
  const error = amendmentTargetError(records, patientId, id, expectedUpdatedAt);
  if (error || !expectedUpdatedAt) throw new Error(error ?? "Revisão indisponível.");
  return expectedUpdatedAt;
}
