import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { isValidCpf } from "@pluma/contracts/patient";
import type { CreatePatientInput } from "@pluma/contracts/patient";
import type { NativePatient } from "@pluma/contracts/native-patient";
import {
  emptyPatient,
  PatientForm,
  formatCpf,
  validPatientBirthDate,
} from "../../components/patient-form";
import {
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { nativeVault, NativeVaultHttpError } from "../../lib/api/native-vault";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useNativeScope } from "./layout";
import { nativeKeys, nativeScopeIsActive } from "../../lib/native-private-state";

export function NativePatientsPage() {
  const { user, vaultId } = useNativeScope();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [form, setForm] = useState<CreatePatientInput>(emptyPatient);
  const query = useDebouncedValue(search, 220);
  const patients = useQuery({
    queryKey: nativeKeys.patients(query, offset),
    queryFn: ({ signal }) => nativeVault.search({ search: query, limit: 25, offset }, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const create = useMutation({
    mutationKey: nativeKeys.private,
    gcTime: 0,
    mutationFn: () => nativeVault.register({ requestId: crypto.randomUUID(), demographics: form }),
    onSuccess: async ({ patient }) => {
      if (!nativeScopeIsActive(client, { userId: user.id, vaultId })) return;
      await client.invalidateQueries({ queryKey: nativeKeys.private });
      await navigate({ to: "/vault/patients/$patientId", params: { patientId: patient.id } });
    },
  });
  return (
    <div className="mx-auto grid max-w-7xl gap-5">
      <div>
        <h1 className="text-xl font-semibold">Pacientes</h1>
        <p className="mt-1 text-sm text-clinical-muted">
          Cadastro de pacientes no cofre nativo. Ambiente de validação com dados sintéticos.
        </p>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {roleHasPermission(user.role, "patients:write") ? (
          <Panel className="lg:order-1">
            <SectionHeader title="Cadastrar paciente" />
            <form
              autoComplete="off"
              onSubmit={(event) => {
                event.preventDefault();
                if (validPatientBirthDate(form.dateOfBirth)) create.mutate();
              }}
            >
              <PatientForm form={form} setForm={setForm} />
              {create.error ? (
                <p role="alert" className="mt-3 text-sm text-clinical-danger-ink">
                  {create.error.message}
                </p>
              ) : null}
              <Button
                className="mt-4"
                disabled={
                  create.isPending ||
                  !isValidCpf(form.documentId) ||
                  form.fullName.trim().length < 2 ||
                  !validPatientBirthDate(form.dateOfBirth)
                }
              >
                Cadastrar paciente
              </Button>
            </form>
          </Panel>
        ) : null}
        <Panel className="order-first lg:order-2">
          <SectionHeader
            title="Localizar paciente"
            description="Buscas são auditadas; o texto pesquisado não é salvo."
          />
          <Field label="Buscar pacientes">
            <Input
              type="search"
              autoComplete="off"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setOffset(0);
              }}
            />
          </Field>
          {patients.error ? (
            <p role="alert" className="mt-4 text-sm text-clinical-danger-ink">
              {patients.error.message}
            </p>
          ) : patients.isPending ? (
            <LoadingNotice kind="search" className="mt-4 text-sm text-clinical-muted">
              Buscando pacientes...
            </LoadingNotice>
          ) : patients.data?.patients.length ? (
            <ul className="mt-4 divide-y divide-clinical-border">
              {patients.data.patients.map((patient) => (
                <li
                  key={patient.id}
                  className="relative -mx-2 flex items-center gap-2 rounded-md px-2 py-3 transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle focus-within:bg-clinical-surface-subtle focus-within:ring-2 focus-within:ring-clinical-primary/40"
                >
                  <div className="min-w-0 flex-1">
                    <Link
                      to="/vault/patients/$patientId"
                      params={{ patientId: patient.id }}
                      className="break-words font-medium text-clinical-primary underline underline-offset-4 after:absolute after:inset-0 after:rounded-md focus-visible:outline-none"
                    >
                      {patient.fullName}
                    </Link>
                    <p className="mt-1 text-sm text-clinical-muted">
                      CPF {formatCpf(patient.documentId)}
                    </p>
                  </div>
                  <ChevronRight
                    size={18}
                    aria-hidden="true"
                    className="shrink-0 text-clinical-muted"
                  />
                </li>
              ))}
            </ul>
          ) : (
            <div className="mt-4">
              <EmptyState>Nenhum paciente encontrado.</EmptyState>
            </div>
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
            <Button
              variant="secondary"
              disabled={offset === 0 || patients.isFetching}
              onClick={() => setOffset(Math.max(0, offset - 25))}
            >
              Anterior
            </Button>
            <span>{patients.data?.total ?? 0} pacientes</span>
            <Button
              variant="secondary"
              disabled={!patients.data || offset + 25 >= patients.data.total || patients.isFetching}
              onClick={() => setOffset(offset + 25)}
            >
              Próxima
            </Button>
          </div>
        </Panel>
      </div>
    </div>
  );
}
export function NativePatientPage({ patientId }: { patientId: string }) {
  const query = useQuery({
    queryKey: nativeKeys.patient(patientId),
    queryFn: ({ signal }) => nativeVault.get(patientId, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (query.error)
    return (
      <div className="mx-auto grid max-w-3xl gap-3">
        <p role="alert" className="text-sm text-clinical-danger-ink">
          {query.error.message}
        </p>
        <Link
          to="/vault/patients"
          className="text-sm font-medium text-clinical-primary underline underline-offset-4"
        >
          Voltar para pacientes
        </Link>
      </div>
    );
  if (!query.data) return <LoadingNotice kind="load">Carregando cadastro...</LoadingNotice>;
  return <NativePatientEditor key={patientId} patient={query.data.patient} />;
}
function patientForm(patient: NativePatient): CreatePatientInput {
  return {
    fullName: patient.fullName,
    dateOfBirth: patient.dateOfBirth,
    sexGender: patient.sexGender,
    documentId: patient.documentId,
    phone: patient.phone,
    email: patient.email,
    address: patient.address,
    notes: patient.notes,
  };
}
function NativePatientEditor({ patient }: { patient: NativePatient }) {
  const { user, vaultId } = useNativeScope();
  const client = useQueryClient();
  const [base, setBase] = useState(patient);
  const [form, setForm] = useState(() => patientForm(patient));
  const [reason, setReason] = useState("");
  const save = useMutation({
    mutationKey: nativeKeys.private,
    gcTime: 0,
    mutationFn: () =>
      nativeVault.correct(base.id, {
        requestId: crypto.randomUUID(),
        expectedRevision: base.revision,
        demographics: form,
        reason,
      }),
    onSuccess: ({ patient: next }) => {
      if (!nativeScopeIsActive(client, { userId: user.id, vaultId })) return;
      setBase(next);
      setForm(patientForm(next));
      setReason("");
      client.setQueryData(nativeKeys.patient(next.id), { patient: next });
    },
  });
  const reload = useMutation({
    mutationKey: nativeKeys.private,
    gcTime: 0,
    mutationFn: () => nativeVault.get(base.id),
    onSuccess: ({ patient: next }) => {
      if (!nativeScopeIsActive(client, { userId: user.id, vaultId })) return;
      setBase(next);
      setForm(patientForm(next));
      setReason("");
      save.reset();
      client.setQueryData(nativeKeys.patient(next.id), { patient: next });
    },
  });
  const writable = roleHasPermission(user.role, "patients:write");
  return (
    <div className="mx-auto grid max-w-3xl gap-4">
      <Link
        to="/vault/patients"
        className="text-sm font-medium text-clinical-primary underline underline-offset-4"
      >
        Voltar para pacientes
      </Link>
      <Panel>
        <h1 className="mb-2 text-xl font-semibold">Cadastro do paciente</h1>
        <p className="mb-5 text-sm text-clinical-muted">
          Correções preservam o histórico e exigem um motivo.
        </p>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (validPatientBirthDate(form.dateOfBirth)) save.mutate();
          }}
        >
          <fieldset disabled={!writable || save.isPending || reload.isPending}>
            <PatientForm form={form} setForm={setForm} />
            {writable ? (
              <div className="mt-4">
                <Field label="Motivo da correção">
                  <Textarea
                    required
                    minLength={3}
                    maxLength={500}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                  />
                </Field>
              </div>
            ) : null}
          </fieldset>
          {save.error ? (
            <p role="alert" className="mt-4 text-sm text-clinical-danger-ink">
              {save.error.message}
            </p>
          ) : null}
          {reload.error ? (
            <p role="alert" className="mt-4 text-sm text-clinical-danger-ink">
              {reload.error.message}
            </p>
          ) : null}
          {save.isSuccess ? (
            <output className="block mt-4 text-sm text-clinical-success-ink">
              Cadastro atualizado.
            </output>
          ) : null}
          {writable ? (
            <div className="mt-4 flex flex-wrap gap-3">
              <Button
                disabled={
                  save.isPending ||
                  reload.isPending ||
                  reason.trim().length < 3 ||
                  !isValidCpf(form.documentId) ||
                  !validPatientBirthDate(form.dateOfBirth)
                }
              >
                Salvar correção
              </Button>
              {save.error instanceof NativeVaultHttpError && save.error.status === 409 ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={reload.isPending}
                  onClick={() => reload.mutate()}
                >
                  Recarregar cadastro
                </Button>
              ) : null}
            </div>
          ) : (
            <p className="mt-4 text-sm text-clinical-muted">Acesso somente para leitura.</p>
          )}
        </form>
      </Panel>
    </div>
  );
}
