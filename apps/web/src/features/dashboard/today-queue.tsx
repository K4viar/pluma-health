import type { Appointment } from "@pluma/contracts/appointment";
import { Link, useNavigate } from "@tanstack/react-router";
import { Clock3 } from "lucide-react";
import { Badge, EmptyState, Panel, SectionHeader } from "../../components/ui/primitives";
import { clickableRowClass, rowActivationHandler } from "../../components/ui/clickable-row";
import { AppointmentActions, type useAppointmentActions } from "../agenda/appointment-actions";
import { formatAppointmentTime } from "../agenda/appointment-editor";

const queueFilters = [
  { label: "Todos", statuses: null },
  { label: "Aguardando", statuses: ["scheduled"] },
  { label: "Em atendimento", statuses: ["in_progress"] },
  { label: "Concluídos", statuses: ["completed"] },
  { label: "Cancelados ou faltas", statuses: ["cancelled", "no_show"] },
] satisfies { label: string; statuses: Appointment["status"][] | null }[];

const matchesQueue = (appointment: Appointment, statuses: Appointment["status"][] | null) =>
  !statuses || statuses.includes(appointment.status);

export function TodayQueue({
  actions,
  appointments,
  canWrite,
  nextAppointmentId,
  now,
  queueFilter,
  setQueueFilter,
}: {
  actions: ReturnType<typeof useAppointmentActions>;
  appointments: readonly Appointment[];
  canWrite: boolean;
  nextAppointmentId: string | null;
  now: number;
  queueFilter: number;
  setQueueFilter: (value: number) => void;
}) {
  const navigate = useNavigate();
  const visibleAppointments = appointments.filter((appointment) =>
    matchesQueue(appointment, queueFilters[queueFilter]?.statuses ?? null),
  );
  return (
    <Panel>
      <SectionHeader
        title="Agenda de hoje"
        description="Iniciar atendimento, concluir e retornar para a agenda."
        action={
          <Link
            to="/agenda"
            className="inline-flex min-h-10 items-center rounded-md border lg:min-h-7 border-clinical-border-strong bg-clinical-surface-elevated px-2.5 text-xs font-medium text-clinical-text hover:bg-clinical-surface-subtle"
          >
            Ver agenda completa
          </Link>
        }
      />
      <fieldset
        className="mb-2.5 max-w-full min-w-0 border-0 p-0"
        aria-label="Filtros da fila de hoje"
      >
        <div className="flex flex-wrap gap-1">
          {queueFilters.map(({ label, statuses }, index) => (
            <button
              key={label}
              type="button"
              aria-pressed={queueFilter === index}
              onClick={() => setQueueFilter(index)}
              className={`inline-flex min-h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border px-2 text-xs font-medium transition-[background-color,border-color,color,transform] duration-[var(--motion-duration-fast)] active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary lg:min-h-7 ${queueFilter === index ? "border-clinical-primary/45 bg-clinical-primary/10 text-clinical-primary" : "border-clinical-border bg-clinical-surface-subtle text-clinical-muted hover:text-clinical-text"}`}
            >
              {label}{" "}
              <span className="tabular-nums">
                {appointments.filter((appointment) => matchesQueue(appointment, statuses)).length}
              </span>
            </button>
          ))}
        </div>
      </fieldset>
      {visibleAppointments.length > 0 ? (
        <div className="grid gap-1.5">
          {visibleAppointments.map((appointment) => {
            const late =
              appointment.status === "scheduled" &&
              Date.parse(appointment.startsAt) + 5 * 60_000 < now;
            const next = appointment.id === nextAppointmentId;
            return (
              <article
                key={appointment.id}
                aria-label={`Agendamento de ${appointment.patientName}`}
                className={`flex min-w-0 flex-col gap-2 rounded-md border border-clinical-border px-2.5 py-2 ${
                  next ? "border-clinical-primary/30 bg-clinical-primary/5" : ""
                } ${appointment.patientId ? clickableRowClass : ""}`}
                onClick={
                  appointment.patientId
                    ? rowActivationHandler(
                        () =>
                          void navigate({
                            to: "/patients/$patientId",
                            params: { patientId: appointment.patientId as string },
                          }),
                      )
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
                      {next ? <Badge tone="blue">Próximo</Badge> : null}
                    </div>
                    <div className="break-words text-sm text-clinical-muted">
                      {appointment.reason || "Sem motivo informado"}
                    </div>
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
                    actions={actions}
                    align="start"
                  />
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <EmptyState>
          {appointments.length
            ? "Nenhum agendamento com este status."
            : "Nenhum atendimento agendado para hoje."}
        </EmptyState>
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
