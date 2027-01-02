import { CalculatorDateInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateInput.tsx";
import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus } from "lucide-react";
import { useRef, useState } from "react";
import { Skeleton, useToast } from "@pluma/ui";
import { Button, Field, Input, Select, Textarea } from "../../components/ui/primitives";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { createAppointment, getSession, queryKeys } from "../../lib/api";
import { RegistrationForm } from "../patients/registration-drawer";
import * as schedule from "../../lib/api/schedule";
import { ScheduleReviewField, useScheduleReview } from "./schedule-review";
import {
  formatAppointmentDate,
  formatAppointmentTime,
  localDateTimeInput,
  parseAppointmentStart,
} from "./appointment-editor";
import {
  DurationStepper,
  PatientPicker,
  ScheduleDialog,
  type PatientChoice,
} from "./schedule-controls";
import { useScheduleCatalog } from "./schedule-queries";

export type AppointmentSeed = {
  startsAt: string;
  clinicianUserId?: string | undefined;
  serviceId?: string | undefined;
  patient?: PatientChoice;
  waitlistId?: string;
};

export function NewAppointment({
  seed,
  professionals,
  canRegisterPatient,
  onClose,
}: {
  seed: AppointmentSeed;
  professionals: readonly schedule.ScheduleProfessional[];
  canRegisterPatient: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const { toast } = useToast();
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWriteClinical = roleHasPermission(
    session.data?.user?.role ?? "viewer",
    "clinical:write",
  );
  const config = useScheduleCatalog();
  const initialService = config.services.data?.find(
    ({ id, active }) => id === seed.serviceId && active,
  );
  const [patient, setPatient] = useState(seed.patient ?? null);
  const [form, setForm] = useState(() => ({
    requestId: crypto.randomUUID(),
    startsAt: seed.startsAt,
    clinicianUserId: seed.clinicianUserId ?? "",
    serviceId: initialService?.id ?? "",
    locationId: "",
    durationMinutes: initialService?.durationMinutes ?? 30,
    modality:
      initialService?.modality === "telemedicine"
        ? ("telemedicine" as const)
        : ("in_person" as const),
    reason: "",
    teamContext: "",
    notes: "",
  }));
  const [time, setTime] = useState<
    { kind: "manual" } | { kind: "suggestions" } | { kind: "slot"; startsAt: string }
  >({ kind: "manual" });
  const [slotDate, setSlotDate] = useState(seed.startsAt.slice(0, 10));
  // Registration is a step of this same drawer, never a second drawer.
  const [registering, setRegistering] = useState<string | null>(null);
  const [patientFocusTrigger, setPatientFocusTrigger] = useState(0);
  const registrationClose = useRef<() => void>(() => undefined);
  const services = (config.services.data ?? []).filter(
    (item) =>
      item.active &&
      (!item.clinicianUserIds.length || item.clinicianUserIds.includes(form.clinicianUserId)),
  );
  const service = services.find(({ id }) => id === form.serviceId);
  const locations = (config.locations.data ?? []).filter(
    ({ active, modality }) => active && (modality === "both" || modality === form.modality),
  );
  const manualStart = parseAppointmentStart(form.startsAt);
  const startsAt =
    time.kind === "slot"
      ? time.startsAt
      : time.kind === "manual"
        ? manualStart?.toISOString()
        : null;
  const validSlotDate = /^\d{4}-\d{2}-\d{2}$/u.test(slotDate);
  const validDuration =
    Number.isInteger(form.durationMinutes) &&
    form.durationMinutes >= 5 &&
    form.durationMinutes <= 480;
  const selection = {
    clinicianUserId: form.clinicianUserId,
    ...(form.serviceId ? { serviceId: form.serviceId } : {}),
    ...(form.locationId ? { locationId: form.locationId } : {}),
    durationMinutes: form.durationMinutes,
  };
  const conflictInput = {
    ...selection,
    startsAt: startsAt ?? "",
  };
  const review = useScheduleReview(
    conflictInput,
    Boolean(patient && startsAt && validDuration && form.clinicianUserId),
  );
  const slotQuery = { ...selection, fromDate: slotDate, toDate: slotDate };
  const slots = useQuery({
    queryKey: [...queryKeys.appointmentsRoot, "schedule-slots", slotQuery, form.modality],
    queryFn: () => schedule.listAvailableSlots(slotQuery),
    enabled:
      time.kind !== "manual" && validSlotDate && validDuration && Boolean(form.clinicianUserId),
  });
  const visibleSlots = slots.data?.filter(
    ({ locationId }) => !locationId || locations.some(({ id }) => id === locationId),
  );
  const canBook = Boolean(
    patient && form.clinicianUserId && startsAt && validDuration && review.ready,
  );
  const markBooked = useMutation({
    mutationFn: (id: string) => schedule.updateWaitlistEntry(id, { status: "booked" }),
    onSettled: () =>
      client.invalidateQueries({ queryKey: schedule.scheduleKeys.resource("waitlist") }),
    onSuccess: onClose,
  });
  const create = useMutation({
    mutationFn: (chosen: PatientChoice) => {
      const { teamContext, ...restForm } = form;
      return createAppointment({
        ...restForm,
        ...(canWriteClinical ? { teamContext } : {}),
        ...(review.conflictReview && { conflictReview: review.conflictReview }),
        startsAt: conflictInput.startsAt,
        patientId: chosen.id,
        patientName: chosen.fullName,
        clinicianUserId: form.clinicianUserId,
        serviceId: form.serviceId || null,
        locationId: form.locationId || null,
      });
    },
    onError: () => {
      void review.refresh();
    },
    onSuccess: async ({ appointment }, chosen) => {
      toast({
        title: `Agendamento salvo para ${chosen.fullName}, ${formatAppointmentDate(appointment.startsAt)} ${formatAppointmentTime(appointment.startsAt)}`,
        tone: "success",
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.dashboard }),
        client.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
      if (seed.waitlistId) markBooked.mutate(seed.waitlistId);
      else onClose();
    },
  });
  function updateSchedule(patch: Partial<typeof form>) {
    setForm((previous) => ({ ...previous, ...patch }));
    if (time.kind === "slot") setTime({ kind: "suggestions" });
  }
  function updateService(id: string) {
    const next = services.find((item) => item.id === id);
    updateSchedule({
      serviceId: id,
      durationMinutes: next?.durationMinutes ?? form.durationMinutes,
      modality:
        next?.modality === "in_person" || next?.modality === "telemedicine"
          ? next.modality
          : form.modality,
      locationId: "",
    });
  }
  if (create.isSuccess && seed.waitlistId) {
    const id = seed.waitlistId;
    return (
      <ScheduleDialog title="Agendamento salvo" onClose={onClose} drawer>
        {markBooked.error ? (
          <>
            <p role="alert" className="text-sm text-clinical-danger">
              O agendamento foi salvo. A lista de espera ainda precisa ser atualizada.
            </p>
            <Button onClick={() => markBooked.mutate(id)}>Atualizar lista de espera</Button>
          </>
        ) : (
          <output className="block text-sm text-clinical-muted">
            Atualizando lista de espera...
          </output>
        )}
      </ScheduleDialog>
    );
  }
  const exitRegistration = () => {
    setRegistering(null);
    setPatientFocusTrigger((count) => count + 1);
  };
  return (
    <ScheduleDialog
      title={registering !== null ? "Novo paciente" : "Novo agendamento"}
      onClose={registering !== null ? () => registrationClose.current() : onClose}
      drawer
    >
      {registering !== null ? (
        <RegistrationForm
          embedded
          appointmentPatientName={registering}
          onRegistered={() => void client.invalidateQueries({ queryKey: queryKeys.patientsRoot })}
          onCreated={(created) => {
            setPatient(created);
            exitRegistration();
          }}
          onBack={exitRegistration}
          backLabel="Voltar ao agendamento"
          onCloseRequestReady={(request) => {
            registrationClose.current = request;
          }}
        />
      ) : null}
      <form
        className={registering !== null ? "hidden" : "grid gap-3"}
        onSubmit={(event) => {
          event.preventDefault();
          if (patient && canBook && !create.isPending) create.mutate(patient);
        }}
      >
        <PatientPicker
          selected={patient}
          onSelect={setPatient}
          canRegister={canRegisterPatient}
          onRegisterRequest={setRegistering}
          focusTrigger={patientFocusTrigger}
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Profissional">
            <Select
              required
              value={form.clinicianUserId}
              onChange={(event) =>
                updateSchedule({ clinicianUserId: event.target.value, serviceId: "" })
              }
            >
              <option value="">Selecione</option>
              {professionals.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <details className="grid gap-3">
          <summary className="cursor-pointer text-sm font-medium text-clinical-muted">
            Mais opções (serviço, modalidade e local)
          </summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Serviço">
              <Select
                value={form.serviceId}
                onChange={(event) => updateService(event.target.value)}
              >
                <option value="">Sem serviço definido</option>
                {services.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Modalidade">
              <Select
                disabled={service?.modality === "in_person" || service?.modality === "telemedicine"}
                value={form.modality}
                onChange={(event) =>
                  updateSchedule({
                    modality: event.target.value === "telemedicine" ? "telemedicine" : "in_person",
                    locationId: "",
                  })
                }
              >
                <option value="in_person">Presencial</option>
                <option value="telemedicine">Telemedicina</option>
              </Select>
            </Field>
            <Field label="Local">
              <Select
                value={form.locationId}
                onChange={(event) => updateSchedule({ locationId: event.target.value })}
              >
                <option value="">Sem local definido</option>
                {locations.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {config.locations.isError || config.services.isError ? (
            <p role="alert" className="text-sm text-clinical-danger">
              Não foi possível carregar serviços ou locais.
            </p>
          ) : null}
        </details>
        <DurationStepper
          value={form.durationMinutes}
          onChange={(durationMinutes) => updateSchedule({ durationMinutes })}
        />

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            aria-pressed={time.kind !== "manual"}
            disabled={!form.clinicianUserId || !validDuration}
            onClick={() => {
              if (time.kind !== "manual") return;
              if (manualStart) setSlotDate(form.startsAt.slice(0, 10));
              setTime({ kind: "suggestions" });
            }}
          >
            Ver horários sugeridos
          </Button>
          <Button
            type="button"
            variant="ghost"
            aria-pressed={time.kind === "manual"}
            onClick={() => {
              if (time.kind === "manual") return;
              const date = validSlotDate ? slotDate : seed.startsAt.slice(0, 10);
              setForm({
                ...form,
                startsAt:
                  time.kind === "slot"
                    ? localDateTimeInput(new Date(time.startsAt))
                    : date + (manualStart ? form.startsAt.slice(10) : seed.startsAt.slice(10)),
              });
              setTime({ kind: "manual" });
            }}
          >
            Escolher outro horário
          </Button>
        </div>
        {time.kind === "manual" ? (
          <CalculatorDateTimeInput
            label="Data e hora"
            required
            value={form.startsAt}
            error={form.startsAt && !manualStart ? "Informe uma data e hora válidas." : undefined}
            onChange={(value) => setForm({ ...form, startsAt: value })}
          />
        ) : (
          <CalculatorDateInput
            label="Data"
            required
            value={slotDate}
            error={slotDate && !validSlotDate ? "Informe uma data válida." : undefined}
            onChange={(date) => {
              setSlotDate(date);
              setTime({ kind: "suggestions" });
            }}
          />
        )}
        {time.kind !== "manual" && slots.isFetching && !visibleSlots ? (
          <output aria-label="Buscando horários" className="flex flex-wrap gap-2">
            <span className="sr-only">Buscando horários...</span>
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} className="h-9 w-20" />
            ))}
          </output>
        ) : null}
        {time.kind !== "manual" && slots.isError ? (
          <p role="alert" className="text-sm text-clinical-danger">
            Não foi possível buscar horários.
          </p>
        ) : null}
        {time.kind !== "manual" && visibleSlots ? (
          visibleSlots.length ? (
            <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto p-1">
              {visibleSlots.map((slot) => (
                <Button
                  type="button"
                  variant="secondary"
                  key={slot.startsAt + slot.locationId}
                  aria-pressed={
                    time.kind === "slot" &&
                    slot.startsAt === time.startsAt &&
                    (slot.locationId ?? "") === form.locationId
                  }
                  onClick={() => {
                    setForm({
                      ...form,
                      locationId: slot.locationId ?? "",
                    });
                    setTime({ kind: "slot", startsAt: slot.startsAt });
                  }}
                >
                  {formatAppointmentTime(slot.startsAt)}{" "}
                  {locations.find(({ id }) => id === slot.locationId)?.name}
                </Button>
              ))}
            </div>
          ) : (
            <p className="text-sm text-clinical-muted">
              Nenhum horário disponível nesta data. Escolha outra data ou informe o horário
              manualmente.
            </p>
          )
        ) : null}
        {time.kind === "slot" ? (
          <output className="block text-sm text-clinical-muted">
            Horário selecionado: {formatAppointmentTime(time.startsAt)}
          </output>
        ) : null}
        <ScheduleReviewField review={review} />
        <Field label="Motivo">
          <Input
            maxLength={300}
            value={form.reason}
            onChange={(event) => setForm({ ...form, reason: event.target.value })}
          />
        </Field>
        <details className="grid gap-3">
          <summary className="cursor-pointer text-sm font-medium text-clinical-muted">
            {canWriteClinical ? "Contexto para a equipe e notas (opcional)" : "Notas (opcional)"}
          </summary>
          <div className="mt-3 grid gap-3">
            {canWriteClinical ? (
              <Field label="Contexto do agendamento para a equipe (opcional)">
                <Textarea
                  maxLength={2000}
                  value={form.teamContext}
                  onChange={(event) => setForm({ ...form, teamContext: event.target.value })}
                />
              </Field>
            ) : null}
            <Field label="Notas (opcional)">
              <Textarea
                maxLength={2000}
                value={form.notes}
                onChange={(event) => setForm({ ...form, notes: event.target.value })}
              />
            </Field>
          </div>
        </details>
        <div className="sticky bottom-0 z-10 grid gap-2 border-t border-clinical-border bg-clinical-surface py-3">
          {create.error ? (
            <p role="alert" className="text-sm text-clinical-danger">
              {create.error.message}
            </p>
          ) : null}
          <Button type="submit" disabled={!canBook || create.isPending}>
            <CalendarPlus size={16} aria-hidden="true" /> Agendar
          </Button>
        </div>
      </form>
    </ScheduleDialog>
  );
}
