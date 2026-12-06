import { roleHasPermission } from "@medsuite/contracts/permissions";
import { Skeleton } from "@medsuite/ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/primitives";
import {
  getDashboard,
  getEnvironment,
  getSession,
  getSettingsStatus,
  listPatients,
  queryKeys,
} from "../../lib/api";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useAppointmentActions } from "../agenda/appointment-actions";
import { appointmentDayWindow } from "../agenda/appointment-editor";
import { useWebSocketStatus } from "../websocket";
import { DashboardStats } from "./dashboard-stats";
import { LocalStatus } from "./local-status";
import { AppointmentForm } from "./appointment-form";
import { PatientSearch } from "./patient-search";
import { TodayQueue } from "./today-queue";

export function DashboardPage() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const [search, setSearch] = useState("");
  const [queueFilter, setQueueFilter] = useState(0);
  const debouncedSearch = useDebouncedValue(search, 220);
  const searchRef = useRef<HTMLInputElement>(null);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const role = session.data?.user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const dayWindow = appointmentDayWindow(new Date(now));
  const dashboard = useQuery({
    queryKey: [...queryKeys.dashboard, dayWindow.startsFrom],
    queryFn: () => getDashboard(dayWindow),
  });
  const settings = useQuery({ queryKey: queryKeys.settingsStatus, queryFn: getSettingsStatus });
  const environment = useQuery({
    queryKey: queryKeys.environment,
    queryFn: ({ signal }) => getEnvironment(signal),
    staleTime: 60_000,
  });
  const ws = useWebSocketStatus();
  const actions = useAppointmentActions();
  const data = dashboard.data;

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "/" && !isEditableElement(document.activeElement)) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  const globalPatientsQuery = useQuery({
    queryKey: queryKeys.patients(debouncedSearch),
    queryFn: () => listPatients(debouncedSearch),
    enabled: debouncedSearch.trim().length >= 2,
    placeholderData: (previous) => previous,
  });
  const visiblePatients = useMemo(
    () =>
      debouncedSearch.trim().length >= 2
        ? (globalPatientsQuery.data?.patients ?? [])
        : (data?.recentPatients ?? []),
    [data?.recentPatients, debouncedSearch, globalPatientsQuery.data?.patients],
  );
  const appointments = data?.todayAppointments ?? [];
  const nextAppointmentId = useMemo(
    () =>
      data?.todayAppointments.find(
        (appointment) => appointment.status === "in_progress" || appointment.status === "scheduled",
      )?.id ?? null,
    [data?.todayAppointments],
  );

  if (dashboard.error) {
    return (
      <div
        className="rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-4 text-sm text-clinical-text"
        role="alert"
      >
        <p>Não foi possível carregar a agenda. Nenhum horário foi apresentado como vazio.</p>
        <Button className="mt-3" variant="secondary" onClick={() => void dashboard.refetch()}>
          Tentar novamente
        </Button>
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-2.5 md:gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Painel do dia
          </h1>
          <p className="hidden text-xs text-clinical-muted sm:block">
            Agenda, pacientes recentes e atalhos de atendimento.
          </p>
        </div>
        <Link
          to="/patients"
          className="btn-primary btn-tactile inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium md:min-h-8 md:text-[13px]"
        >
          <Search size={14} />
          Buscar paciente
        </Link>
      </div>

      {dashboard.isLoading ? (
        <output className="grid gap-2.5 md:gap-3">
          <span className="sr-only">Carregando painel...</span>
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-40 w-full" />
        </output>
      ) : (
        <>
          <DashboardStats stats={data?.stats} />
          <div
            className={
              canWrite
                ? "grid min-w-0 gap-2.5 md:gap-3 xl:grid-cols-[1.25fr_0.75fr]"
                : "grid min-w-0 gap-2.5 md:gap-3"
            }
          >
            <TodayQueue
              actions={actions}
              appointments={appointments}
              canWrite={canWrite}
              nextAppointmentId={nextAppointmentId}
              now={now}
              queueFilter={queueFilter}
              setQueueFilter={setQueueFilter}
            />
            {canWrite ? (
              <AppointmentForm canRegisterPatient={roleHasPermission(role, "patients:write")} />
            ) : null}
          </div>
          <div className="grid gap-2.5 md:gap-3 xl:grid-cols-[1fr_0.8fr]">
            <PatientSearch
              searchRef={searchRef}
              search={search}
              setSearch={setSearch}
              debouncedSearch={debouncedSearch}
              globalPatientsQuery={globalPatientsQuery}
              visiblePatients={visiblePatients}
            />
            <LocalStatus
              settings={settings.data}
              desktopShell={environment.data?.environment.capabilities.desktopShell}
              connection={ws.status}
            />
          </div>
        </>
      )}
    </div>
  );
}

function isEditableElement(element: Element | null): boolean {
  if (!element) {
    return false;
  }
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    element.getAttribute("contenteditable") === "true"
  );
}
