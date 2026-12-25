import {
  googleCalendarDirectionLabels,
  googleCalendarPrivacy,
  googleCalendarStatusLabels,
} from "@pluma/client-runtime/google-calendar";
import {
  googleCalendarChoicesSchema,
  googleCalendarConsentSchema,
  googleCalendarDirections,
  googleCalendarIntegrationSchema,
  googleCalendarJobSchema,
  type GoogleCalendarDirection,
  type GoogleCalendarIntegration,
} from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { newId } from "@pluma/shared/ids";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { AppState, Linking, View } from "react-native";
import type { Hub } from "../../hub";
import type { ScreenProps } from "../../navigation";
import { Action, ActionRow, EmptyState, Message, Section, SelectField } from "../../ui";
import { Load, Save } from "../controls";

const path = "/api/integrations/google-calendar";
const key = ["google-calendar"] as const;

export function GoogleCalendar({ hub, user }: Pick<ScreenProps, "hub" | "user">) {
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const client = useQueryClient();
  const query = useQuery({
    queryKey: key,
    queryFn: () => hub.request(path, googleCalendarIntegrationSchema),
    refetchInterval: ({ state }) => (state.data?.authorizing || state.data?.syncing ? 1500 : false),
  });
  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") void client.invalidateQueries({ queryKey: key });
    });
    return () => listener.remove();
  }, [client]);
  const connect = useMutation({
    mutationFn: async () => {
      const { authorizationUrl } = await hub.request(
        path + "/connect",
        googleCalendarConsentSchema,
        { method: "POST" },
      );
      try {
        await Linking.openURL(authorizationUrl);
      } catch {
        throw new Error("Não foi possível abrir o navegador para autorizar o Google Agenda.");
      }
    },
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  return (
    <Section title="Google Agenda">
      <Message>{googleCalendarPrivacy}</Message>
      <Load query={query} skeleton="detail">
        {(data) => {
          const linked = !!data.binding && ["connected", "error"].includes(data.binding.status);
          return (
            <>
              <View style={{ minHeight: 68, gap: 6 }}>
                <Message>{googleCalendarStatusLabels[data.status]}</Message>
                {data.authorizing && (
                  <Message activity="await">Aguardando autorização no navegador…</Message>
                )}
                {data.syncing && <Message activity="sync">Sincronizando…</Message>}
                {data.lastError && <Message error>{data.lastError}</Message>}
                {data.binding?.lastSyncedAt && (
                  <Message>
                    Última sincronização em{" "}
                    {new Date(data.binding.lastSyncedAt).toLocaleString("pt-BR")}
                  </Message>
                )}
              </View>
              {data.configured && canWrite && linked && (
                <CalendarSettings
                  key={data.binding?.calendarId + "/" + data.binding?.direction}
                  hub={hub}
                  data={data}
                />
              )}
              {canWrite && (
                <ActionRow>
                  {data.configured && !linked && (
                    <Action
                      label={
                        connect.isPending
                          ? "Abrindo autorização…"
                          : data.status === "token_expired"
                            ? "Reconectar Google Agenda"
                            : "Conectar Google Agenda"
                      }
                      loading={connect.isPending}
                      onPress={() => connect.mutate()}
                      disabled={connect.isPending}
                    />
                  )}
                  {data.configured && linked && data.binding?.calendarId && (
                    <Save
                      label="Sincronizar agora"
                      successLabel="Sincronização solicitada"
                      disabled={data.syncing}
                      run={() =>
                        hub.request(path + "/sync", googleCalendarJobSchema, {
                          method: "POST",
                          body: { requestId: newId() },
                        })
                      }
                    />
                  )}
                  {(linked || data.authorizing || data.status === "token_expired") && (
                    <Save
                      variant="secondary"
                      label={
                        data.authorizing && !data.binding
                          ? "Cancelar autorização"
                          : "Desconectar Google Agenda"
                      }
                      run={() =>
                        hub.request(path + "/disconnect", googleCalendarIntegrationSchema, {
                          method: "POST",
                        })
                      }
                    />
                  )}
                </ActionRow>
              )}
            </>
          );
        }}
      </Load>
      {connect.error && <Message error>{connect.error.message}</Message>}
    </Section>
  );
}

function CalendarSettings({ hub, data }: { hub: Hub; data: GoogleCalendarIntegration }) {
  const [calendarId, setCalendarId] = useState(data.binding?.calendarId ?? "");
  const [direction, setDirection] = useState<GoogleCalendarDirection>(
    data.binding?.direction ?? "pull_busy_blocks",
  );
  const calendars = useQuery({
    queryKey: [...key, "choices"],
    queryFn: () => hub.request(path + "/calendars", googleCalendarChoicesSchema),
  });
  return (
    <Load query={calendars}>
      {(entries) => {
        const choices = entries.filter(
          (entry) => direction === "pull_busy_blocks" || entry.writable,
        );
        const selected = choices.find((entry) => entry.id === calendarId);
        return (
          <>
            <SelectField
              label="Direção da sincronização"
              value={direction}
              onChange={setDirection}
              options={googleCalendarDirections.map((value) => [
                value,
                googleCalendarDirectionLabels[value],
              ])}
            />
            {choices.length === 0 ? (
              <EmptyState title="Nenhum calendário disponível">
                Nenhum calendário utilizável foi encontrado nesta conta do Google.
              </EmptyState>
            ) : (
              <SelectField
                label="Calendário"
                value={selected?.id ?? ""}
                onChange={setCalendarId}
                options={choices.map(({ id, label, primary }) => [
                  id,
                  label + (primary ? " (principal)" : ""),
                ])}
              />
            )}
            <Save
              label="Salvar calendário"
              successLabel="Calendário salvo"
              disabled={
                !selected ||
                (calendarId === data.binding?.calendarId && direction === data.binding.direction)
              }
              run={() =>
                hub.request(path, googleCalendarIntegrationSchema, {
                  method: "PUT",
                  body: { calendarId, direction, syncBusyBlocksOnly: true },
                })
              }
            />
          </>
        );
      }}
    </Load>
  );
}
