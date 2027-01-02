import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Search, WifiOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { DashboardSkeleton } from "../../components/page-skeleton";
import { Button } from "../../components/ui/primitives";
import { getDashboardQueue, getSession, queryKeys } from "../../lib/api";
import { useAppointmentActions } from "../agenda/appointment-actions";
import { appointmentDayWindow, localDateTimeInput } from "../agenda/appointment-editor";
import { useWebSocketStatus } from "../websocket";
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
  const ws = useWebSocketStatus();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const user = session.data?.user;
  const role = user?.role ?? "viewer";
  const canWrite = roleHasPermission(role, "clinical:write");
  const canSchedule = roleHasPermission(role, "schedule:write");
  const dayWindow = appointmentDayWindow(localDateTimeInput(new Date(now)).slice(0, 10));
  const dashboard = useQuery({
    queryKey: [...queryKeys.dashboard, dayWindow.startsFrom],
    queryFn: ({ signal }) => getDashboardQueue(dayWindow, signal),
  });
  const actions = useAppointmentActions();
  const data = dashboard.data;
  const worklist = data?.worklist;
  const hasWorklistItems =
    Boolean(worklist) &&
    (worklist!.openEncounters > 0 ||
      worklist!.undeliveredDocuments > 0 ||
      worklist!.pendingExams > 0 ||
      worklist!.pendingReturns > 0);
  const wsDisconnected =
    ws.status === "reconnecting" ||
    ws.status === "offline" ||
    ws.status === "auth-error" ||
    ws.status === "server-error";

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
      {wsDisconnected ? (
        <output
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-clinical-warning/40 bg-clinical-warning-surface px-3 py-2 text-xs text-clinical-warning-ink sm:text-sm"
        >
          <span className="inline-flex items-center gap-2 font-medium">
            <WifiOff size={15} aria-hidden="true" className="shrink-0" />
            {ws.status === "reconnecting"
              ? "Reconectando ao servidor — a fila pode estar desatualizada."
              : "Sem conexão em tempo real — a fila pode estar desatualizada."}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void dashboard.refetch()}
          >
            Atualizar
          </Button>
        </output>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Painel do dia
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSchedule && !showForm ? (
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

      {hasWorklistItems && worklist ? (
        <nav
          aria-label="Resumo do dia"
          className="flex flex-wrap items-center gap-2 rounded-md border border-clinical-border bg-clinical-surface px-3 py-2 text-xs sm:text-sm"
        >
          <Link
            to="/encounters"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <span className="font-semibold tabular-nums text-clinical-primary">
              {worklist.openEncounters}
            </span>
            <span className="text-clinical-muted">
              {worklist.openEncounters === 1 ? "atendimento aberto" : "atendimentos abertos"}
            </span>
          </Link>
          <Link
            to="/encounters"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <span className="font-semibold tabular-nums text-clinical-primary">
              {worklist.undeliveredDocuments}
            </span>
            <span className="text-clinical-muted">
              {worklist.undeliveredDocuments === 1
                ? "documento não entregue"
                : "documentos não entregues"}
            </span>
          </Link>
          <Link
            to="/pending"
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <span className="font-semibold tabular-nums text-clinical-primary">
              {worklist.pendingExams}
            </span>
            <span className="text-clinical-muted">
              {worklist.pendingExams === 1 ? "exame pendente" : "exames pendentes"}
            </span>
          </Link>
          <Link
            to="/pending"
            search={{ tab: "returns" }}
            className="inline-flex min-h-8 items-center gap-1.5 rounded-md px-2 py-1 font-medium text-clinical-text hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-primary"
          >
            <span className="font-semibold tabular-nums text-clinical-primary">
              {worklist.pendingReturns}
            </span>
            <span className="text-clinical-muted">
              {worklist.pendingReturns === 1 ? "retorno pendente" : "retornos pendentes"}
            </span>
          </Link>
        </nav>
      ) : null}

      {dashboard.isLoading ? (
        <DashboardSkeleton />
      ) : (
        <div
          className={
            canSchedule && showForm
              ? "grid min-w-0 gap-2.5 md:gap-3 xl:grid-cols-[1.25fr_0.75fr]"
              : "grid min-w-0 gap-2.5 md:gap-3"
          }
        >
          <TodayQueue
            actions={actions}
            appointments={appointments}
            canWrite={canWrite}
            canSchedule={canSchedule}
            nextAppointmentId={nextAppointmentId}
            now={now}
          />
          {canSchedule && showForm ? (
            <AppointmentForm
              canRegisterPatient={roleHasPermission(role, "patients:write")}
              canWrite={canWrite}
            />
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
