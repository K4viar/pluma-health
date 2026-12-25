import { isValidCpf, normalizeCpf, type Patient } from "@pluma/contracts/patient";
import { Drawer } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { DiscardConfirmation } from "../../components/discard-confirmation";
import { snapshotIsDirty } from "../../components/modal-discard";
import { emptyPatient, PatientForm, validPatientBirthDate } from "../../components/patient-form";
import { Button } from "../../components/ui/primitives";
import { createPatient, listPatients, queryKeys } from "../../lib/api";
import { formatAge } from "../patient-detail/helpers";

export function RegistrationDrawer({
  appointmentPatientName,
  onClose,
  onCreated,
  onRegistered,
}: {
  appointmentPatientName?: string;
  onClose: () => void;
  onCreated: (patient: Pick<Patient, "id" | "fullName">) => void;
  onRegistered: () => void;
}) {
  const [pending, setPending] = useState(false);
  const requestClose = useRef<() => void>(() => undefined);
  return (
    <Drawer
      open
      title="Novo paciente"
      onClose={() => {
        if (!pending) requestClose.current();
      }}
    >
      <RegistrationForm
        appointmentPatientName={appointmentPatientName}
        onCreated={onCreated}
        onRegistered={onRegistered}
        onBack={onClose}
        backLabel="Cancelar"
        onPendingChange={setPending}
        onCloseRequestReady={(request) => {
          requestClose.current = request;
        }}
      />
    </Drawer>
  );
}

/**
 * Registration form without its own drawer, so a host dialog (new
 * appointment) can show it as a step of the same modal instead of stacking
 * a second drawer. `onBack` returns to the host step; closing with unsaved
 * data asks first, in place.
 */
export function RegistrationForm({
  appointmentPatientName,
  onCreated,
  onRegistered,
  onBack,
  backLabel = "Voltar",
  onPendingChange,
  onCloseRequestReady,
}: {
  appointmentPatientName?: string | undefined;
  onCreated: (patient: Pick<Patient, "id" | "fullName">) => void;
  onRegistered: () => void;
  onBack?: (() => void) | undefined;
  backLabel?: string;
  onPendingChange?: ((pending: boolean) => void) | undefined;
  onCloseRequestReady?: ((request: () => void) => void) | undefined;
}) {
  const forAppointment = appointmentPatientName !== undefined;
  const [form, setForm] = useState(() => ({
    ...emptyPatient,
    fullName: appointmentPatientName?.slice(0, 200) ?? "",
  }));
  const registeredRef = useRef<Patient | null>(null);
  const [registered, setRegistered] = useState(false);
  const cpf = isValidCpf(form.documentId) ? normalizeCpf(form.documentId) : "";
  const validBirth = validPatientBirthDate(form.dateOfBirth);
  const rawName = validBirth ? form.fullName.trim() : "";
  const name = useDeferredValue(rawName);
  const cpfQuery = useQuery({
    queryKey: queryKeys.patients(cpf),
    queryFn: ({ signal }) => listPatients(cpf, {}, signal),
    enabled: Boolean(cpf),
  });
  const nameQuery = useQuery({
    queryKey: queryKeys.patients(name),
    queryFn: ({ signal }) => listPatients(name, {}, signal),
    enabled: name.length >= 2,
  });
  const duplicates = new Map(
    [
      ...(cpf ? (cpfQuery.data?.patients ?? []) : []).filter((item) => item.documentId === cpf),
      ...(name ? (nameQuery.data?.patients ?? []) : []).filter(
        (item) =>
          item.dateOfBirth === form.dateOfBirth &&
          item.fullName.localeCompare(name, "pt-BR", { sensitivity: "base" }) === 0,
      ),
    ].map((patient) => [patient.id, patient]),
  );
  const save = useMutation({
    mutationFn: async () => {
      if (!registeredRef.current) {
        registeredRef.current = (await createPatient(form)).patient;
        setRegistered(true);
        onRegistered();
      }
      return registeredRef.current;
    },
    onSuccess: onCreated,
  });
  const age = validBirth ? formatAge(form.dateOfBirth) : null;
  const checkingDuplicates = cpfQuery.isFetching || nameQuery.isFetching;
  const ready =
    name.length >= 2 &&
    cpf &&
    !duplicates.size &&
    !checkingDuplicates &&
    !cpfQuery.isError &&
    !nameQuery.isError;
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const dirty =
    !registered &&
    snapshotIsDirty(
      { ...emptyPatient, fullName: appointmentPatientName?.slice(0, 200) ?? "" },
      form,
    );
  const requestBack = () => {
    if (save.isPending) return;
    if (confirmingDiscard) {
      setConfirmingDiscard(false);
      return;
    }
    // Already registered: going back links the created patient instead of
    // silently dropping the registration.
    if (registeredRef.current && forAppointment) {
      onCreated(registeredRef.current);
      return;
    }
    if (dirty) setConfirmingDiscard(true);
    else onBack?.();
  };
  useEffect(() => {
    onPendingChange?.(save.isPending);
  }, [onPendingChange, save.isPending]);
  useEffect(() => {
    onCloseRequestReady?.(requestBack);
  });
  if (confirmingDiscard)
    return (
      <div className="p-5">
        <DiscardConfirmation
          description="Os dados do cadastro ainda não foram salvos e serão perdidos."
          onContinue={() => setConfirmingDiscard(false)}
          onDiscard={() => onBack?.()}
        />
      </div>
    );
  return (
    <form
      className="grid gap-5 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (ready) save.mutate();
      }}
    >
      <fieldset disabled={save.isPending} className="grid gap-2">
        <PatientForm form={form} setForm={setForm} minimal ageYears={age} />
      </fieldset>
      {duplicates.size > 0 && (
        <output className="grid gap-2 rounded-lg bg-clinical-warning-surface p-3 text-sm">
          <strong>Paciente possivelmente já cadastrado.</strong>
          {[...duplicates.values()].map((item) =>
            forAppointment ? (
              <Button
                key={item.id}
                type="button"
                variant="secondary"
                onClick={() => onCreated(item)}
              >
                Vincular {item.fullName}
              </Button>
            ) : (
              <Link
                key={item.id}
                to="/patients/$patientId"
                params={{ patientId: item.id }}
                className="underline"
              >
                Abrir {item.fullName}
              </Link>
            ),
          )}
        </output>
      )}
      {(cpfQuery.error || nameQuery.error) && (
        <div role="alert" className="text-sm">
          Não foi possível verificar duplicidades.
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              if (cpf) void cpfQuery.refetch();
              if (name.length >= 2) void nameQuery.refetch();
            }}
          >
            Tentar novamente
          </Button>
        </div>
      )}
      <div className="sticky bottom-0 z-10 -mx-5 -mb-5 grid gap-2 border-t border-clinical-border bg-clinical-surface-elevated px-5 py-3">
        {save.error && (
          <p role="alert" className="text-sm">
            {save.error.message}
          </p>
        )}
        {onBack ? (
          <Button type="button" variant="secondary" disabled={save.isPending} onClick={requestBack}>
            {backLabel}
          </Button>
        ) : null}
        <Button type="submit" disabled={!ready || save.isPending}>
          {save.isPending
            ? "Salvando..."
            : checkingDuplicates && name.length >= 2 && cpf
              ? "Verificando duplicidades…"
              : forAppointment
                ? "Cadastrar e vincular"
                : "Criar e abrir prontuário"}
        </Button>
      </div>
    </form>
  );
}
