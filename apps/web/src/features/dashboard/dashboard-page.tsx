import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DashboardSkeleton } from "../../components/page-skeleton";
import { Button } from "../../components/ui/primitives";
import { getDashboardQueue, getSession, queryKeys } from "../../lib/api";
import { useAppointmentActions } from "../agenda/appointment-actions";
import { appointmentDayWindow, localDateTimeInput } from "../agenda/appointment-editor";
import { AppointmentForm } from "./appointment-form";
import { LocalResourceOnboarding } from "./local-resource-onboarding";
import { TodayQueue } from "./today-queue";

export function DashboardPage() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  const [showForm, setShowForm] = useState(false);
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const user = session.data?.user;
  const role = user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const dayWindow = appointmentDayWindow(localDateTimeInput(new Date(now)).slice(0, 10));
  const dashboard = useQuery({
    queryKey: [...queryKeys.dashboard, dayWindow.startsFrom],
    queryFn: ({ signal }) => getDashboardQueue(dayWindow, signal),
  });
  const actions = useAppointmentActions();
  const data = dashboard.data;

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
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && !showForm ? (
            <Button type="button" onClick={() => setShowForm(true)}>
              Novo agendamento
            </Button>
          ) : null}
          <Link
            to="/patients"
            className="btn-tactile inline-flex min-h-8 border border-clinical-border-strong bg-clinical-surface text-clinical-text hover:bg-clinical-surface-subtle items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium md:min-h-8 md:text-[13px]"
          >
            <Search size={14} />
            Buscar paciente
          </Link>
        </div>
      </div>

      {dashboard.isLoading ? (
        <DashboardSkeleton withForm={canWrite} />
      ) : (
        <div
          className={
            canWrite && showForm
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
          />
          {canWrite && showForm ? (
            <AppointmentForm canRegisterPatient={roleHasPermission(role, "patients:write")} />
          ) : null}
        </div>
      )}
      {/* Below the queue: resolving late must not push today's list down. */}
      {user && roleHasPermission(role, "settings:manage") && (
        <LocalResourceOnboarding key={user.id} userId={user.id} />
      )}
    </div>
  );
}
