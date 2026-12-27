import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { useToast } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import { createAppointment, queryKeys } from "../../lib/api";
import * as schedule from "../../lib/api/schedule";
import {
  formatAppointmentDate,
  formatAppointmentTime,
  localDateTimeInput,
  parseAppointmentStart,
} from "../agenda/appointment-editor";
import { ScheduleReviewField, useScheduleReview } from "../agenda/schedule-review";
import { PatientPicker, type PatientChoice } from "../agenda/schedule-controls";

function newAppointmentForm() {
  return {
    requestId: crypto.randomUUID(),
    startsAt: localDateTimeInput(new Date()),
    durationMinutes: 30,
    clinicianUserId: "",
    reason: "",
    notes: "",
  };
}

export function AppointmentForm({
  canRegisterPatient,
  canWrite = true,
}: {
  canRegisterPatient: boolean;
  canWrite?: boolean;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [patient, setPatient] = useState<PatientChoice | null>(null);
  const [form, setForm] = useState(newAppointmentForm);
  const professionals = useQuery({
    queryKey: schedule.scheduleKeys.resource("professionals"),
    queryFn: schedule.listScheduleProfessionals,
    enabled: !canWrite,
  });
  const clinicianUserId = !canWrite
    ? form.clinicianUserId || professionals.data?.[0]?.id || ""
    : "";
  const startsAt = parseAppointmentStart(form.startsAt);
  const hasProfessional = canWrite || Boolean(clinicianUserId);
  const review = useScheduleReview(
    {
      startsAt: startsAt?.toISOString() ?? "",
      durationMinutes: form.durationMinutes,
      ...(clinicianUserId ? { clinicianUserId } : {}),
    },
    startsAt !== null && patient !== null && hasProfessional,
  );
  const save = useMutation({
    mutationFn: createAppointment,
    onError: () => {
      void review.refresh();
    },
    onSuccess: async (_data, variables) => {
      toast({
        title: `Agendamento salvo para ${variables.patientName}, ${formatAppointmentDate(variables.startsAt)} ${formatAppointmentTime(variables.startsAt)}`,
        tone: "success",
      });
      setPatient(null);
      setForm(newAppointmentForm());
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.dashboard }),
        queryClient.invalidateQueries({ queryKey: queryKeys.appointmentsRoot }),
      ]);
    },
  });

  return (
    <Panel>
      <SectionHeader title="Novo agendamento" />
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!patient || !startsAt || !hasProfessional || !review.ready || save.isPending) return;
          save.mutate({
            requestId: form.requestId,
            durationMinutes: form.durationMinutes,
            reason: form.reason,
            notes: form.notes,
            ...(clinicianUserId ? { clinicianUserId } : {}),
            ...(review.conflictReview && { conflictReview: review.conflictReview }),
            patientId: patient.id,
            patientName: patient.fullName,
            startsAt: startsAt.toISOString(),
          });
        }}
      >
        <PatientPicker
          key={form.requestId}
          selected={patient}
          onSelect={setPatient}
          canRegister={canRegisterPatient}
        />
        {patient ? (
          <p className="text-xs font-medium text-clinical-success-ink">
            Paciente vinculado ao prontuário.
          </p>
        ) : null}
        {!canWrite ? (
          <Field label="Profissional">
            <Select
              value={clinicianUserId}
              disabled={!professionals.data?.length}
              onChange={(event) => setForm({ ...form, clinicianUserId: event.target.value })}
            >
              {(professionals.data ?? []).map((professional) => (
                <option key={professional.id} value={professional.id}>
                  {professional.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <CalculatorDateTimeInput
          label="Data e hora"
          value={form.startsAt}
          required
          error={form.startsAt && !startsAt ? "Informe uma data e hora válidas." : undefined}
          onChange={(value) => setForm({ ...form, startsAt: value })}
        />
        <Field label="Motivo">
          <Input
            value={form.reason}
            onChange={(event) => setForm({ ...form, reason: event.target.value })}
          />
        </Field>
        <Field label="Notas">
          <Textarea
            className="min-h-16"
            value={form.notes}
            onChange={(event) => setForm({ ...form, notes: event.target.value })}
          />
        </Field>
        <ScheduleReviewField review={review} />
        <Button
          type="submit"
          disabled={!patient || !startsAt || !hasProfessional || !review.ready || save.isPending}
        >
          <CalendarPlus size={16} />
          Agendar
        </Button>
        {save.error ? (
          <p className="text-sm text-clinical-danger-ink" role="alert">
            {save.error.message}
          </p>
        ) : null}
      </form>
    </Panel>
  );
}
