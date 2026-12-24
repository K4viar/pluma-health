import {
  calendarDayWindow,
  clinicLocalDateTime,
  clinicTimeZone,
  parseClinicDateTime,
} from "@pluma/shared/agenda-calendar";
import type { Appointment, UpdateAppointmentInput } from "@pluma/contracts/appointment";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { formatDate } from "@pluma/shared/patient-display";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import { Button, Field, Input, LoadingNotice, Textarea } from "../../components/ui/primitives";
import { listPatients, queryKeys, updateAppointment } from "../../lib/api";
import { ScheduleReviewField, useScheduleReview } from "./schedule-review";
import {
  type AppointmentUpdateCommand,
  executeAppointmentUpdate,
  isAppointmentUpdateCurrent,
  prepareAppointmentUpdate,
  retryUnconfirmedAppointmentUpdate,
  schedulingConflict,
} from "./appointment-update-intent";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";

export function AppointmentEditor({
  appointment,
  initialFocus = "datetime",
  reactivate = false,
  onCancel,
  onSaved,
}: {
  appointment: Appointment;
  initialFocus?: "patient" | "datetime";
  reactivate?: boolean;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const queryClient = useQueryClient();
  const access = useAccessScope();
  const patientInput = useRef<HTMLInputElement>(null);
  const dateInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (initialFocus === "patient") patientInput.current?.focus();
    else dateInput.current?.focus();
  }, [initialFocus]);
  const [selectedPatient, setSelectedPatient] = useState<{ id: string; fullName: string } | null>(
    appointment.patientId ? { id: appointment.patientId, fullName: appointment.patientName } : null,
  );
  const [patientSearch, setPatientSearch] = useState(appointment.patientName);
  const [startsAt, setStartsAt] = useState(() =>
    localDateTimeInput(new Date(appointment.startsAt)),
  );
  const [durationMinutes, setDurationMinutes] = useState(appointment.durationMinutes);
  const [reason, setReason] = useState(appointment.reason);
  const [notes, setNotes] = useState(appointment.notes);
  const debouncedSearch = useDebouncedValue(patientSearch, 220);
  const shouldSearchPatients =
    debouncedSearch.trim().length >= 2 &&
    (!selectedPatient || debouncedSearch.trim() !== selectedPatient.fullName);

  const patientsQuery = useQuery({
    queryKey: queryKeys.patients(debouncedSearch),
    queryFn: ({ signal }) => listPatients(debouncedSearch, {}, signal),
    enabled: shouldSearchPatients,
  });

  const parsedStart =
    startsAt === localDateTimeInput(new Date(appointment.startsAt))
      ? new Date(appointment.startsAt)
      : parseAppointmentStart(startsAt);
  const validDuration =
    Number.isInteger(durationMinutes) && durationMinutes >= 5 && durationMinutes <= 480;
  const canSubmit =
    parsedStart !== null &&
    validDuration &&
    (selectedPatient !== null ||
      (!appointment.patientId && patientSearch === appointment.patientName));
  const timeInput = {
    startsAt: parsedStart?.toISOString() ?? "",
    durationMinutes,
    ...(appointment.clinicianUserId ? { clinicianUserId: appointment.clinicianUserId } : {}),
    locationId: appointment.locationId ?? null,
    serviceId: appointment.serviceId ?? null,
    appointmentId: appointment.id,
    status:
      appointment.status === "in_progress" || appointment.status === "completed"
        ? appointment.status
        : ("scheduled" as const),
  };
  const rescheduling =
    canSubmit &&
    (reactivate ||
      (appointment.status !== "cancelled" &&
        appointment.status !== "no_show" &&
        (Date.parse(appointment.startsAt) !== parsedStart?.getTime() ||
          appointment.durationMinutes !== durationMinutes)));
  const review = useScheduleReview(timeInput, rescheduling);

  const lastCommand = useRef<AppointmentUpdateCommand | null>(null);
  const saveMutation = useMutation({
    mutationFn: (command: AppointmentUpdateCommand) =>
      executeAppointmentUpdate(command, getAccessEpoch, updateAppointment),
    retry: retryUnconfirmedAppointmentUpdate,
    onError: (error, submitted) => {
      if (!isAppointmentUpdateCurrent(submitted, getAccessEpoch())) return;
      if (rescheduling && schedulingConflict(error)) void review.refresh();
    },
    onSuccess: async (_, submitted) => {
      if (!isAppointmentUpdateCurrent(submitted, getAccessEpoch())) return;
      if (lastCommand.current === submitted) lastCommand.current = null;
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
      if (isAppointmentUpdateCurrent(submitted, getAccessEpoch())) onSaved();
    },
  });

  function submit() {
    if (!access.identity || access.blocked || access.epoch !== getAccessEpoch()) return;
    const patch: UpdateAppointmentInput = {
      ...(reactivate && { status: "scheduled", statusReason: "Status reaberto pelo usuário" }),
      ...(review.conflictReview && { conflictReview: review.conflictReview }),
      startsAt: timeInput.startsAt,
      durationMinutes,
      reason: reason.trim(),
      notes: notes.trim(),
    };
    if (selectedPatient && selectedPatient.id !== appointment.patientId) {
      patch.patientId = selectedPatient.id;
      patch.patientName = selectedPatient.fullName;
    }
    const command = prepareAppointmentUpdate(
      lastCommand.current,
      appointment.id,
      patch,
      access.epoch,
    );
    lastCommand.current = command;
    saveMutation.mutate(command);
  }

  return (
    <form
      className="mt-3 grid gap-3 rounded-lg border border-clinical-border bg-clinical-surface-subtle p-3 md:col-span-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit && review.ready && !saveMutation.isPending) {
          submit();
        }
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5 sm:col-span-2">
          <Field label="Paciente vinculado">
            <Input
              ref={patientInput}
              value={patientSearch}
              placeholder="Digite nome, CPF ou telefone para vincular"
              onChange={(event) => {
                setPatientSearch(event.target.value);
                if (selectedPatient && event.target.value !== selectedPatient.fullName) {
                  setSelectedPatient(null);
                }
              }}
            />
          </Field>
          {shouldSearchPatients &&
          patientSearch.trim() === debouncedSearch.trim() &&
          patientsQuery.data?.patients.length ? (
            <div className="soft-shadow grid gap-1 rounded-md border border-clinical-border bg-clinical-surface-elevated p-1">
              {patientsQuery.data.patients.slice(0, 6).map((patient) => (
                <button
                  key={patient.id}
                  type="button"
                  className="rounded-sm px-2 py-2 text-left text-sm text-clinical-text hover:bg-clinical-surface-subtle"
                  onClick={() => {
                    setSelectedPatient({ id: patient.id, fullName: patient.fullName });
                    setPatientSearch(patient.fullName);
                  }}
                >
                  <span className="font-medium text-clinical-text">{patient.fullName}</span>
                  <span className="block text-xs text-clinical-muted">
                    {formatDate(patient.dateOfBirth)} · {patient.documentId} ·{" "}
                    {patient.phone || "sem telefone"}
                  </span>
                </button>
              ))}
            </div>
          ) : null}
          {patientsQuery.isFetching && shouldSearchPatients ? (
            <LoadingNotice kind="search" size={16} className="text-xs text-clinical-muted">
              Buscando pacientes...
            </LoadingNotice>
          ) : null}
          {shouldSearchPatients &&
          !patientsQuery.isFetching &&
          patientsQuery.isSuccess &&
          !patientsQuery.data.patients.length ? (
            <output className="block text-xs text-clinical-muted">
              Nenhum paciente encontrado. Confira o termo da busca.
            </output>
          ) : null}
          {selectedPatient ? (
            <p className="text-xs font-medium text-clinical-success-ink">
              Paciente selecionado: {selectedPatient.fullName}
            </p>
          ) : (
            <p className="text-xs text-clinical-warning-ink">
              Selecione um paciente cadastrado na lista para vincular ao prontuário.
            </p>
          )}
        </div>
        <CalculatorDateTimeInput
          label="Data e hora"
          ref={dateInput}
          required
          value={startsAt}
          error={startsAt && !parsedStart ? "Informe uma data e hora válidas." : undefined}
          onChange={setStartsAt}
        />
        <Field label="Duração (min)">
          <Input
            type="number"
            min={5}
            max={480}
            step={5}
            required
            value={durationMinutes}
            onChange={(event) => setDurationMinutes(Number(event.target.value))}
          />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Motivo">
            <Input value={reason} onChange={(event) => setReason(event.target.value)} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Notas">
            <Textarea
              className="min-h-16"
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </Field>
        </div>
      </div>
      <ScheduleReviewField review={review} />
      {saveMutation.error ? (
        <p className="text-sm text-clinical-danger-ink" role="alert">
          {saveMutation.error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!canSubmit || !review.ready || saveMutation.isPending}>
          {saveMutation.isPending ? "Salvando..." : "Salvar alteração"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={saveMutation.isPending}
          onClick={onCancel}
        >
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function formatAppointmentDate(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: clinicTimeZone,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(new Date(value));
}

export function formatAppointmentTime(value: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: clinicTimeZone,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function localDateTimeInput(date: Date): string {
  return clinicLocalDateTime(date).slice(0, 16);
}

export function parseAppointmentStart(value: string): Date | null {
  return parseClinicDateTime(value);
}

export function todayLocalDate(): string {
  return localDateTimeInput(new Date()).slice(0, 10);
}

export const appointmentDayWindow = calendarDayWindow;
