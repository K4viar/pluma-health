import {
  appointmentConflictsWithGoogle,
  googleBlockLabel,
  googleBlockOnDay,
  googleCalendarConflictLabel,
  googleCalendarReadOnlyLabel,
} from "@pluma/client-runtime/google-calendar";
import type { ScheduleBlock } from "@pluma/contracts/clinical/schedule";
import type { Appointment } from "@pluma/contracts/appointment";
import { civilDate } from "@pluma/shared/agenda-calendar";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { Clock3 } from "lucide-react";
import { ListSkeleton } from "../../components/page-skeleton";
import { Button, EmptyState, Panel, SectionHeader } from "../../components/ui/primitives";
import { ClickableItem } from "../../components/ui/clickable-item";
import type { listAppointments } from "../../lib/api";
import { AppointmentActions, type useAppointmentActions } from "./appointment-actions";
import {
  formatAppointmentDate,
  formatAppointmentTime,
  localDateTimeInput,
  todayLocalDate,
} from "./appointment-editor";
import { dateHeader } from "./calendar-dates";
import { agendaPageSize as pageSize } from "./schedule-queries";

export function AgendaList({
  dayFilter,
  selectedDate,
  total,
  appointmentsQuery,
  appointments,
  blocks,
  blocksFailed,
  canWrite,
  canSchedule = canWrite,
  actions,
  offset,
  setOffset,
}: {
  dayFilter: string | null;
  selectedDate: string;
  total: number;
  appointmentsQuery: UseQueryResult<Awaited<ReturnType<typeof listAppointments>>>;
  appointments: Appointment[];
  blocks: readonly ScheduleBlock[];
  blocksFailed: boolean;
  canWrite: boolean;
  canSchedule?: boolean;
  actions: ReturnType<typeof useAppointmentActions>;
  offset: number;
  setOffset: (offset: number) => void;
}) {
  const navigate = useNavigate();
  const primaryStartId = appointments.find(
    (appointment) =>
      appointment.status === "in_progress" ||
      (appointment.status === "scheduled" &&
        localDateOf(appointment.startsAt) === todayLocalDate()),
  )?.id;
  const googleBlocks = blocks.filter(
    (block) =>
      block.external &&
      (dayFilter
        ? googleBlockOnDay(block, dayFilter)
        : Date.parse(block.external.endsAt) > +civilDate(selectedDate)),
  );
  return (
    <Panel>
      <SectionHeader
        title={
          dayFilter ? `Horários em ${dateHeader.format(civilDate(dayFilter))}` : "Próximos horários"
        }
      />

      {blocksFailed && (
        <p role="alert" className="text-sm text-clinical-danger-ink">
          Não foi possível carregar os bloqueios da agenda.
        </p>
      )}
      {appointmentsQuery.isError ? (
        <div
          className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-danger-ink"
          role="alert"
        >
          <p>Não foi possível carregar a agenda. Nenhum horário foi apresentado como vazio.</p>
          <Button
            className="mt-3"
            variant="secondary"
            onClick={() => void appointmentsQuery.refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      ) : appointmentsQuery.isPending ? (
        <ListSkeleton rows={5} />
      ) : appointments.length > 0 ? (
        <div className="divide-y divide-clinical-border">
          {appointments.map((appointment) => {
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
                className="-mx-2 grid gap-3 rounded-md px-2 py-3 focus-visible:outline-2 focus-visible:outline-clinical-primary md:grid-cols-[160px_1fr_auto] md:items-start"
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
                <div className="font-medium text-clinical-text">
                  <div className="text-xs font-normal text-clinical-muted">
                    {formatAppointmentDate(appointment.startsAt)}
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    <Clock3 size={14} aria-hidden="true" />
                    {formatAppointmentTime(appointment.startsAt)}
                  </div>
                  <div className="mt-0.5 text-xs font-normal text-clinical-muted">
                    {appointment.durationMinutes} min
                  </div>
                </div>
                <div>
                  <div className="font-medium text-clinical-text">
                    {appointment.patientId ? (
                      <Link
                        to="/patients/$patientId"
                        params={{ patientId: appointment.patientId }}
                        className="text-clinical-primary underline underline-offset-4"
                      >
                        {appointment.patientName}
                      </Link>
                    ) : (
                      appointment.patientName
                    )}
                  </div>
                  <div className="text-sm text-clinical-muted">
                    {appointment.reason || "Sem motivo informado"}
                  </div>
                  {appointmentConflictsWithGoogle(appointment, blocks) && (
                    <p className="text-sm font-medium text-clinical-warning-ink">
                      {googleCalendarConflictLabel}
                    </p>
                  )}
                  {appointment.notes || appointment.teamContext ? (
                    <details className="mt-1 text-xs text-clinical-muted">
                      <summary className="cursor-pointer">Notas e contexto</summary>
                      {appointment.notes ? <div className="mt-1">{appointment.notes}</div> : null}
                      {appointment.teamContext ? (
                        <div className="mt-1">{appointment.teamContext}</div>
                      ) : null}
                    </details>
                  ) : null}
                  {appointment.statusReason ? (
                    <div className="mt-1 text-xs text-clinical-muted">
                      Motivo do status: {appointment.statusReason}
                    </div>
                  ) : null}
                </div>
                <AppointmentActions
                  appointment={appointment}
                  canWrite={canWrite}
                  canSchedule={canSchedule}
                  actions={actions}
                  primaryStart={appointment.id === primaryStartId}
                />
              </ClickableItem>
            );
          })}
        </div>
      ) : (
        <EmptyState>Nenhum atendimento encontrado para o filtro selecionado.</EmptyState>
      )}
      {/* Google blocks resolve on their own query; below the appointments
          they cannot push the list the clinician is already reading. */}
      {googleBlocks.length > 0 && (
        <ul className="mt-3 grid gap-1 text-sm" aria-label="Bloqueios do Google Agenda">
          {googleBlocks.map((block) => (
            <li key={block.id} className="rounded-md bg-clinical-surface-subtle p-2">
              <span className="font-medium">{block.reason}</span>
              {" · "}
              {googleCalendarReadOnlyLabel}
              <p className="text-clinical-muted">{googleBlockLabel(block)}</p>
            </li>
          ))}
        </ul>
      )}
      {total > pageSize ? (
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <Button
            variant="secondary"
            disabled={offset === 0 || appointmentsQuery.isFetching}
            onClick={() => setOffset(Math.max(0, offset - pageSize))}
          >
            Página anterior
          </Button>
          <span className="text-clinical-muted">
            Mostrando {offset + 1}–{Math.min(offset + pageSize, total)} de {total}
          </span>
          <Button
            variant="secondary"
            disabled={offset + pageSize >= total || appointmentsQuery.isFetching}
            onClick={() => setOffset(offset + pageSize)}
          >
            Próxima página
          </Button>
        </div>
      ) : null}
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

function localDateOf(startsAt: string): string {
  return localDateTimeInput(new Date(startsAt)).slice(0, 10);
}
