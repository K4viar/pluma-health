import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { googleCalendarConflictLabel } from "@pluma/client-runtime/google-calendar";
import type { AppointmentConflictReview } from "@pluma/contracts/appointment";
import { ActivityIcon, Button, Field, Input } from "../../components/ui/primitives";
import { queryKeys } from "../../lib/api";
import { checkScheduleConflicts, type ScheduleConflictInput } from "../../lib/api/schedule";
import { useDebouncedValue } from "../../lib/use-debounced-value";

export function useScheduleReview(input: ScheduleConflictInput, enabled: boolean) {
  const key = JSON.stringify(input);
  const debounced = useDebouncedValue(key, 250);
  const query = useQuery({
    queryKey: [...queryKeys.appointmentsRoot, "schedule-conflicts", key],
    queryFn: () => checkScheduleConflicts(input),
    enabled: enabled && key === debounced,
  });
  const [intent, setIntent] = useState<{ token: string; reason: string; confirmed: boolean }>();
  const warnings =
    enabled && key === debounced && query.isSuccess && !query.isFetching ? query.data : undefined;
  const token = warnings?.[0]?.reviewKey;
  const review = intent?.token === token ? intent : undefined;
  const conflictReview: AppointmentConflictReview | undefined =
    token &&
    warnings?.every((warning) => warning.reviewKey === token) &&
    review?.confirmed &&
    review.reason.trim().length >= 3
      ? { reviewKey: token, reason: review.reason.trim() }
      : undefined;
  return {
    enabled,
    warnings,
    ready: !enabled || Boolean(warnings && (!warnings.length || conflictReview)),
    conflictReview,
    reason: review?.reason ?? "",
    confirmed: review?.confirmed ?? false,
    setReason: (reason: string) => token && setIntent({ token, reason, confirmed: false }),
    setConfirmed: (confirmed: boolean) =>
      token && setIntent({ token, reason: review?.reason ?? "", confirmed }),
    error: key === debounced && query.isError,
    refresh: () => {
      setIntent(undefined);
      return query.refetch();
    },
  };
}

export function ScheduleReviewField({ review }: { review: ReturnType<typeof useScheduleReview> }) {
  if (!review.enabled) return null;
  if (review.error)
    return (
      <div role="alert">
        <p>Não foi possível verificar conflitos.</p>
        <Button type="button" variant="secondary" onClick={() => void review.refresh()}>
          Verificar novamente
        </Button>
      </div>
    );
  const warnings = review.warnings;
  const hasWarnings = Boolean(warnings?.length);
  return (
    <div
      hidden={warnings?.length === 0}
      className={
        hasWarnings
          ? "grid gap-2 rounded-lg border border-clinical-warning/40 bg-clinical-warning-surface p-3 text-sm text-clinical-warning"
          : undefined
      }
    >
      <output className={hasWarnings ? "grid gap-2" : undefined}>
        {!warnings ? (
          <span className="inline-flex items-center gap-2 text-sm text-clinical-muted">
            <ActivityIcon kind="search" />
            <span>Verificando conflitos...</span>
          </span>
        ) : hasWarnings ? (
          <>
            <span className="font-semibold">Conflito de agenda</span>
            <span>
              {warnings.map((warning) => (
                <span
                  className="block"
                  key={warning.kind + (warning.conflictingId ?? warning.message)}
                >
                  {warning.kind === "google_calendar" ? googleCalendarConflictLabel + ": " : ""}
                  {warning.message}
                </span>
              ))}
            </span>
          </>
        ) : null}
      </output>
      {hasWarnings && (
        <>
          <Field label="Motivo do encaixe">
            <Input
              value={review.reason}
              maxLength={1000}
              onChange={(e) => review.setReason(e.target.value)}
            />
          </Field>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={review.confirmed}
              disabled={review.reason.trim().length < 3}
              onChange={(e) => review.setConfirmed(e.target.checked)}
            />
            Confirmo o encaixe apesar dos conflitos atuais
          </label>
        </>
      )}
    </div>
  );
}
