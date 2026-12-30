import type { PatientGroup } from "@pluma/contracts/clinical/workspace-ops";
import { Plus, Search } from "lucide-react";
import { useState } from "react";
import { Button, Input, Select } from "../../components/ui/primitives";
import type { usePatientDirectory } from "./use-patient-directory";

const fields = [
  ["birth", "sem data de nascimento"],
  ["address", "sem endereço"],
  ["phone", "sem telefone"],
  ["email", "sem e-mail"],
] as const;
const pillBase =
  "inline-flex min-h-10 items-center gap-1.5 whitespace-nowrap rounded-full border border-clinical-border px-3 text-sm focus-visible:outline-2 focus-visible:outline-clinical-primary aria-pressed:bg-clinical-primary aria-pressed:text-clinical-primary-foreground";

export function PatientFilters({
  directory,
  canReadGroups = true,
  canWrite,
  setGroupEditor,
}: {
  directory: ReturnType<typeof usePatientDirectory>;
  canReadGroups?: boolean;
  canWrite: boolean;
  setGroupEditor: (group: PatientGroup | "new") => void;
}) {
  const {
    search,
    setSearch,
    order,
    setOrder,
    groupId,
    setGroupId,
    missing,
    setMissing,
    setOffset,
    groupsQuery,
    groups,
    group,
    counts,
  } = directory;
  const [filtersOpen, setFiltersOpen] = useState(() => Boolean(missing) || order !== "recent");
  const activeFilters = (missing ? 1 : 0) + (order !== "recent" ? 1 : 0);
  return (
    <section
      className="grid gap-4 rounded-2xl border border-clinical-border bg-clinical-surface p-4"
      aria-label="Filtros"
    >
      <div className="flex flex-wrap gap-3 sm:flex-nowrap">
        <div className="relative grow">
          <Search
            size={17}
            className="pointer-events-none absolute left-3 top-3.5 text-clinical-muted"
            aria-hidden="true"
          />

          <Input
            className="pl-9"
            aria-label="Buscar paciente ou grupo"
            placeholder="Buscar paciente ou grupo..."
            maxLength={120}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
        </div>
      </div>
      {canReadGroups ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Grupos de pacientes">
          <button
            className={pillBase}
            type="button"
            aria-pressed={!groupId}
            onClick={() => {
              setGroupId(undefined);
              setOffset(0);
            }}
          >
            Todos os grupos
          </button>
          {groups.map((item) => (
            <button
              className={pillBase}
              type="button"
              key={item.id}
              aria-pressed={groupId === item.id}
              onClick={() => {
                setGroupId(item.id);
                setOffset(0);
              }}
            >
              {item.name}
            </button>
          ))}
          {canWrite && (
            <Button variant="ghost" onClick={() => setGroupEditor("new")}>
              <Plus size={15} />
              Novo grupo
            </Button>
          )}
          {canWrite && group && (
            <Button variant="ghost" onClick={() => setGroupEditor(group)}>
              Editar {group.name}
            </Button>
          )}
        </div>
      ) : null}
      <details
        className="border-t border-clinical-border pt-3"
        open={filtersOpen}
        onToggle={(event) => setFiltersOpen(event.currentTarget.open)}
      >
        <summary className="min-h-10 cursor-pointer py-2 text-sm font-medium">
          Filtros{activeFilters ? ` · ${activeFilters} ativo${activeFilters > 1 ? "s" : ""}` : ""}
        </summary>
        <div className="mt-3 grid gap-3">
          <Select
            aria-label="Ordenar pacientes"
            className="sm:w-56"
            value={order}
            onChange={(event) => {
              setOrder(event.target.value === "name" ? "name" : "recent");
              setOffset(0);
            }}
          >
            <option value="recent">Mais recentes primeiro</option>
            <option value="name">Nome A–Z</option>
          </Select>
          <div className="flex flex-wrap gap-2" aria-label="Dados cadastrais faltantes">
            {fields
              .filter(([field]) => !counts || counts[field] > 0 || missing === field)
              .map(([field, label]) => (
                <button
                  className={pillBase}
                  type="button"
                  key={field}
                  aria-pressed={missing === field}
                  disabled={!counts}
                  onClick={() => {
                    setMissing(missing === field ? undefined : field);
                    setOffset(0);
                  }}
                >
                  {counts ? (
                    <span className="font-semibold tabular-nums">{counts[field]}</span>
                  ) : null}{" "}
                  {label}
                </button>
              ))}
          </div>
        </div>
      </details>
      {groupsQuery.error && (
        <p role="alert" className="text-sm text-clinical-muted">
          {groupsQuery.error.message}
        </p>
      )}
    </section>
  );
}
