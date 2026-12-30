import type { Appointment, AppointmentStatus } from "@pluma/contracts/appointment";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { Ellipsis, Link2, Play, RotateCcw } from "lucide-react";
import { useRef, useState, type ComponentProps } from "react";
import { Badge, Button, Field, Input } from "../../components/ui/primitives";
import {
  getPatient,
  listPatientSafetyEntries,
  queryKeys,
  startConsultation,
  updateAppointment,
} from "../../lib/api";
import { AppointmentEditor } from "./appointment-editor";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";
import {
  type AppointmentUpdateCommand,
  executeAppointmentUpdate,
  isAppointmentUpdateCurrent,
  prepareAppointmentUpdate,
  retryUnconfirmedAppointmentUpdate,
  schedulingConflict,
} from "./appointment-update-intent";

export const appointmentStatuses = {
  scheduled: { label: "Agendado", tone: "slate" },
  in_progress: { label: "Em atendimento", tone: "blue" },
  completed: { label: "Concluído", tone: "green" },
  cancelled: { label: "Cancelado", tone: "red" },
  no_show: { label: "Faltou", tone: "red" },
} satisfies Record<
  AppointmentStatus,
  { label: string; tone: ComponentProps<typeof Badge>["tone"] }
>;

export function isAppointmentStatus(value: string): value is AppointmentStatus {
  return Object.hasOwn(appointmentStatuses, value);
}

const statusActions = {
  no_show: { label: "Faltou", reasonLabel: "Motivo da falta", confirmLabel: "Confirmar falta" },
  cancelled: {
    label: "Cancelar",
    reasonLabel: "Motivo do cancelamento",
    confirmLabel: "Confirmar cancelamento",
  },
} satisfies Record<
  "no_show" | "cancelled",
  { label: string; reasonLabel: string; confirmLabel: string }
>;

type StatusAction = keyof typeof statusActions;
type AppointmentInteraction =
  | { kind: "edit"; appointmentId: string; focus: "patient" | "datetime"; reactivate?: boolean }
  | { kind: "status"; appointmentId: string; status: StatusAction; reason: string };

export function useAppointmentActions() {
  const queryClient = useQueryClient();
  const access = useAccessScope();
  const navigate = useNavigate();
  const [interaction, setInteraction] = useState<AppointmentInteraction | null>(null);
  const close = (appointmentId: string) => {
    setInteraction((current) => (current?.appointmentId === appointmentId ? null : current));
  };

  const start = useMutation({
    mutationFn: ({ appointmentId, patientId }: { appointmentId: string; patientId: string }) =>
      startConsultation({ appointmentId, patientId }),
    onSuccess: async (result, { patientId }) => {
      queryClient.setQueryData<{ consultations: Array<typeof result.consultation> }>(
        queryKeys.consultations(patientId),
        (previous) => ({
          consultations: [
            result.consultation,
            ...(previous?.consultations.filter((item) => item.id !== result.consultation.id) ?? []),
          ],
        }),
      );
      await Promise.all([
        queryClient.prefetchQuery({
          queryKey: queryKeys.patient(patientId),
          queryFn: () => getPatient(patientId),
        }),
        queryClient.prefetchQuery({
          queryKey: queryKeys.patientSafety(patientId),
          queryFn: () => listPatientSafetyEntries(patientId),
        }),
      ]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.dashboard });
      void queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot });
      await navigate({
        to: "/patients/$patientId",
        params: { patientId },
        search: { tab: "consulta" },
      });
    },
  });

  const lastStatusCommand = useRef<AppointmentUpdateCommand | null>(null);
  const updateStatus = useMutation({
    mutationFn: (command: AppointmentUpdateCommand) =>
      executeAppointmentUpdate(command, getAccessEpoch, updateAppointment),
    retry: retryUnconfirmedAppointmentUpdate,
    onError: (error, submitted) => {
      if (!isAppointmentUpdateCurrent(submitted, getAccessEpoch())) return;
      if (submitted.patch.status === "scheduled" && schedulingConflict(error))
        setInteraction({
          kind: "edit",
          appointmentId: submitted.appointmentId,
          focus: "datetime",
          reactivate: true,
        });
    },
    onSuccess: async (_, submitted) => {
      if (!isAppointmentUpdateCurrent(submitted, getAccessEpoch())) return;
      if (lastStatusCommand.current === submitted) lastStatusCommand.current = null;
      setInteraction((current) =>
        current?.kind === "status" &&
        current.appointmentId === submitted.appointmentId &&
        current.status === submitted.patch.status &&
        current.reason === submitted.patch.statusReason
          ? null
          : current,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });
  const submitStatus = (input: {
    appointmentId: string;
    status: StatusAction | "scheduled";
    reason: string;
  }) => {
    if (!access.identity || access.blocked || access.epoch !== getAccessEpoch()) return;
    const command = prepareAppointmentUpdate(
      lastStatusCommand.current,
      input.appointmentId,
      {
        status: input.status,
        statusReason: input.reason,
      },
      access.epoch,
    );
    lastStatusCommand.current = command;
    updateStatus.mutate(command);
  };

  return { interaction, setInteraction, close, start, updateStatus, submitStatus };
}

export function AppointmentActions({
  appointment,
  canWrite,
  canSchedule = canWrite,
  actions,
  align = "end",
  primaryStart = true,
}: {
  appointment: Appointment;
  canWrite: boolean;
  canSchedule?: boolean;
  actions: ReturnType<typeof useAppointmentActions>;
  align?: "start" | "end";
  /** Only the next/late appointment of the day gets the primary button. */
  primaryStart?: boolean;
}) {
  const { id: appointmentId, patientId, status } = appointment;
  const info = appointmentStatuses[status];
  const interaction =
    actions.interaction?.appointmentId === appointmentId ? actions.interaction : null;
  const close = () => actions.close(appointmentId);

  return (
    <>
      <div
        data-row-action
        className={`grid justify-items-start gap-2 ${align === "end" ? "md:justify-items-end" : ""}`}
      >
        <div className="flex flex-wrap items-center gap-2">
          {status === "scheduled" || status === "completed" ? (
            <span className="text-xs text-clinical-muted">{info.label}</span>
          ) : (
            <Badge tone={info.tone}>{info.label}</Badge>
          )}
          {canWrite && patientId && (status === "scheduled" || status === "in_progress") ? (
            <Button
              variant={primaryStart || status === "in_progress" ? "primary" : "secondary"}
              disabled={
                actions.start.isPending && actions.start.variables?.appointmentId === appointmentId
              }
              onClick={() => actions.start.mutate({ appointmentId, patientId })}
            >
              <Play size={14} />
              {status === "in_progress" ? "Retomar consulta" : "Iniciar consulta"}
            </Button>
          ) : null}
          {canSchedule && !patientId ? (
            <Button
              variant="secondary"
              onClick={() =>
                actions.setInteraction({ kind: "edit", appointmentId, focus: "patient" })
              }
            >
              <Link2 size={14} />
              Vincular paciente
            </Button>
          ) : null}
          {canSchedule && status === "scheduled" ? (
            <DropdownMenu
              label={`Mais ações do agendamento de ${appointment.patientName}`}
              align="end"
              trigger={<Ellipsis size={19} aria-hidden="true" />}
              triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
            >
              <DropdownMenuItem
                onClick={() =>
                  actions.setInteraction({ kind: "edit", appointmentId, focus: "datetime" })
                }
              >
                Remarcar
              </DropdownMenuItem>
              {(["no_show", "cancelled"] as const).map((statusLocal) => (
                <DropdownMenuItem
                  key={statusLocal}
                  onClick={() =>
                    actions.setInteraction({
                      kind: "status",
                      appointmentId,
                      status: statusLocal,
                      reason: "",
                    })
                  }
                >
                  {statusActions[statusLocal].label}
                </DropdownMenuItem>
              ))}
            </DropdownMenu>
          ) : null}
          {canSchedule && (status === "cancelled" || status === "no_show") ? (
            <Button
              variant="secondary"
              disabled={actions.updateStatus.isPending}
              onClick={() =>
                actions.submitStatus({
                  appointmentId,
                  status: "scheduled",
                  reason: "Status reaberto pelo usuário",
                })
              }
            >
              <RotateCcw size={14} />
              Voltar para agendado
            </Button>
          ) : null}
        </div>
        {canSchedule && interaction?.kind === "status" ? (
          <form
            className="grid w-full gap-2 rounded-md border border-clinical-warning/35 bg-clinical-warning-surface text-clinical-warning-ink p-2 md:w-80"
            onSubmit={(event) => {
              event.preventDefault();
              actions.submitStatus(interaction);
            }}
          >
            <Field label={statusActions[interaction.status].reasonLabel}>
              <Input
                disabled={actions.updateStatus.isPending}
                value={interaction.reason}
                onChange={(event) =>
                  actions.setInteraction({ ...interaction, reason: event.target.value })
                }
              />
            </Field>
            <div className="flex gap-2">
              <Button
                type="submit"
                disabled={interaction.reason.trim().length < 3 || actions.updateStatus.isPending}
              >
                {statusActions[interaction.status].confirmLabel}
              </Button>
              <Button type="button" variant="secondary" onClick={close}>
                Voltar
              </Button>
            </div>
          </form>
        ) : null}
      </div>
      {canSchedule && interaction?.kind === "edit" ? (
        <AppointmentEditor
          appointment={appointment}
          initialFocus={interaction.focus}
          reactivate={interaction.reactivate === true}
          onCancel={close}
          onSaved={close}
        />
      ) : null}
    </>
  );
}
