import type { Patient } from "@medsuite/contracts/patient";
import { formatCpf, formatDate } from "@medsuite/shared/patient-display";
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { RefObject } from "react";
import {
  Button,
  EmptyState,
  Field,
  Input,
  LoadingNotice,
  Panel,
  SectionHeader,
} from "../../components/ui/primitives";
import type { listPatients } from "../../lib/api";

export function PatientSearch({
  searchRef,
  search,
  setSearch,
  debouncedSearch,
  globalPatientsQuery,
  visiblePatients,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  search: string;
  setSearch: (value: string) => void;
  debouncedSearch: string;
  globalPatientsQuery: UseQueryResult<Awaited<ReturnType<typeof listPatients>>>;
  visiblePatients: readonly Patient[];
}) {
  return (
    <Panel>
      <SectionHeader
        title="Busca global de pacientes"
        description="Consulta todos os prontuários por nome, CPF ou telefone. Atalho: /."
      />
      <Field label="Buscar paciente">
        <Input
          ref={searchRef}
          value={search}
          placeholder="Nome, documento ou telefone"
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      {search.trim().length === 1 ? (
        <p className="mt-2 text-xs text-clinical-muted">Digite mais um caractere para buscar.</p>
      ) : null}
      {globalPatientsQuery.isFetching && debouncedSearch.trim().length >= 2 ? (
        <LoadingNotice kind="search" size={16} className="mt-2 text-xs text-clinical-muted">
          Buscando em todos os prontuários...
        </LoadingNotice>
      ) : null}
      {globalPatientsQuery.isError && debouncedSearch.trim().length >= 2 ? (
        <div
          className="mt-3 rounded-md border border-clinical-danger/35 bg-clinical-danger-surface p-3 text-sm text-clinical-text"
          role="alert"
        >
          <p>A busca global falhou. Os pacientes recentes abaixo não substituem o resultado.</p>
          <Button
            className="mt-2"
            variant="secondary"
            onClick={() => void globalPatientsQuery.refetch()}
          >
            Tentar novamente
          </Button>
        </div>
      ) : visiblePatients.length > 0 ? (
        <div className="mt-3 divide-y divide-clinical-border">
          {debouncedSearch.trim().length >= 2 ? (
            <p className="pb-2 text-xs text-clinical-muted">
              {globalPatientsQuery.data?.total ?? visiblePatients.length} resultado(s)
            </p>
          ) : (
            <p className="pb-2 text-xs text-clinical-muted">Pacientes recentes</p>
          )}
          {visiblePatients.map((patient) => (
            <Link
              key={patient.id}
              to="/patients/$patientId"
              params={{ patientId: patient.id }}
              className="block rounded-lg px-2 py-3 transition-colors duration-[var(--motion-duration-fast)] hover:bg-clinical-surface-subtle"
            >
              <div className="font-medium text-clinical-text">{patient.fullName}</div>
              <div className="text-sm text-clinical-muted">
                Nascimento {formatDate(patient.dateOfBirth ?? "") || "—"} · CPF{" "}
                {formatCpf(patient.documentId ?? "") || "—"} · {patient.phone || "sem telefone"}
              </div>
            </Link>
          ))}
        </div>
      ) : (
        <EmptyState>
          {debouncedSearch.trim().length >= 2
            ? "Nenhum paciente encontrado na busca global."
            : "Nenhum paciente recente."}
        </EmptyState>
      )}
    </Panel>
  );
}
