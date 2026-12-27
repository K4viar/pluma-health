import type { Appointment } from "@pluma/contracts/appointment";
import { Link, useNavigate } from "@tanstack/react-router";
import { Clock3 } from "lucide-react";
import { Badge, EmptyState, Panel, SectionHeader } from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import { AppointmentActions, type useAppointmentActions } from "../agenda/appointment-actions";
import { formatAppointmentTime } from "../agenda/appointment-editor";

export function TodayQueue({
  actions,
  appointments,
  canWrite,
  canSchedule = canWrite,
  nextAppointmentId,
  now,
}: {
  actions: ReturnType<typeof useAppointmentActions>;
  appointments: readonly Appointment[];
  canWrite: boolean;
  canSchedule?: boolean;
  nextAppointmentId: string | null;
  now: number;
}) {
  const navigate = useNavigate();
  const visibleAppointments = appointments;
  return (
    <Panel>
      <SectionHeader
        title="Agenda de hoje"
        action={
          <Link
            to="/agenda"
            className="inline-flex min-h-10 items-center rounded-md border lg:min-h-7 border-clinical-border-strong bg-clinical-surface-elevated px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-subtle"
          >
            Ver agenda completa
          </Link>
        }
      />
      {visibleAppointments.length > 0 ? (
        <div className="grid gap-1.5">
          {visibleAppointments.map((appointment) => {
            const late =
              appointment.status === "scheduled" &&
              Date.parse(appointment.startsAt) + 5 * 60_000 < now;
            const next = appointment.id === nextAppointmentId;
            const patientId = appointment.patientId;
            return (
              <ClickableItem
                as="article"
                key={appointment.id}
                aria-label={`Agendamento de ${appointment.patientName}`}
                tabIndex={patientId ? 0 : undefined}
                onKeyDown={
                  patientId
                    ? (event) => {
                        if (
                          event.key !== "Enter" ||
                          event.defaultPrevented ||
                          event.target !== event.currentTarget
                        )
                          return;
                        event.preventDefault();
                        void navigate({
                          to: "/patients/$patientId",
                          params: { patientId },
                        });
                      }
                    : undefined
                }
                className={`flex min-w-0 flex-col gap-2 rounded-md border border-clinical-border px-2.5 py-2 focus-visible:outline-2 focus-visible:outline-clinical-primary ${
                  next ? "border-clinical-primary/30 bg-clinical-primary/5" : ""
                }`}
                onActivate={
                  patientId
                    ? () =>
                        void navigate({
                          to: "/patients/$patientId",
                          params: { patientId },
                        })
                    : undefined
                }
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="w-20 shrink-0 font-medium text-clinical-text">
                    <div className="flex items-center gap-1.5 tabular-nums">
                      <Clock3 size={14} className="shrink-0" aria-hidden="true" />
                      {formatAppointmentTime(appointment.startsAt)}
                    </div>
                    <div className="mt-0.5 text-xs font-normal text-clinical-muted">
                      {appointment.durationMinutes} min
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-medium text-clinical-text">
                      {appointment.patientId ? (
                        <Link
                          to="/patients/$patientId"
                          params={{ patientId: appointment.patientId }}
                          className="break-words text-clinical-primary underline underline-offset-4"
                        >
                          {appointment.patientName}
                        </Link>
                      ) : (
                        <span className="break-words">{appointment.patientName}</span>
                      )}
                      {late ? <Badge tone="amber">Atrasado</Badge> : null}
                      {next && !late ? (
                        <span className="text-xs font-medium text-clinical-primary">
                          Próximo atendimento
                        </span>
                      ) : null}
                    </div>
                    {appointment.reason ? (
                      <div className="break-words text-sm text-clinical-muted">
                        {appointment.reason}
                      </div>
                    ) : null}
                    {appointment.statusReason ? (
                      <div className="mt-1 break-words text-xs text-clinical-muted">
                        Motivo do status: {appointment.statusReason}
                      </div>
                    ) : null}
                  </div>
                </div>
                <div className="sm:pl-[92px]">
                  <AppointmentActions
                    appointment={appointment}
                    canWrite={canWrite}
                    canSchedule={canSchedule}
                    actions={actions}
                    align="start"
                    primaryStart={next}
                  />
                </div>
              </ClickableItem>
            );
          })}
        </div>
      ) : (
        <EmptyState>Nenhum atendimento agendado para hoje.</EmptyState>
      )}
      {actions.start.error ? (
        <p className="mt-3 text-sm text-clinical-danger-ink" role="alert">
          {actions.start.error.message}
        </p>
      ) : null}
      {actions.updateStatus.error ? (
        <p className="mt-3 text-sm text-clinical-danger-ink" role="alert">
          {actions.updateStatus.error.message}
        </p>
      ) : null}
    </Panel>
  );
}
