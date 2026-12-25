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
  Panel,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import { nativeVault, NativeVaultHttpError } from "../../lib/api/native-vault";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { useNativeScope } from "./layout";
import { nativeKeys, nativeScopeIsActive } from "../../lib/native-private-state";
import { useToast } from "@pluma/ui";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";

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
          <Panel className="lg:order-2">
            <details>
              <summary className="cursor-pointer text-base font-semibold">
                Cadastrar paciente
              </summary>
              <div className="mt-4">
                <form
                  autoComplete="off"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (validPatientBirthDate(form.dateOfBirth)) create.mutate();
                  }}
                >
                  <PatientForm form={form} setForm={setForm} />
                  <ErrorNotice
                    error={create.error}
                    message="Não foi possível cadastrar o paciente. Confira os dados e tente novamente."
                    className="mt-3"
                  />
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
              </div>
            </details>
          </Panel>
        ) : null}
        <Panel className="order-first lg:order-1">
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
            <ErrorNotice
              error={patients.error}
              message="Não foi possível buscar pacientes."
              onRetry={() => void patients.refetch()}
              className="mt-4"
            />
          ) : patients.isPending ? (
            <div className="mt-4">
              <RowsSkeleton label="Buscando pacientes" rows={4} />
            </div>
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
        <ErrorNotice
          error={query.error}
          message="Não foi possível carregar o cadastro do paciente."
          onRetry={() => void query.refetch()}
        />
        <Link
          to="/vault/patients"
          className="text-sm font-medium text-clinical-primary underline underline-offset-4"
        >
          Voltar para pacientes
        </Link>
      </div>
    );
  if (!query.data)
    return (
      <div className="mx-auto max-w-3xl">
        <RowsSkeleton label="Carregando cadastro do paciente" rows={5} />
      </div>
    );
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
  const { toast } = useToast();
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
      toast({ title: "Cadastro atualizado.", tone: "success" });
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
        {!writable ? (
          <p className="mb-4 text-sm font-medium text-clinical-text">
            Acesso somente para leitura. Os campos abaixo não podem ser alterados.
          </p>
        ) : null}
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
          <ErrorNotice
            error={save.error}
            message="Não foi possível salvar a correção. O cadastro continua como estava."
            className="mt-4"
          />
          <ErrorNotice
            error={reload.error}
            message="Não foi possível recarregar o cadastro."
            className="mt-4"
          />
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
          ) : null}
        </form>
      </Panel>
    </div>
  );
}
