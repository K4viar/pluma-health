import type { Weekday } from "@pluma/contracts/clinical/schedule";
import { formatCpf, formatDate } from "@pluma/shared/patient-display";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ListSkeleton } from "../../components/page-skeleton";
import { Button, Field, Input } from "../../components/ui/primitives";
import { listPatients, queryKeys } from "../../lib/api";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { RegistrationDrawer } from "../patients/registration-drawer";

export type PatientChoice = { id: string; fullName: string };

export function ScheduleDialog({
  title,
  onClose,
  children,
  drawer = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  drawer?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      className={`max-h-[calc(100dvh-1.5rem)] w-[min(36rem,calc(100vw-1.5rem))] overflow-auto border border-clinical-border bg-clinical-surface p-4 text-clinical-text shadow-2xl backdrop:bg-black/45 sm:p-6 ${drawer ? "my-auto mr-0 ml-auto rounded-l-xl" : "m-auto rounded-xl"}`}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{title}</h2>
        <Button type="button" variant="ghost" aria-label="Fechar" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </Button>
      </div>
      <div className="grid gap-3">{children}</div>
    </dialog>
  );
}

export function DurationStepper({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="grid gap-1">
      <span className="text-xs font-medium text-clinical-text">Duração (min)</span>
      <div className="grid grid-cols-[auto_minmax(4rem,1fr)_auto] items-center gap-1.5">
        <Button
          type="button"
          variant="secondary"
          aria-label="Diminuir duração"
          disabled={value <= 5}
          onClick={() => onChange(Math.max(5, value - 5))}
        >
          −
        </Button>
        <Input
          aria-label="Duração (min)"
          type="number"
          required
          min={5}
          max={480}
          step={1}
          value={value || ""}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <Button
          type="button"
          variant="secondary"
          aria-label="Aumentar duração"
          disabled={value >= 480}
          onClick={() => onChange(Math.min(480, value + 5))}
        >
          +
        </Button>
      </div>
    </div>
  );
}

export function PatientPicker({
  selected,
  onSelect,
  canRegister = false,
  onRegisterRequest,
  focusTrigger = 0,
}: {
  selected: PatientChoice | null;
  onSelect: (patient: PatientChoice | null) => void;
  canRegister?: boolean | undefined;
  /**
   * When the picker already lives inside a modal, the host shows registration
   * as a step of that same modal instead of a second drawer on top of it.
   */
  onRegisterRequest?: ((name: string) => void) | undefined;
  focusTrigger?: number | undefined;
}) {
  const client = useQueryClient();
  const [term, setTerm] = useState("");
  const [registration, setRegistration] = useState<string | null>(null);
  const patientInput = useRef<HTMLInputElement>(null);
  const restorePatientFocus = useRef(false);
  useLayoutEffect(() => {
    if (registration !== null || !restorePatientFocus.current) return;
    restorePatientFocus.current = false;
    patientInput.current?.focus();
  }, [registration]);
  useLayoutEffect(() => {
    if (focusTrigger > 0) patientInput.current?.focus();
  }, [focusTrigger]);
  const debounced = useDebouncedValue(term, 220);
  const searching = !selected && debounced.trim().length >= 2 && debounced === term;
  const search = useQuery({
    queryKey: queryKeys.patients(debounced),
    queryFn: ({ signal }) => listPatients(debounced, {}, signal),
    enabled: searching,
  });
  return (
    <>
      <Field label="Paciente cadastrado">
        <Input
          ref={patientInput}
          value={selected?.fullName ?? term}
          placeholder="Digite nome, CPF ou telefone"
          onChange={(event) => {
            setTerm(event.target.value);
            onSelect(null);
          }}
        />
      </Field>
      {searching && search.isFetching && !search.data ? (
        <div className="rounded-lg border border-clinical-border px-3">
          <ListSkeleton rows={2} />
        </div>
      ) : null}
      {searching && search.isError ? (
        <p role="alert" className="text-sm text-clinical-danger">
          Não foi possível buscar pacientes.
        </p>
      ) : null}
      {searching && search.data?.patients.length ? (
        <ul className="grid gap-1 rounded-lg border border-clinical-border p-1">
          {search.data.patients.slice(0, 6).map((patient) => (
            <li key={patient.id}>
              <button
                type="button"
                className="block w-full rounded px-2 py-2 text-left text-sm hover:bg-clinical-accent-surface focus-visible:outline-2 focus-visible:outline-clinical-primary"
                onClick={() => onSelect(patient)}
              >
                {patient.fullName}
                <span className="block text-xs text-clinical-muted">
                  {formatDate(patient.dateOfBirth)} · {formatCpf(patient.documentId)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {searching && search.isSuccess && !search.isFetching && !search.data.patients.length ? (
        <div className="flex flex-wrap items-center gap-2">
          <output className="text-sm text-clinical-muted">
            Nenhum paciente encontrado. Confira o termo da busca.
          </output>
          {canRegister ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                const name = /\p{L}/u.test(term) ? term.trim() : "";
                if (onRegisterRequest) onRegisterRequest(name);
                else setRegistration(name);
              }}
            >
              Cadastrar paciente
            </Button>
          ) : null}
        </div>
      ) : null}
      {registration !== null
        ? createPortal(
            <RegistrationDrawer
              appointmentPatientName={registration}
              onClose={() => setRegistration(null)}
              onRegistered={() =>
                void client.invalidateQueries({ queryKey: queryKeys.patientsRoot })
              }
              onCreated={(patient) => {
                restorePatientFocus.current = true;
                onSelect(patient);
                setRegistration(null);
              }}
            />,
            document.body,
          )
        : null}
    </>
  );
}

export const weekdays: readonly [Weekday, string][] = [
  ["mon", "Seg"],
  ["tue", "Ter"],
  ["wed", "Qua"],
  ["thu", "Qui"],
  ["fri", "Sex"],
  ["sat", "Sáb"],
  ["sun", "Dom"],
];

export function WeekdayChips({
  value,
  onChange,
}: {
  value: Weekday[];
  onChange: (days: Weekday[]) => void;
}) {
  return (
    <fieldset className="grid gap-2">
      <legend className="text-sm font-medium">Dias da semana</legend>
      <div className="flex flex-wrap gap-1">
        {weekdays.map(([day, label]) => (
          <Button
            key={day}
            type="button"
            aria-pressed={value.includes(day)}
            variant={value.includes(day) ? "primary" : "secondary"}
            onClick={() =>
              onChange(value.includes(day) ? value.filter((item) => item !== day) : [...value, day])
            }
          >
            {label}
          </Button>
        ))}
      </div>
    </fieldset>
  );
}
