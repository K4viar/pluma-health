import { roleHasPermission } from "@pluma/contracts/permissions";
import { Switch } from "@pluma/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { getErrorMessage } from "@pluma/shared/errors";
import { Button, Field, Input, Panel, SectionHeader } from "../../components/ui/primitives";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { getSession, queryKeys } from "../../lib/api";
import {
  workspaceApi,
  workspaceKey,
  type NotificationPreferenceInput,
} from "../../lib/api/workspace-ops";
import { testAlertChime } from "../notifications/alert-chime";

const categories = [
  ["encounter", "Atendimento", "Consultas e registros do atendimento"],
  ["schedule", "Agenda", "Agendamentos, faltas e alterações de horário"],
  ["clinical", "Clínico", "Pendências e avisos clínicos"],
  ["administration", "Administração", "Equipe, backups e operação da clínica"],
  ["audit", "Auditoria", "Acessos e eventos de segurança"],
] as const;
const times = [
  ["onReceive", "Ao receber"],
  ["open15m", "Pendente há 15 min"],
  ["open1h", "Pendente há 1 h"],
] as const;
const deadlines = [
  ["halfway", "Na metade do prazo"],
  ["quarterRemaining", "Faltando 1/4"],
  ["onDue", "Ao vencer"],
] as const;

export function NotificationsSettingsSection() {
  const session = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  const canWrite = roleHasPermission(session.data?.user?.role ?? "viewer", "clinical:write");
  const preferences = useQuery({
    queryKey: workspaceKey("notification-preferences"),
    queryFn: workspaceApi.getPreferences,
  });
  return (
    <Panel>
      <SectionHeader title="Notificações" />
      <ErrorNotice
        error={preferences.error}
        message="Não foi possível carregar as preferências de notificação."
        onRetry={() => void preferences.refetch()}
      />
      {preferences.isPending && <RowsSkeleton label="Carregando preferências" rows={4} />}
      {preferences.data && (
        <NotificationForm initial={preferences.data.preferences} canWrite={canWrite} />
      )}
    </Panel>
  );
}

function NotificationForm({
  initial,
  canWrite,
}: {
  initial: NotificationPreferenceInput;
  canWrite: boolean;
}) {
  const {
    browserEnabled,
    bellSoundEnabled,
    dailySummaryEnabled,
    dailySummaryTime,
    rules,
    deadlines: initialDeadlines,
  } = initial;
  const [form, setForm] = useState<NotificationPreferenceInput>({
    browserEnabled,
    bellSoundEnabled,
    dailySummaryEnabled,
    dailySummaryTime,
    rules,
    deadlines: initialDeadlines,
  });
  const [browserPermission, setBrowserPermission] = useState(() =>
    typeof Notification === "undefined" ? "unavailable" : Notification.permission,
  );
  const [message, setMessage] = useState("");
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: workspaceApi.savePreferences,
    onSuccess: (data) => {
      client.setQueryData(workspaceKey("notification-preferences"), data);
      setMessage("Preferências salvas.");
    },
  });
  const disabled = !canWrite || save.isPending;
  const change = (patch: Partial<NotificationPreferenceInput>) => {
    setMessage("");
    setForm((previous) => ({ ...previous, ...patch }));
  };
  return (
    <form
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate(form);
      }}
    >
      <fieldset disabled={disabled} className="grid gap-4">
        <div className="grid gap-2 rounded-xl border border-clinical-border p-4">
          <h3 className="font-semibold">Neste navegador</h3>
          <p className="text-sm text-clinical-muted">
            {browserPermission === "denied"
              ? "Permissão bloqueada nas configurações do navegador."
              : browserPermission === "unavailable"
                ? "Notificações indisponíveis neste navegador."
                : browserPermission === "granted"
                  ? "Permissão concedida."
                  : "Ative a permissão para receber avisos fora da aba do Pluma Health."}
          </p>
          {browserPermission === "granted" ? (
            <Switch
              label="Avisos do navegador"
              checked={form.browserEnabled}
              onChange={(value) => change({ browserEnabled: value })}
              disabled={disabled}
            />
          ) : (
            <Button
              type="button"
              variant="secondary"
              className="justify-self-start"
              disabled={disabled || browserPermission !== "default"}
              onClick={async () => {
                try {
                  const permission = await Notification.requestPermission();
                  setBrowserPermission(permission);
                  if (permission === "granted") change({ browserEnabled: true });
                } catch (error) {
                  setMessage(getErrorMessage(error));
                }
              }}
            >
              Ativar neste navegador
            </Button>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Switch
              label="Som do sino"
              checked={form.bellSoundEnabled}
              onChange={(value) => change({ bellSoundEnabled: value })}
              disabled={disabled}
            />
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                void testAlertChime().catch((error) => setMessage(getErrorMessage(error)));
              }}
            >
              Testar som
            </Button>
          </div>
        </div>
        <div className="overflow-x-auto rounded-xl border border-clinical-border p-4">
          <h3 className="mb-3 font-semibold">Categorias</h3>
          <table className="w-full min-w-80 text-sm">
            <thead>
              <tr className="border-b border-clinical-border text-clinical-muted">
                <th scope="col" className="py-2 text-left">
                  Categoria
                </th>
                {times.map(([key, label]) => (
                  <th key={key} scope="col" className="px-2">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-clinical-border">
              {categories.map(([category, label, description]) => (
                <tr key={category}>
                  <th scope="row" className="py-2 text-left font-medium">
                    {label}
                    <span className="block text-xs font-normal text-clinical-muted">
                      {description}
                    </span>
                  </th>
                  {times.map(([timing, timingLabel]) => (
                    <td key={timing} className="text-center">
                      <input
                        aria-label={`${label}: ${timingLabel}`}
                        type="checkbox"
                        className="size-4 accent-clinical-primary"
                        checked={form.rules[category][timing]}
                        onChange={(event) =>
                          change({
                            rules: {
                              ...form.rules,
                              [category]: {
                                ...form.rules[category],
                                [timing]: event.target.checked,
                              },
                            },
                          })
                        }
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid gap-1 rounded-xl border border-clinical-border p-4">
          <h3 className="font-semibold">Prazos</h3>
          {deadlines.map(([key, label]) => (
            <Switch
              key={key}
              label={label}
              checked={form.deadlines[key]}
              disabled={disabled}
              onChange={(value) => change({ deadlines: { ...form.deadlines, [key]: value } })}
            />
          ))}
        </div>
        <div className="grid gap-2 rounded-xl border border-clinical-border p-4 sm:grid-cols-2">
          <Switch
            label="Resumo diário"
            checked={form.dailySummaryEnabled}
            disabled={disabled}
            onChange={(value) => change({ dailySummaryEnabled: value })}
          />
          <Field label="Horário">
            <Input
              type="time"
              lang="pt-BR"
              required
              disabled={!form.dailySummaryEnabled}
              value={form.dailySummaryTime}
              onChange={(event) => change({ dailySummaryTime: event.target.value })}
            />
          </Field>
        </div>
      </fieldset>
      <ErrorNotice
        error={save.error}
        message="Não foi possível salvar as preferências de notificação."
      />
      {message && <output className="block text-sm">{message}</output>}
      {canWrite && (
        <Button type="submit" className="justify-self-start" disabled={save.isPending}>
          Salvar preferências
        </Button>
      )}
    </form>
  );
}
