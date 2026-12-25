import { consultationAllowsAi, matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { useQuery } from "@tanstack/react-query";
import { getAccessEpoch, useAccessScope } from "./access-scope";
import { getConsultation, queryKeys } from "./api";
import { consultationAiStatus } from "./consultation-ai-status";

export { consultationAiStatus } from "./consultation-ai-status";
export type { ConsultationAiStatus } from "./consultation-ai-status";

// Undefined is unresolved scope. Null denotes a genuinely standalone operation.
export function useConsultationAiChoice(
  consultationId: string | null | undefined,
  patientId?: string | null,
) {
  const access = useAccessScope();
  const query = useQuery({
    queryKey: queryKeys.consultationAiChoice(consultationId ?? "none"),
    queryFn: () => getConsultation(consultationId ?? ""),
    enabled: !!consultationId && !access.blocked,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
    refetchOnReconnect: "always",
    // Fallback for a missed record-change push while a linked capture is mounted.
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });
  const current =
    query.isSuccess && query.isFetchedAfterMount ? query.data.consultation : undefined;
  const choiceAt = current?.aiPreferenceRecordedAt ?? null;
  const matches =
    current &&
    current.id === consultationId &&
    (!patientId || current.patientId === patientId) &&
    current.status === "in_progress" &&
    consultationAllowsAi(current.aiPreference);
  const permission =
    !access.blocked &&
    (consultationId === null ||
      (matches ? JSON.stringify([consultationId, access.epoch, choiceAt]) : false));
  const status = consultationAiStatus({
    permission: Boolean(permission),
    blocked: access.blocked,
    consultationId,
    isError: query.isError,
    hasCurrent: Boolean(current),
  });
  async function confirm() {
    if (!permission || getAccessEpoch() !== access.epoch) return false;
    if (consultationId === null) return true;
    if (!consultationId) return false;
    const latest = await getConsultation(consultationId).catch(() => undefined);
    return (
      getAccessEpoch() === access.epoch &&
      !!latest &&
      latest.consultation.id === consultationId &&
      (!patientId || latest.consultation.patientId === patientId) &&
      matchesConsultationAiGrant(latest.consultation, choiceAt)
    );
  }
  return { query, permission, status, confirm };
}
