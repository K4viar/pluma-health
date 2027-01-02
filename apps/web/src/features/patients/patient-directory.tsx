import { Avatar, DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { Link } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { Button, EmptyState, LoadingNotice } from "../../components/ui/primitives";
import { clickableRowClass, rowActivationHandler } from "../../components/ui/clickable-row";
import { formatAge, formatCpf, formatDate } from "../patient-detail/helpers";
import { GroupBadge } from "./patient-groups";
import { patientPageSize as pageSize, type usePatientDirectory } from "./use-patient-directory";

export function PatientDirectory({
  directory,
  canWrite,
  selected,
  setSelected,
  setMembership,
  openPatient,
  openArchive,
}: {
  directory: ReturnType<typeof usePatientDirectory>;
  canWrite: boolean;
  selected: string[];
  setSelected: Dispatch<SetStateAction<string[]>>;
  setMembership: (ids: string[]) => void;
  openPatient: (patientId: string) => Promise<unknown>;
  openArchive: (target: { id: string; name: string }) => void;
}) {
  const {
    patientsQuery,
    patients,
    memberships,
    total,
    offset,
    setOffset,
    search,
    setSearch,
    groupId,
    setGroupId,
    missing,
    setMissing,
  } = directory;
  const hasFilters = Boolean(search.trim() || groupId || missing);
  const allSelected =
    patients.length > 0 && patients.every((patient) => selected.includes(patient.id));
  return (
    <>
      {canWrite && selected.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-clinical-border bg-clinical-surface p-3">
          <span className="text-sm font-medium">{selected.length} selecionado(s)</span>
          <Button variant="secondary" onClick={() => setMembership(selected)}>
            Editar grupos dos selecionados
          </Button>
          <Button variant="ghost" onClick={() => setSelected([])}>
            Limpar seleção
          </Button>
        </div>
      )}

      <section
        className="rounded-2xl border border-clinical-border bg-clinical-surface"
        aria-label="Lista de pacientes"
      >
        {patientsQuery.error ? (
          <div className="p-5">
            <EmptyState>
              <p role="alert">{patientsQuery.error.message}</p>
              <Button className="mt-3" variant="secondary" onClick={() => patientsQuery.refetch()}>
                Tentar novamente
              </Button>
            </EmptyState>
          </div>
        ) : patients.length ? (
          <>
            <table className="w-full table-fixed text-left text-sm">
              <thead className="border-b border-clinical-border text-xs font-semibold text-clinical-muted">
                <tr>
                  {canWrite && (
                    <th className="w-11 pl-4" scope="col">
                      <input
                        type="checkbox"
                        aria-label="Selecionar pacientes desta página"
                        checked={allSelected}
                        onChange={() =>
                          setSelected((previous) =>
                            allSelected
                              ? previous.filter(
                                  (id) => !patients.some((patient) => patient.id === id),
                                )
                              : [...new Set([...previous, ...patients.map(({ id }) => id)])],
                          )
                        }
                      />
                    </th>
                  )}
                  <th className="px-3 py-3" scope="col">
                    Paciente
                  </th>
                  <th className="hidden w-1/4 px-3 py-3 md:table-cell xl:w-60" scope="col">
                    Contato
                  </th>
                  <th className="hidden w-1/4 px-3 py-3 sm:table-cell xl:w-52" scope="col">
                    Grupos
                  </th>
                  <th className="w-14 p-3" scope="col">
                    <span className="sr-only">Ações</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-clinical-border">
                {patients.map((patient) => (
                  <tr
                    key={patient.id}
                    className={clickableRowClass}
                    onClick={rowActivationHandler(() => void openPatient(patient.id))}
                  >
                    {canWrite && (
                      <td className="pl-4" data-row-action>
                        <input
                          type="checkbox"
                          aria-label={`Selecionar ${patient.fullName}`}
                          checked={selected.includes(patient.id)}
                          onChange={(event) =>
                            setSelected((previous) =>
                              event.target.checked
                                ? [...previous, patient.id]
                                : previous.filter((id) => id !== patient.id),
                            )
                          }
                        />
                      </td>
                    )}
                    <td className="px-3 py-3">
                      <Link
                        to="/patients/$patientId"
                        params={{ patientId: patient.id }}
                        className="flex min-w-0 items-center gap-3 rounded-md focus-visible:outline-2 focus-visible:outline-clinical-primary"
                      >
                        <Avatar name={patient.fullName} />
                        <span className="min-w-0">
                          <span className="block break-words font-semibold text-clinical-text">
                            {patient.fullName}
                          </span>
                          <span className="text-xs text-clinical-muted">
                            {[
                              patient.dateOfBirth
                                ? `${formatDate(patient.dateOfBirth)} (${formatAge(patient.dateOfBirth)} anos)`
                                : "Nascimento não informado",
                              patient.documentId ? `CPF ${formatCpf(patient.documentId)}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <span className="mt-1 flex flex-wrap gap-1 sm:hidden">
                            {memberships.get(patient.id)?.map((item) => (
                              <GroupBadge key={item.id} group={item} />
                            ))}
                          </span>
                        </span>
                      </Link>
                    </td>
                    <td className="hidden break-all px-3 py-3 text-clinical-muted md:table-cell">
                      {patient.phone || patient.email || "—"}
                    </td>
                    <td className="hidden px-3 py-3 sm:table-cell">
                      <div className="flex flex-wrap gap-1.5">
                        {memberships.get(patient.id)?.map((item) => (
                          <GroupBadge key={item.id} group={item} />
                        ))}
                      </div>
                    </td>
                    <td className="p-3" data-row-action>
                      <DropdownMenu
                        label={`Ações de ${patient.fullName}`}
                        align="end"
                        triggerClassName="grid size-10 place-items-center hover:bg-clinical-surface-elevated lg:size-9"
                        trigger={<Ellipsis size={19} />}
                      >
                        {canWrite && (
                          <>
                            <DropdownMenuItem onClick={() => setMembership([patient.id])}>
                              Editar grupos
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onClick={() =>
                                openArchive({ id: patient.id, name: patient.fullName })
                              }
                            >
                              Enviar para lixeira
                            </DropdownMenuItem>
                          </>
                        )}
                      </DropdownMenu>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <footer className="flex items-center justify-between gap-2 border-t border-clinical-border p-3">
              <Button
                variant="ghost"
                disabled={offset === 0 || patientsQuery.isFetching}
                onClick={() => setOffset(offset - pageSize)}
              >
                Página anterior
              </Button>
              <span className="text-xs tabular-nums text-clinical-muted">
                {offset + 1}–{offset + patients.length} de {total}
              </span>
              <Button
                variant="ghost"
                disabled={offset + pageSize >= total || patientsQuery.isFetching}
                onClick={() => setOffset(offset + pageSize)}
              >
                Próxima página
              </Button>
            </footer>
          </>
        ) : (
          <div className="p-5">
            {patientsQuery.isPending ? (
              <LoadingNotice kind="load">Carregando pacientes...</LoadingNotice>
            ) : (
              <EmptyState>
                <p>
                  {hasFilters
                    ? "Nenhum paciente corresponde à busca ou aos filtros."
                    : "Nenhum paciente cadastrado."}
                </p>
                {hasFilters ? (
                  <Button
                    className="mt-3"
                    variant="secondary"
                    onClick={() => {
                      setSearch("");
                      setGroupId(undefined);
                      setMissing(undefined);
                      setOffset(0);
                    }}
                  >
                    Limpar busca e filtros
                  </Button>
                ) : null}
              </EmptyState>
            )}
          </div>
        )}
      </section>
    </>
  );
}
