import type { PatientPhone } from "@pluma/contracts/clinical/workspace-ops";
import { isValidCpf, normalizeCpf, type Patient } from "@pluma/contracts/patient";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { newId } from "@pluma/shared/ids";
import { maskCpf } from "@pluma/shared/patient-display";
import { Drawer } from "@pluma/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { DiscardConfirmation } from "../../components/discard-confirmation";
import { snapshotIsDirty } from "../../components/modal-discard";
import { emptyPatient, PatientForm, validPatientBirthDate } from "../../components/patient-form";
import { Button, Field, Input, Select } from "../../components/ui/primitives";
import { createPatient, getSession, listPatients, queryKeys } from "../../lib/api";
import { workspaceApi } from "../../lib/api/workspace-ops";
import { formatAge } from "../patient-detail/helpers";

const phoneKinds = [
  ["mobile", "Celular"],
  ["home", "Residencial"],
  ["work", "Comercial"],
  ["whatsapp", "WhatsApp"],
  ["other", "Outro"],
] as const;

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
  embedded = false,
  onCreated,
  onRegistered,
  onBack,
  backLabel = "Voltar",
  onPendingChange,
  onCloseRequestReady,
}: {
  appointmentPatientName?: string | undefined;
  embedded?: boolean | undefined;
  onCreated: (patient: Pick<Patient, "id" | "fullName">) => void;
  onRegistered: () => void;
  onBack?: (() => void) | undefined;
  backLabel?: string;
  onPendingChange?: ((pending: boolean) => void) | undefined;
  onCloseRequestReady?: ((request: () => void) => void) | undefined;
}) {
  const forAppointment = appointmentPatientName !== undefined;
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWriteClinical = roleHasPermission(
    session.data?.user?.role ?? "viewer",
    "clinical:write",
  );
  const [form, setForm] = useState(() => ({
    ...emptyPatient,
    fullName: appointmentPatientName?.slice(0, 200) ?? "",
  }));
  const [cns, setCns] = useState("");
  const [maritalStatus, setMaritalStatus] = useState("");
  const [cep, setCep] = useState("");
  const [noCep, setNoCep] = useState(false);
  const [phones, setPhones] = useState<(PatientPhone & { rowId: string })[]>([]);
  const registeredRef = useRef<Patient | null>(null);
  const [registered, setRegistered] = useState(false);
  const cpf = isValidCpf(form.documentId) ? normalizeCpf(form.documentId) : "";
  const maskedCpf = cpf ? maskCpf(cpf) : "";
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
      ...(cpf ? (cpfQuery.data?.patients ?? []) : []).filter(
        (item) => item.documentId === cpf || item.documentId === maskedCpf,
      ),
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
        const patient = (await createPatient(form)).patient;
        registeredRef.current = patient;
        setRegistered(true);
        onRegistered();
      }
      if (canWriteClinical && (cns || maritalStatus || (!noCep && cep) || phones.length)) {
        await workspaceApi.saveExtended(registeredRef.current.id, {
          expectedUpdatedAt: registeredRef.current.createdAt,
          cns,
          maritalStatus,
          cep: noCep ? "" : cep,
          additionalPhones: phones.map(({ rowId: _, ...phone }) => phone),
        });
      }
      return registeredRef.current;
    },
    onSuccess: onCreated,
  });
  const age = validBirth ? formatAge(form.dateOfBirth) : null;
  const checkingDuplicates = cpfQuery.isFetching || nameQuery.isFetching;
  const ready =
    registered ||
    (name.length >= 2 &&
      cpf &&
      !duplicates.size &&
      !checkingDuplicates &&
      !cpfQuery.isError &&
      !nameQuery.isError);
  const setPhone = (index: number, patch: Partial<PatientPhone>) =>
    setPhones((previous) =>
      previous.map((phone, i) => (i === index ? { ...phone, ...patch } : phone)),
    );
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const wasConfirmingDiscard = useRef(false);
  const basicDirty = snapshotIsDirty(
    { ...emptyPatient, fullName: appointmentPatientName?.slice(0, 200) ?? "" },
    form,
  );
  const optionalDirty = Boolean(cns || maritalStatus || cep || noCep || phones.length);
  const dirty = registered ? optionalDirty : basicDirty || optionalDirty;
  const finishWithoutOptional = () => {
    if (registeredRef.current && forAppointment) {
      onCreated(registeredRef.current);
      return;
    }
    onBack?.();
  };
  const requestBack = () => {
    if (save.isPending) return;
    if (confirmingDiscard) {
      setConfirmingDiscard(false);
      return;
    }
    if (dirty) {
      setConfirmingDiscard(true);
      return;
    }
    finishWithoutOptional();
  };
  useEffect(() => {
    if (embedded) formRef.current?.querySelector<HTMLElement>("input")?.focus();
  }, [embedded]);
  useEffect(() => {
    if (confirmingDiscard) {
      wasConfirmingDiscard.current = true;
    } else if (wasConfirmingDiscard.current) {
      wasConfirmingDiscard.current = false;
      formRef.current?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    }
  }, [confirmingDiscard]);
  useEffect(() => {
    onPendingChange?.(save.isPending);
  }, [onPendingChange, save.isPending]);
  useEffect(() => {
    onCloseRequestReady?.(requestBack);
  });
  return (
    <>
      {confirmingDiscard ? (
        <div className={embedded ? "" : "p-5"}>
          <DiscardConfirmation
            description={
              registered
                ? "O paciente já foi cadastrado, mas os dados opcionais alterados ainda não foram salvos e serão perdidos."
                : "Os dados do cadastro ainda não foram salvos e serão perdidos."
            }
            onContinue={() => setConfirmingDiscard(false)}
            onDiscard={finishWithoutOptional}
          />
        </div>
      ) : null}
      <form
        ref={formRef}
        className={confirmingDiscard ? "hidden" : embedded ? "grid gap-5" : "grid gap-5 p-5"}
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (ready) save.mutate();
        }}
      >
        <fieldset disabled={registered || save.isPending} className="grid gap-2">
          <PatientForm form={form} setForm={setForm} minimal ageYears={age} />
        </fieldset>
        {duplicates.size > 0 && !registered && (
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
        {(cpfQuery.error || nameQuery.error) && !registered && (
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
        {canWriteClinical ? (
          <>
            <details className="rounded-xl border border-clinical-border p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Dados cadastrais opcionais
              </summary>
              <div className="mt-3 grid gap-3">
                <Field label="CNS">
                  <Input
                    value={cns}
                    maxLength={32}
                    onChange={(event) => setCns(event.target.value)}
                  />
                </Field>
                <Field label="Estado civil">
                  <Input
                    value={maritalStatus}
                    maxLength={60}
                    onChange={(event) => setMaritalStatus(event.target.value)}
                  />
                </Field>
                <Field label="CEP">
                  <Input
                    value={cep}
                    disabled={noCep}
                    maxLength={16}
                    onChange={(event) => setCep(event.target.value)}
                  />
                </Field>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={noCep}
                    onChange={(event) => setNoCep(event.target.checked)}
                  />
                  Não tenho o CEP
                </label>
              </div>
            </details>
            <details className="rounded-xl border border-clinical-border p-3">
              <summary className="cursor-pointer text-sm font-semibold">
                Telefones adicionais ({phones.length})
              </summary>
              {phones.map((phone, index) => (
                <fieldset
                  key={phone.rowId}
                  className="mt-3 grid gap-3 border-t border-clinical-border pt-3"
                >
                  <legend className="sr-only">Telefone {index + 1}</legend>
                  <div className="grid grid-cols-[6rem_1fr] gap-2">
                    <Field label="Código">
                      <Input
                        value={phone.countryCode}
                        maxLength={8}
                        onChange={(event) => setPhone(index, { countryCode: event.target.value })}
                      />
                    </Field>
                    <Field label="Número">
                      <Input
                        type="tel"
                        required
                        minLength={3}
                        maxLength={40}
                        value={phone.number}
                        onChange={(event) => setPhone(index, { number: event.target.value })}
                      />
                    </Field>
                  </div>
                  <Field label="Tipo">
                    <Select
                      value={phone.kind}
                      onChange={(event) => {
                        const kind = phoneKinds.find(
                          ([value]) => value === event.target.value,
                        )?.[0];
                        if (kind) setPhone(index, { kind });
                      }}
                    >
                      {phoneKinds.map(([kind, label]) => (
                        <option value={kind} key={kind}>
                          {label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Nota">
                    <Input
                      value={phone.note}
                      maxLength={160}
                      onChange={(event) => setPhone(index, { note: event.target.value })}
                    />
                  </Field>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setPhones((previous) => previous.filter((_, i) => i !== index))}
                  >
                    Remover telefone
                  </Button>
                </fieldset>
              ))}
              <Button
                type="button"
                variant="ghost"
                className="mt-3"
                onClick={() =>
                  setPhones((previous) => [
                    ...previous,
                    { rowId: newId(), countryCode: "+55", kind: "mobile", note: "", number: "" },
                  ])
                }
              >
                <Plus size={15} />
                Adicionar telefone
              </Button>
            </details>
          </>
        ) : null}
        <div
          className={
            embedded
              ? "sticky bottom-0 z-10 -mx-4 -mb-4 grid gap-2 border-t border-clinical-border bg-clinical-surface px-4 py-3 sm:-mx-6 sm:-mb-6 sm:px-6"
              : "sticky bottom-0 z-10 -mx-5 -mb-5 grid gap-2 border-t border-clinical-border bg-clinical-surface-elevated px-5 py-3"
          }
        >
          {save.error && (
            <p role="alert" className="text-sm">
              {registered ? "Cadastro criado. Dados opcionais pendentes. " : ""}
              {save.error.message}
            </p>
          )}
          {onBack ? (
            <Button
              type="button"
              variant="secondary"
              disabled={save.isPending}
              onClick={requestBack}
            >
              {backLabel}
            </Button>
          ) : null}
          <Button
            type="submit"
            disabled={
              !ready || save.isPending || phones.some(({ number }) => number.trim().length < 3)
            }
          >
            {save.isPending
              ? "Salvando..."
              : !registered && checkingDuplicates && name.length >= 2 && cpf
                ? "Verificando duplicidades…"
                : forAppointment
                  ? registered
                    ? "Salvar dados opcionais e vincular"
                    : "Cadastrar e vincular"
                  : registered
                    ? "Salvar dados opcionais e abrir prontuário"
                    : "Criar e abrir prontuário"}
          </Button>
        </div>
      </form>
    </>
  );
}
