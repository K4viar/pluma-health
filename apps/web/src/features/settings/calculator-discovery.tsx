import { calculatorRegistry } from "@medsuite/medcalc-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, Input, LoadingNotice, Panel, SectionHeader } from "../../components/ui/primitives";
import { clinicalApi, queryKeys } from "../../lib/api";

export function useCalculatorDiscovery(enabled = true) {
  const cache = useQueryClient();
  const queryKey = queryKeys.calculatorDiscovery;
  const preferences = useQuery({
    queryKey,
    queryFn: clinicalApi.getCalculatorDiscovery,
    enabled,
  });
  const change = useMutation({
    mutationFn: clinicalApi.changeCalculatorDiscovery,
    onSuccess: (data) => {
      cache.setQueryData(queryKey, data);
      void cache.invalidateQueries({ queryKey });
    },
  });
  return { preferences, change };
}

export function CalculatorDiscoverySettings() {
  const { preferences, change } = useCalculatorDiscovery();
  const [search, setSearch] = useState("");
  const [excludedOnly, setExcludedOnly] = useState(false);
  const data = preferences.data;
  const normalized = search.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const matches = calculatorRegistry.filter(
    ({ id, name, category }) =>
      (!excludedOnly || data?.excludedIds.includes(id)) &&
      (id + " " + name + " " + category)
        .normalize("NFD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .includes(normalized),
  );
  return (
    <Panel>
      <SectionHeader title="Descoberta automática de calculadoras" />
      <p className="mb-3 text-sm text-clinical-muted">
        Preferência pessoal, aplicada a todos os atendimentos. Calculadoras desativadas não são
        avaliadas pelo modelo de decisão; continuam disponíveis sob demanda na paleta de comandos.
      </p>
      {preferences.isPending ? (
        <LoadingNotice kind="load">Carregando preferências…</LoadingNotice>
      ) : null}
      {preferences.error ? (
        <p role="alert">
          {preferences.error.message}{" "}
          <Button variant="ghost" onClick={() => void preferences.refetch()}>
            Tentar novamente
          </Button>
        </p>
      ) : null}
      {data && (
        <div className="grid gap-3">
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              checked={data.enabled}
              disabled={change.isPending}
              onChange={(event) => change.mutate({ enabled: event.target.checked })}
            />
            Sugerir calculadoras automaticamente
          </label>
          {!data.enabled && (
            <p className="text-sm text-clinical-muted">
              Descoberta pausada. As exclusões abaixo são preservadas ao reativar.
            </p>
          )}
          <Input
            aria-label="Buscar calculadora"
            placeholder="Buscar por nome ou categoria"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={excludedOnly}
              onChange={(event) => setExcludedOnly(event.target.checked)}
            />
            Mostrar somente desativadas ({data.excludedIds.length})
          </label>
          <div
            className="max-h-80 overflow-y-auto rounded-md border border-clinical-border divide-y divide-clinical-border"
            aria-label="Calculadoras disponíveis para descoberta"
          >
            {matches.map((entry) => (
              <label key={entry.id} className="flex items-start gap-2 p-2 text-sm">
                <input
                  type="checkbox"
                  checked={!data.excludedIds.includes(entry.id)}
                  disabled={change.isPending}
                  onChange={(event) =>
                    change.mutate({ calculatorId: entry.id, enabled: event.target.checked })
                  }
                />
                <span>{entry.name}</span>
              </label>
            ))}
            {!matches.length && (
              <p className="p-3 text-sm text-clinical-muted">Nenhuma calculadora encontrada.</p>
            )}
          </div>
        </div>
      )}
      {change.error && (
        <p role="alert" className="text-clinical-danger-ink">
          {change.error.message}
        </p>
      )}
    </Panel>
  );
}
