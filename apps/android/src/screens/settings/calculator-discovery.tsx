import { calculatorRegistry } from "@pluma/medcalc-core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { Hub } from "../../hub";
import { Action, Field, Message, Section } from "../../ui";
import { Load } from "../controls";

export function useCalculatorDiscovery(hub: Hub, userId: string, enabled = true) {
  const cache = useQueryClient();
  const queryKey = ["calculator-discovery", userId];
  const preferences = useQuery({ queryKey, queryFn: hub.clinical.getCalculatorDiscovery, enabled });
  const change = useMutation({
    mutationFn: hub.clinical.changeCalculatorDiscovery,
    onSuccess: (data) => {
      cache.setQueryData(queryKey, data);
      void cache.invalidateQueries({ queryKey });
    },
  });
  return { preferences, change };
}
export function CalculatorDiscoverySettings({ hub, userId }: { hub: Hub; userId: string }) {
  const { preferences, change } = useCalculatorDiscovery(hub, userId);
  const [search, setSearch] = useState("");
  const [excludedOnly, setExcludedOnly] = useState(false);
  const [limit, setLimit] = useState(20);
  return (
    <Section title="Descoberta automática de calculadoras">
      <Message muted>Calculadoras desativadas continuam disponíveis sob demanda.</Message>
      <Load query={preferences}>
        {(data) => {
          const normalized = search.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
          const matches = calculatorRegistry.filter(
            ({ id, name, category }) =>
              (!excludedOnly || data.excludedIds.includes(id)) &&
              (id + " " + name + " " + category)
                .normalize("NFD")
                .replace(/\p{M}/gu, "")
                .toLowerCase()
                .includes(normalized),
          );
          return (
            <>
              <Action
                secondary
                label={
                  data.enabled ? "Desativar descoberta automática" : "Ativar descoberta automática"
                }
                disabled={change.isPending}
                onPress={() => change.mutate({ enabled: !data.enabled })}
              />
              <Field
                label="Buscar calculadora"
                value={search}
                onChangeText={(value) => {
                  setSearch(value);
                  setLimit(20);
                }}
              />
              <Action
                secondary
                label={
                  excludedOnly
                    ? "Mostrar todas as calculadoras"
                    : `Mostrar desativadas (${data.excludedIds.length})`
                }
                onPress={() => {
                  setExcludedOnly(!excludedOnly);
                  setLimit(20);
                }}
              />
              {matches.slice(0, limit).map((entry) => (
                <Action
                  key={entry.id}
                  secondary
                  label={
                    entry.name +
                    (data.excludedIds.includes(entry.id) ? " · Desativada" : " · Ativada")
                  }
                  disabled={change.isPending}
                  onPress={() =>
                    change.mutate({
                      calculatorId: entry.id,
                      enabled: data.excludedIds.includes(entry.id),
                    })
                  }
                />
              ))}
              {matches.length > limit && (
                <Action
                  secondary
                  label="Mostrar mais calculadoras"
                  onPress={() => setLimit(limit + 20)}
                />
              )}
              {!matches.length && <Message>Nenhuma calculadora encontrada.</Message>}
            </>
          );
        }}
      </Load>
      {change.error && <Message error>{change.error.message}</Message>}
    </Section>
  );
}
