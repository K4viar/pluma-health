import { CalculatorDateTimeInput } from "@pluma/medcalc-ui/shared/components/calculator/CalculatorDateTimeInput.tsx";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus } from "lucide-react";
import { useState } from "react";
import {
  Button,
  Field,
  Input,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { createAppointment, queryKeys } from "../../lib/api";
import { localDateTimeInput, parseAppointmentStart } from "../agenda/appointment-editor";
import { PatientPicker, type PatientChoice } from "../agenda/schedule-controls";

function newAppointmentForm() {
  return {
    requestId: crypto.randomUUID(),
    startsAt: localDateTimeInput(new Date()),
    durationMinutes: 30,
    reason: "",
    notes: "",
  };
}

export function AppointmentForm({ canRegisterPatient }: { canRegisterPatient: boolean }) {
  const queryClient = useQueryClient();
  const [patient, setPatient] = useState<PatientChoice | null>(null);
  const [form, setForm] = useState(newAppointmentForm);
  const startsAt = parseAppointmentStart(form.startsAt);
  const save = useMutation({
    mutationFn: createAppointment,
    onSuccess: async () => {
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
      <SectionHeader title="Novo horário" />
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!patient || !startsAt || save.isPending) return;
          save.mutate({
            ...form,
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
        <Button type="submit" disabled={!patient || !startsAt || save.isPending}>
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
