import type { AppointmentStatus } from "@pluma/contracts/appointment";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { CalendarPlus, ListPlus, Settings2 } from "lucide-react";
import { useState } from "react";
import { CalendarSkeleton, ListSkeleton, UpdatingNotice } from "../../components/page-skeleton";
import { Button, LoadingNotice, Panel } from "../../components/ui/primitives";
import {
  getPatient,
  getSession,
  listCalendarAppointments,
  listAppointments,
  queryKeys,
} from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import { AgendaFilters } from "./agenda-filters";
import { AgendaList } from "./agenda-list";
import { AppointmentActions, useAppointmentActions } from "./appointment-actions";
import {
  appointmentDayWindow,
  formatAppointmentDate,
  formatAppointmentTime,
  localDateTimeInput,
  todayLocalDate,
} from "./appointment-editor";
import { AppointmentPopover } from "./appointment-popover";
import { calendarDays, type AgendaView } from "./calendar-dates";
import { CalendarGrid } from "./calendar-grid";
import { NewAppointment, type AppointmentSeed } from "./new-appointment";
import { agendaPageSize as pageSize } from "./schedule-queries";
import { ScheduleDialog } from "./schedule-controls";
import { WaitlistDrawer } from "./waitlist-drawer";

export function AgendaPage({
  date,
  status,
  newAppointment,
  requestedPatientId,
}: {
  date?: string | undefined;
  status?: AppointmentStatus | undefined;
  newAppointment?: boolean | undefined;
  requestedPatientId?: string | undefined;
}) {
  const navigate = useNavigate();
  const selectedDate = date ?? todayLocalDate();
  const [view, setView] = useState<AgendaView>("Lista");
  const [clinician, setClinician] = useState("");
  const [page, setPage] = useState({ key: "", offset: 0 });
  const [seed, setSeed] = useState<AppointmentSeed | null>(null);
  const [waitlistOpen, setWaitlistOpen] = useState(false);
  const [inspection, setInspection] = useState<{ id: string; anchor: HTMLElement } | null>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const actor = session.data?.user;
  const role = actor?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const canSchedule = roleHasPermission(role, "schedule:write");
  const canRegisterPatient = roleHasPermission(role, "patients:write");
  const routedPatientId = newAppointment && !seed && requestedPatientId ? requestedPatientId : "";
  const routedPatient = useQuery({
    queryKey: queryKeys.patient(routedPatientId),
    queryFn: () => getPatient(routedPatientId),
    enabled: canSchedule && Boolean(routedPatientId),
  });
  const professionals = useQuery({
    queryKey: schedule.scheduleKeys.resource("professionals"),
    queryFn: schedule.listScheduleProfessionals,
    enabled: Boolean(actor),
  });
  const days = calendarDays(view, selectedDate);
  const start = days[0] ?? selectedDate;
  const end = days.at(-1) ?? selectedDate;
  const dayFilter = view === "Lista" ? (date ?? null) : null;
  const queryInput = {
    ...(view === "Lista"
      ? dayFilter
        ? {
            startsFrom: appointmentDayWindow(dayFilter).startsFrom,
            startsBefore: appointmentDayWindow(dayFilter).startsBefore,
          }
        : { startsFrom: appointmentDayWindow(todayLocalDate()).startsFrom }
      : {
          startsFrom: appointmentDayWindow(start).startsFrom,
          startsBefore: appointmentDayWindow(end).startsBefore,
        }),
    ...(status ? { status } : {}),
    ...(clinician ? { clinicianUserId: clinician } : {}),
  };
  const pageKey = JSON.stringify([queryInput, view]);
  const offset = page.key === pageKey ? page.offset : 0;
  const setOffset = (offsetLocal: number) => setPage({ key: pageKey, offset: offsetLocal });
  const loadAll = view !== "Lista";
  const appointmentsQuery = useQuery({
    queryKey: queryKeys.appointments(JSON.stringify([queryInput, loadAll, loadAll ? 0 : offset])),
    queryFn: async ({ signal }) => {
      if (!loadAll) return listAppointments({ ...queryInput, limit: pageSize, offset }, signal);
      const appointments = await listCalendarAppointments(queryInput, signal);
      return { appointments, total: appointments.length };
    },
  });
  const blocks = useQuery({
    queryKey: schedule.scheduleKeys.resource("blocks", "all"),
    queryFn: () => schedule.listScheduleBlocks("all"),
  });
  const holidays = useQuery({
    queryKey: schedule.scheduleKeys.resource("upcoming", start, days.length),
    queryFn: () => schedule.listUpcomingHolidays(start, days.length),
    enabled: view !== "Lista",
  });
  const actions = useAppointmentActions();
  const appointments = appointmentsQuery.data?.appointments ?? [];
  const total = appointmentsQuery.data?.total ?? 0;
  const scheduleBlocks = (blocks.data ?? []).filter(
    (block) => !clinician || !block.clinicianUserId || block.clinicianUserId === clinician,
  );
  const inspected = appointments.find(({ id }) => id === inspection?.id);
  const newSeed = {
    startsAt:
      selectedDate === todayLocalDate() ? localDateTimeInput(new Date()) : selectedDate + "T09:00",
    clinicianUserId: clinician || (canWrite ? actor?.id : professionals.data?.[0]?.id),
  };

  const updateSearch = (next: { date?: string | null; status?: AppointmentStatus | null }) => {
    const nextDate = next.date === null ? undefined : (next.date ?? date);
    const nextStatus = next.status === null ? undefined : (next.status ?? status);
    void navigate({
      to: "/agenda",
      search: {
        ...(nextDate ? { date: nextDate } : {}),
        ...(nextStatus ? { status: nextStatus } : {}),
      },
      replace: true,
    });
  };

  function closeAppointment() {
    setSeed(null);
    if (newAppointment) updateSearch({});
  }

  return (
    <div className="grid min-w-0 gap-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Agenda
          </h1>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Button
            type="button"
            variant="secondary"
            className="flex-1 sm:flex-none"
            onClick={() => setWaitlistOpen(true)}
          >
            <ListPlus size={16} aria-hidden="true" /> Lista de espera
          </Button>
          {roleHasPermission(role, "settings:read") ? (
            <Link
              to="/settings"
              search={{ section: "schedule" }}
              className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-md border border-clinical-border bg-clinical-surface px-3 text-sm font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary sm:flex-none"
            >
              <Settings2 size={16} aria-hidden="true" /> Configurações da agenda
            </Link>
          ) : null}
          {canSchedule ? (
            <Button
              type="button"
              className="order-first w-full sm:order-none sm:w-auto"
              onClick={() => setSeed(newSeed)}
            >
              <CalendarPlus size={16} aria-hidden="true" /> Novo agendamento
            </Button>
          ) : null}
        </div>
      </header>

      <AgendaFilters
        status={status}
        view={view}
        selectedDate={selectedDate}
        dateFilter={dayFilter}
        hasDate={Boolean(date)}
        days={days}
        clinician={clinician}
        professionals={professionals.data}
        updateSearch={updateSearch}
        setView={setView}
        setClinician={setClinician}
      />

      <div className="flex min-h-5 items-center justify-end">
        {appointmentsQuery.isFetching && !appointmentsQuery.isPending ? <UpdatingNotice /> : null}
      </div>
      {appointmentsQuery.isPending ? (
        view === "Lista" ? (
          <Panel>
            <ListSkeleton rows={5} />
          </Panel>
        ) : (
          <CalendarSkeleton columns={view === "Dia" ? 1 : 7} />
        )
      ) : view === "Lista" ? (
        <AgendaList
          dayFilter={dayFilter}
          selectedDate={selectedDate}
          total={total}
          appointmentsQuery={appointmentsQuery}
          appointments={appointments}
          blocks={scheduleBlocks}
          blocksFailed={blocks.isError}
          canWrite={canWrite}
          canSchedule={canSchedule}
          actions={actions}
          offset={offset}
          setOffset={setOffset}
        />
      ) : appointmentsQuery.isError ? (
        <Panel>
          <p role="alert">Não foi possível carregar a agenda.</p>
          <Button variant="secondary" onClick={() => void appointmentsQuery.refetch()}>
            Tentar novamente
          </Button>
        </Panel>
      ) : (
        <>
          {blocks.isError || holidays.isError ? (
            <p role="alert" className="text-sm text-clinical-danger">
              Não foi possível carregar bloqueios ou feriados.
            </p>
          ) : null}
          <CalendarGrid
            view={view}
            date={selectedDate}
            days={days}
            appointments={appointments}
            blocks={scheduleBlocks}
            holidays={holidays.data ?? []}
            onInspect={(id, anchor) => setInspection({ id, anchor })}
            onCreate={canSchedule ? (startsAt) => setSeed({ ...newSeed, startsAt }) : undefined}
          />
        </>
      )}
      {inspected && inspection ? (
        <AppointmentPopover
          title={inspected.patientName}
          anchor={inspection.anchor}
          onClose={() => {
            actions.close(inspected.id);
            setInspection(null);
          }}
        >
          <p className="text-sm text-clinical-muted">
            {formatAppointmentDate(inspected.startsAt)} ·{" "}
            {formatAppointmentTime(inspected.startsAt)} · {inspected.durationMinutes} min
          </p>
          {inspected.reason ? <p>{inspected.reason}</p> : null}
          {inspected.notes ? (
            <p className="text-sm text-clinical-muted">{inspected.notes}</p>
          ) : null}
          {inspected.teamContext ? (
            <p className="text-sm text-clinical-muted">{inspected.teamContext}</p>
          ) : null}
          <AppointmentActions
            appointment={inspected}
            canWrite={canWrite}
            canSchedule={canSchedule}
            actions={actions}
          />
          {actions.start.error || actions.updateStatus.error ? (
            <p role="alert">{(actions.start.error ?? actions.updateStatus.error)?.message}</p>
          ) : null}
        </AppointmentPopover>
      ) : null}
      {waitlistOpen ? (
        <WaitlistDrawer
          canWrite={canSchedule}
          onClose={() => setWaitlistOpen(false)}
          professionals={professionals.data ?? []}
          onBook={(entry) => {
            setWaitlistOpen(false);
            setSeed({
              ...newSeed,
              clinicianUserId: entry.clinicianUserId ?? newSeed.clinicianUserId,
              serviceId: entry.serviceId ?? undefined,
              patient: { id: entry.patientId, fullName: entry.patientName },
              waitlistId: entry.id,
            });
          }}
        />
      ) : null}
      {canSchedule && (seed || newAppointment) ? (
        routedPatientId && !routedPatient.isSuccess ? (
          <ScheduleDialog title="Novo agendamento" onClose={closeAppointment} drawer>
            {routedPatient.isError ? (
              <p role="alert">Não foi possível carregar o paciente para o agendamento.</p>
            ) : (
              <LoadingNotice kind="load">Carregando paciente...</LoadingNotice>
            )}
          </ScheduleDialog>
        ) : (
          <NewAppointment
            key={routedPatientId}
            seed={
              seed ?? {
                ...newSeed,
                ...(routedPatient.data ? { patient: routedPatient.data.patient } : {}),
              }
            }
            onClose={closeAppointment}
            professionals={professionals.data ?? []}
            canRegisterPatient={canRegisterPatient}
          />
        )
      ) : null}
    </div>
  );
}
