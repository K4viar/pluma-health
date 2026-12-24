import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import {
  encodeConnectLink,
  parseSavedRoutes,
  probeConnectRoutes,
  type RouteOrderPreference,
  type RouteProbeResult,
} from "@pluma/client-runtime/connection";
import {
  notificationPreferencesSchema,
  trashItemSummarySchema,
  type NotificationPreferences,
} from "@pluma/contracts/clinical/workspace-ops";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { copyText } from "../../clipboard";
import type { ScreenProps } from "../../navigation";
import { platform, useSavedRoutesRaw, type Hub } from "../../hub";
import { Action, ActionRow, Badge, EmptyState, Field, Message, Section, SwitchRow } from "../../ui";
import { View } from "react-native";
import { Load, Row, Save, dateTime } from "../controls";
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const preferences = Schema.Struct({ preferences: notificationPreferencesSchema });
const trash = Schema.Struct({ items: Schema.Array(trashItemSummarySchema) });
export function Trash({ hub, user }: ScreenProps) {
  const query = useQuery({ queryKey: ["trash"], queryFn: () => hub.request("/api/trash", trash) });
  return (
    <Section title="Lixeira">
      <Load query={query}>
        {(r) =>
          r.items.length ? (
            r.items.map((t) => (
              <Section key={t.entityType + t.entityId} title={t.title}>
                <Message>
                  {t.subtitle} · {dateTime(t.deletedAt)} · {t.deletedByName}
                </Message>
                <Message>{t.reason}</Message>
                {roleHasPermission(user.role, "clinical:write") && (
                  <Save
                    label="Restaurar item"
                    confirm={"Restaurar “" + t.title + "”?"}
                    run={() =>
                      hub.request("/api/trash/restore", ok, {
                        method: "POST",
                        body: { entityId: t.entityId, entityType: t.entityType },
                      })
                    }
                  />
                )}
              </Section>
            ))
          ) : (
            <EmptyState title="A lixeira está vazia">
              Itens excluídos aparecerão aqui para restauração.
            </EmptyState>
          )
        }
      </Load>
    </Section>
  );
}
function PreferenceForm({
  hub,
  p,
  write,
}: {
  hub: Hub;
  p: NotificationPreferences;
  write: boolean;
}) {
  const {
    browserEnabled,
    bellSoundEnabled,
    dailySummaryEnabled,
    dailySummaryTime,
    rules,
    deadlines,
  } = p;
  const [form, setForm] = useState({
    browserEnabled,
    bellSoundEnabled,
    dailySummaryEnabled,
    dailySummaryTime,
    rules,
    deadlines,
  });
  return (
    <Section title="Preferências de notificação">
      {(
        [
          ["browserEnabled", "Notificações no navegador (web)"],
          ["bellSoundEnabled", "Som de avisos"],
          ["dailySummaryEnabled", "Resumo diário"],
        ] as const
      ).map(([k, label]) => (
        <SwitchRow
          key={k}
          disabled={!write}
          label={label}
          value={form[k]}
          onValueChange={(value) => setForm({ ...form, [k]: value })}
        />
      ))}
      <Field
        label="Horário do resumo (HH:MM)"
        value={form.dailySummaryTime}
        onChangeText={(v) => setForm({ ...form, dailySummaryTime: v })}
        editable={write}
      />
      {(
        [
          ["encounter", "Atendimento"],
          ["schedule", "Agenda"],
          ["clinical", "Clínico"],
          ["administration", "Administração"],
          ["audit", "Auditoria"],
        ] as const
      ).map(([k, title]) => (
        <Section key={k} title={title}>
          {(
            [
              ["onReceive", "Ao receber"],
              ["open15m", "Aberta há 15 minutos"],
              ["open1h", "Aberta há uma hora"],
            ] as const
          ).map(([t, label]) => (
            <SwitchRow
              key={t}
              disabled={!write}
              label={label}
              value={form.rules[k][t]}
              onValueChange={(value) =>
                setForm({
                  ...form,
                  rules: { ...form.rules, [k]: { ...form.rules[k], [t]: value } },
                })
              }
            />
          ))}
        </Section>
      ))}
      {(
        [
          ["halfway", "Metade do prazo"],
          ["quarterRemaining", "Faltando 1/4 do prazo"],
          ["onDue", "Ao vencer"],
        ] as const
      ).map(([k, label]) => (
        <SwitchRow
          key={k}
          disabled={!write}
          label={label}
          value={form.deadlines[k]}
          onValueChange={(value) =>
            setForm({ ...form, deadlines: { ...form.deadlines, [k]: value } })
          }
        />
      ))}
      {write && (
        <Save
          label="Salvar preferências"
          successLabel="Preferências salvas"
          run={() =>
            hub.request("/api/notifications/preferences", preferences, {
              method: "PUT",
              body: form,
            })
          }
        />
      )}
    </Section>
  );
}
export function Preferences({ hub, user }: ScreenProps) {
  const q = useQuery({
    queryKey: ["notification-preferences"],
    queryFn: () => hub.request("/api/notifications/preferences", preferences),
  });
  return (
    <Load query={q}>
      {(r) => (
        <PreferenceForm
          hub={hub}
          p={r.preferences}
          write={roleHasPermission(user.role, "clinical:write")}
        />
      )}
    </Load>
  );
}
const routePreferenceLabels: ReadonlyArray<readonly [RouteOrderPreference, string]> = [
  ["auto", "Automático"],
  ["tailscale-first", "Tailscale"],
  ["lan-first", "LAN"],
];

function savedRouteTitle(route: { label?: string | undefined; provider: string }) {
  if (route.label?.trim()) return route.label.trim();
  if (route.provider === "tailscale") return "Tailscale HTTPS";
  if (route.provider === "lan") return "Rede local (HTTPS)";
  return "Endereço HTTPS";
}

export function Pairing({ hub }: ScreenProps) {
  const q = useQuery({ queryKey: ["pairing"], queryFn: hub.pairing.listPairingTokens });
  const [label, setLabel] = useState(""),
    [token, setToken] = useState(""),
    [connectLink, setConnectLink] = useState(""),
    [ttl, setTtl] = useState("10"),
    [preference, setPreference] = useState<RouteOrderPreference>(() => {
      const saved = platform.getRoutePreference?.();
      return saved === "lan-first" || saved === "tailscale-first" ? saved : "auto";
    }),
    [probeResults, setProbeResults] = useState<RouteProbeResult[]>([]);
  const savedRoutesRaw = useSavedRoutesRaw();
  const savedRoutes = parseSavedRoutes(savedRoutesRaw);
  const copy = useMutation({ mutationFn: copyText });
  const probe = useMutation({
    mutationFn: () =>
      probeConnectRoutes(
        savedRoutes.length
          ? savedRoutes
          : [{ url: hub.origin, provider: "manual", label: "Servidor atual" }],
        { fetch, requireHttps: true, preference, probeAll: true },
      ),
    onSuccess: (result) => setProbeResults(result.results),
  });
  return (
    <>
      <Section
        title="Rotas salvas (failover Tailscale / LAN)"
        description="O aplicativo testa as rotas nesta ordem quando a conexão atual cair."
        icon="link-2"
      >
        <ActionRow>
          {routePreferenceLabels.map(([id, text]) => (
            <Action
              key={id}
              size="sm"
              variant={preference === id ? "primary" : "secondary"}
              label={text}
              onPress={() => {
                setPreference(id);
                platform.setRoutePreference?.(id);
              }}
            />
          ))}
        </ActionRow>
        {(savedRoutes.length
          ? savedRoutes
          : [{ url: hub.origin, provider: "manual" as const, label: "Servidor atual" }]
        ).map((route, index, all) => {
          const result = probeResults.find((item) => item.route.url === route.url);
          return (
            <Row
              key={route.url}
              title={savedRouteTitle(route)}
              detail={route.url}
              badge={
                result ? (
                  <Badge tone={result.reachable ? "green" : "red"}>
                    {result.reachable ? `${result.latencyMs ?? 1} ms` : "Offline"}
                  </Badge>
                ) : route.url === hub.origin ? (
                  <Badge tone="blue">Ativa</Badge>
                ) : undefined
              }
              last={index === all.length - 1}
            />
          );
        })}
        <Action
          size="sm"
          variant="secondary"
          label="Testar rotas salvas"
          loading={probe.isPending}
          activity="ping"
          onPress={() => probe.mutate()}
        />
        {probe.error ? <Message error>{probe.error.message}</Message> : null}
      </Section>

      <Section title="Parear novo dispositivo" icon="key-round">
        <Field label="Nome do dispositivo" value={label} onChangeText={setLabel} />
        <Field
          label="Validade em minutos (1 a 60)"
          value={ttl}
          keyboardType="number-pad"
          onChangeText={setTtl}
        />
        <Save
          label="Gerar link e código de conexão"
          disabled={+ttl < 1 || +ttl > 60 || !Number.isInteger(+ttl)}
          run={() =>
            hub.pairing.createPairingToken({ ...(label ? { label } : {}), ttlMinutes: +ttl })
          }
          done={(r) => {
            setToken(r.token);
            const routes = r.connectRoutes?.length
              ? r.connectRoutes
              : [{ url: hub.origin, provider: "manual" as const }];
            try {
              setConnectLink(
                encodeConnectLink(
                  { token: r.token, endpoints: routes, label: "Pluma Health" },
                  preference,
                ),
              );
            } catch {
              setConnectLink("");
            }
          }}
        />
        <View style={{ minHeight: 54, gap: 8 }}>
          {!!token && (
            <>
              {connectLink ? <Message>{connectLink}</Message> : null}
              <Message muted>{`Token: ${token}`}</Message>
              <ActionRow>
                {connectLink ? (
                  <Action
                    size="sm"
                    label={
                      copy.isPending
                        ? "Copiando…"
                        : copy.isSuccess
                          ? "Copiado"
                          : "Copiar link de conexão"
                    }
                    loading={copy.isPending}
                    onPress={() => copy.mutate(connectLink)}
                  />
                ) : null}
                <Action
                  size="sm"
                  variant="secondary"
                  label="Ocultar"
                  onPress={() => {
                    setToken("");
                    setConnectLink("");
                  }}
                />
              </ActionRow>
            </>
          )}
        </View>
        <Load query={q}>
          {(r) =>
            r.pairingTokens.length ? (
              r.pairingTokens.map((t) => (
                <Section key={t.id}>
                  <Row
                    title={t.deviceName ?? t.label ?? "Dispositivo"}
                    detail={"Final " + t.tokenLastFour + " · expira em " + dateTime(t.expiresAt)}
                  />
                  {t.revokedAt || t.consumedAt ? (
                    <Message>{t.revokedAt ? "Revogado" : "Conectado"}</Message>
                  ) : (
                    <Save
                      label="Revogar pareamento"
                      confirm="Revogar este código?"
                      run={() => hub.pairing.revokePairingToken(t.id)}
                    />
                  )}
                </Section>
              ))
            ) : (
              <EmptyState title="Nenhum código cadastrado">
                Gere um link acima para parear um dispositivo.
              </EmptyState>
            )
          }
        </Load>
      </Section>
    </>
  );
}
