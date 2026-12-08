import type { WaitlistEntry } from "@medsuite/contracts/clinical/schedule";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import * as schedule from "../../lib/api/schedule";
import { PatientPicker, ScheduleDialog, type PatientChoice } from "./schedule-controls";
import { useScheduleCatalog } from "./schedule-queries";

const waitlistLabels: Record<WaitlistEntry["status"], string> = {
  waiting: "Aguardando",
  offered: "Horário oferecido",
  booked: "Agendado",
  cancelled: "Cancelado",
};

export function WaitlistDrawer({
  canWrite,
  professionals,
  onClose,
  onBook,
}: {
  canWrite: boolean;
  professionals: readonly schedule.ScheduleProfessional[];
  onClose: () => void;
  onBook: (entry: WaitlistEntry) => void;
}) {
  const client = useQueryClient();
  const { services } = useScheduleCatalog();
  const queryKey = schedule.scheduleKeys.resource("waitlist");
  const entries = useQuery({ queryKey, queryFn: schedule.listWaitlist });
  const [patient, setPatient] = useState<PatientChoice | null>(null);
  const [adding, setAdding] = useState(false);
  const [entry, setEntry] = useState({
    preferredPeriod: "",
    notes: "",
    clinicianUserId: "",
    serviceId: "",
  });
  const save = useMutation({
    mutationFn: (chosen: PatientChoice) =>
      schedule.createWaitlistEntry({
        ...entry,
        patientId: chosen.id,
        patientName: chosen.fullName,
        preferredPeriod: entry.preferredPeriod || "Qualquer horário",
        clinicianUserId: entry.clinicianUserId || null,
        serviceId: entry.serviceId || null,
      }),
    onSuccess: async () => {
      setAdding(false);
      setPatient(null);
      setEntry({ preferredPeriod: "", notes: "", clinicianUserId: "", serviceId: "" });
      await client.invalidateQueries({ queryKey });
    },
  });
  const change = useMutation({
    mutationFn: async ({
      id,
      status,
    }: {
      id: string;
      status: WaitlistEntry["status"] | "remove";
    }) => {
      if (status === "remove") await schedule.removeWaitlistEntry(id);
      else await schedule.updateWaitlistEntry(id, { status });
    },
    onSuccess: () => client.invalidateQueries({ queryKey }),
  });
  return (
    <ScheduleDialog title="Lista de espera" onClose={onClose} drawer>
      {canWrite ? (
        <Button type="button" variant="secondary" onClick={() => setAdding(!adding)}>
          {adding ? "Fechar formulário" : "Adicionar à lista"}
        </Button>
      ) : null}
      {adding ? (
        <form
          className="grid gap-3 rounded-lg border border-clinical-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (patient) save.mutate(patient);
          }}
        >
          <PatientPicker selected={patient} onSelect={setPatient} />
          <Field label="Profissional">
            <Select
              value={entry.clinicianUserId}
              onChange={(event) => setEntry({ ...entry, clinicianUserId: event.target.value })}
            >
              <option value="">Qualquer profissional</option>
              {professionals.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Serviço">
            <Select
              value={entry.serviceId}
              onChange={(event) => setEntry({ ...entry, serviceId: event.target.value })}
            >
              <option value="">Sem preferência</option>
              {services.data
                ?.filter(({ active }) => active)
                .map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
            </Select>
          </Field>
          <Field label="Período de preferência">
            <Input
              maxLength={160}
              value={entry.preferredPeriod}
              onChange={(event) => setEntry({ ...entry, preferredPeriod: event.target.value })}
            />
          </Field>
          <Field label="Observações">
            <Textarea
              maxLength={1000}
              value={entry.notes}
              onChange={(event) => setEntry({ ...entry, notes: event.target.value })}
            />
          </Field>
          <Button type="submit" disabled={!patient || save.isPending}>
            Salvar na lista de espera
          </Button>
        </form>
      ) : null}
      {entries.isError || save.error || change.error ? (
        <p role="alert" className="text-sm text-clinical-danger">
          {(entries.error ?? save.error ?? change.error)?.message}
        </p>
      ) : null}
      {entries.isPending ? (
        <LoadingNotice kind="load">Carregando lista de espera...</LoadingNotice>
      ) : null}
      {entries.data?.length === 0 ? (
        <EmptyState>Nenhum paciente na lista de espera.</EmptyState>
      ) : null}
      {entries.data?.map((item) => (
        <article key={item.id} className="grid gap-2 rounded-lg border border-clinical-border p-3">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <h3 className="font-semibold">{item.patientName}</h3>
            <span className="rounded bg-clinical-accent-surface px-2 py-1 text-xs text-clinical-text">
              {waitlistLabels[item.status]}
            </span>
          </div>
          <p className="text-sm text-clinical-muted">{item.preferredPeriod}</p>
          {item.notes ? <p className="text-sm text-clinical-muted">{item.notes}</p> : null}
          {canWrite ? (
            <div className="flex flex-wrap gap-1">
              {item.status === "waiting" ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ id: item.id, status: "offered" })}
                >
                  Marcar oferta
                </Button>
              ) : null}
              {item.status === "waiting" || item.status === "offered" ? (
                <>
                  <Button type="button" onClick={() => onBook(item)}>
                    Agendar
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={change.isPending}
                    onClick={() => change.mutate({ id: item.id, status: "cancelled" })}
                  >
                    Cancelar espera
                  </Button>
                </>
              ) : null}
              {item.status !== "waiting" ? (
                <Button
                  type="button"
                  variant="ghost"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ id: item.id, status: "waiting" })}
                >
                  Voltar à espera
                </Button>
              ) : null}
              {item.status === "cancelled" ? (
                <Button
                  type="button"
                  variant="danger"
                  disabled={change.isPending}
                  onClick={() => change.mutate({ id: item.id, status: "remove" })}
                >
                  Remover
                </Button>
              ) : null}
            </div>
          ) : null}
        </article>
      ))}
    </ScheduleDialog>
  );
}
