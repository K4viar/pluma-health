export type ConsultationAiStatus = "authorized" | "verifying" | "denied" | "error";

// Denial is only known after a fresh response for this consultation;
// until then the state is "verifying", never a false "no authorization".
export function consultationAiStatus(input: {
  permission: boolean;
  blocked: boolean;
  consultationId: string | null | undefined;
  isError: boolean;
  hasCurrent: boolean;
}): ConsultationAiStatus {
  if (input.permission) return "authorized";
  if (input.blocked || input.consultationId === undefined) return "verifying";
  if (input.isError) return "error";
  return input.hasCurrent ? "denied" : "verifying";
}
