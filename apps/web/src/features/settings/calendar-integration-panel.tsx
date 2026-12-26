import {
  googleCalendarDirectionLabels,
  googleCalendarPrivacy,
  googleCalendarStatusLabels,
} from "@pluma/client-runtime/google-calendar";
import {
  googleCalendarDirections,
  googleCalendarDirectionSchema,
  type GoogleCalendarDirection,
  type GoogleCalendarIntegration,
} from "@pluma/contracts/clinical/workspace-ops";
import { newId } from "@pluma/shared/ids";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { useState } from "react";
import {
  ActivityIcon,
  Badge,
  Button,
  Field,
  Panel,
  SectionHeader,
  Select,
} from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { workspaceApi, workspaceKey } from "../../lib/api/workspace-ops";

export function CalendarPanel({ canBind }: { canBind: boolean }) {
  const client = useQueryClient();
  const invalidate = () => client.invalidateQueries({ queryKey: workspaceKey("calendar") });
  const calendar = useQuery({
    queryKey: workspaceKey("calendar"),
    queryFn: workspaceApi.getCalendar,
    refetchInterval: ({ state }) => (state.data?.authorizing || state.data?.syncing ? 1500 : false),
  });
  const connect = useMutation({ mutationFn: workspaceApi.connectCalendar, onSuccess: invalidate });
  const disconnect = useMutation({
    mutationFn: workspaceApi.disconnectCalendar,
    onSuccess: invalidate,
  });
  const sync = useMutation({ mutationFn: workspaceApi.syncCalendar, onSuccess: invalidate });
  const data = calendar.data;
  const linked = !!data?.binding && ["connected", "error"].includes(data.binding.status);
  const busy = connect.isPending || disconnect.isPending || sync.isPending;
  const error = calendar.error ?? connect.error ?? disconnect.error ?? sync.error;
  return (
    <Panel>
      <SectionHeader title="Google Agenda" description={googleCalendarPrivacy} />
      {calendar.isPending && <RowsSkeleton label="Carregando vínculo" rows={2} />}
      {data && (
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-2" aria-live="polite">
            {data.status === "connected" || data.status === "disconnected" ? (
              <span className="text-sm text-clinical-muted">
                {data.status === "disconnected"
                  ? "Não conectado"
                  : googleCalendarStatusLabels[data.status]}
              </span>
            ) : (
              <Badge tone="amber">{googleCalendarStatusLabels[data.status]}</Badge>
            )}
            {data.syncing && (
              <span className="inline-flex items-center gap-1.5 text-sm text-clinical-text">
                <ActivityIcon kind="sync" size={18} />
                <span>Sincronizando…</span>
              </span>
            )}
            {data.authorizing && (
              <span className="inline-flex items-center gap-1.5 text-sm text-clinical-muted">
                <ActivityIcon kind="await" size={18} />
                <span>Aguardando autorização no navegador…</span>
              </span>
            )}
          </div>
          {data.binding?.lastSyncedAt && (
            <p className="text-sm text-clinical-muted">
              Última sincronização em {new Date(data.binding.lastSyncedAt).toLocaleString("pt-BR")}
            </p>
          )}
          {data.lastError &&
            (data.configured && linked ? (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                Última sincronização falhou: {data.lastError}
              </p>
            ) : !data.configured ? (
              <p className="text-sm text-clinical-muted">
                O Google Agenda ainda não foi configurado neste servidor.
              </p>
            ) : null)}
          {data.configured && canBind && linked && (
            <CalendarSettings
              key={data.binding?.calendarId + "/" + data.binding?.direction}
              data={data}
              disabled={busy}
            />
          )}
          {canBind && (
            <div className="flex flex-wrap items-center gap-2">
              {data.configured && !linked && (
                <Button type="button" disabled={busy} onClick={() => connect.mutate()}>
                  {data.status === "token_expired"
                    ? "Reconectar Google Agenda"
                    : "Conectar Google Agenda"}
                </Button>
              )}
              {!linked && data.authorizing && connect.data && (
                <a
                  className="rounded-md p-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                  href={connect.data.authorizationUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Autorizar no Google
                </a>
              )}
              {data.configured && linked && data.binding?.calendarId && (
                <Button
                  variant="secondary"
                  type="button"
                  disabled={busy || data.syncing}
                  onClick={() => sync.mutate(newId())}
                >
                  Sincronizar agora
                </Button>
              )}
              {(linked || data.authorizing || data.status === "token_expired") && (
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => disconnect.mutate()}
                >
                  {data.authorizing && !data.binding
                    ? "Cancelar autorização"
                    : "Desconectar Google Agenda"}
                </Button>
              )}
            </div>
          )}
        </div>
      )}
      <ErrorNotice
        error={error}
        message="Não foi possível concluir a operação com o Google Agenda."
        onRetry={calendar.error ? () => void calendar.refetch() : undefined}
        className="mt-2"
      />
    </Panel>
  );
}

function CalendarSettings({
  data,
  disabled,
}: {
  data: GoogleCalendarIntegration;
  disabled: boolean;
}) {
  const client = useQueryClient();
  const [calendarId, setCalendarId] = useState(data.binding?.calendarId ?? "");
  const [direction, setDirection] = useState<GoogleCalendarDirection>(
    data.binding?.direction ?? "pull_busy_blocks",
  );
  const calendars = useQuery({
    queryKey: workspaceKey("calendar", "choices"),
    queryFn: workspaceApi.listCalendars,
  });
  const available = (calendars.data ?? []).filter(
    (entry) => direction === "pull_busy_blocks" || entry.writable,
  );
  const selected = available.find((entry) => entry.id === calendarId);
  const save = useMutation({
    mutationFn: workspaceApi.saveCalendar,
    onSuccess: () => client.invalidateQueries({ queryKey: workspaceKey("calendar") }),
  });
  const canSave =
    !!selected &&
    !disabled &&
    !save.isPending &&
    (calendarId !== data.binding?.calendarId || direction !== data.binding?.direction);
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) save.mutate({ calendarId, direction, syncBusyBlocksOnly: true });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Direção da sincronização">
          <Select
            value={direction}
            onChange={(event) =>
              setDirection(
                Schema.decodeUnknownSync(googleCalendarDirectionSchema)(event.target.value),
              )
            }
          >
            {googleCalendarDirections.map((value) => (
              <option key={value} value={value}>
                {googleCalendarDirectionLabels[value]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Calendário">
          <Select
            value={selected?.id ?? ""}
            disabled={calendars.isPending}
            onChange={(event) => setCalendarId(event.target.value)}
          >
            <option value="">Selecione um calendário</option>
            {available.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
                {entry.primary ? " (principal)" : ""}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Button type="submit" className="justify-self-start" disabled={!canSave}>
        Salvar calendário
      </Button>
      {(calendars.error ?? save.error) && (
        <p role="alert" className="text-sm text-clinical-danger">
          {(calendars.error ?? save.error)?.message}
        </p>
      )}
    </form>
  );
}
