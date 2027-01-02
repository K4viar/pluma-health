import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Schema } from "effect";
import { auditEntityTypeSchema, type AuditEntityType } from "@pluma/contracts/audit";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { auditTypeLabel } from "@pluma/shared/audit-labels";
import {
  pendingItemSchema,
  notificationAlertSchema,
  type PendingItem,
} from "@pluma/contracts/clinical/workspace-ops";
import type { ScreenProps } from "../navigation";
import { useDisplayClock } from "../display-clock";
import { savePatientFile } from "../patient-files";
import { useTheme } from "../theme";
import {
  Action,
  ActionRow,
  Badge,
  EmptyState,
  Dialog,
  SelectField,
  Field,
  ListScreen,
  Message,
  Screen,
  SearchField,
  Section,
  SwitchRow,
} from "../ui";
import { Choices, Load, Save, dateTime, useSubmittedSearch } from "./controls";
import { ReturnRequestsSection } from "./patients/return-requests";

const pendingList = Schema.Struct({ items: Schema.Array(pendingItemSchema) });
const itemResult = Schema.Struct({ item: pendingItemSchema });
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const areas = [
  ["clinical", "Clínica"],
  ["schedule", "Agenda"],
  ["documentation", "Documentação"],
  ["administrative", "Administração"],
] as const;
const priorities = [
  ["low", "Baixa"],
  ["medium", "Média"],
  ["high", "Alta"],
] as const;
const notifications = Schema.Struct({ alerts: Schema.Array(notificationAlertSchema) });
const alertResult = Schema.Struct({ alert: notificationAlertSchema });

const entityTypeLabels = {
  user: "Usuário",
  patient: "Paciente",
  consultation: "Atendimento",
  encounterDocument: "Documento do atendimento",
  letterhead: "Papel timbrado",
  documentTemplate: "Modelo de documento",
  savedPrompt: "Prompt salvo",
  assistantMemory: "Memória do assistente",
  knowledgeDocument: "Base de conhecimento",
  clinicalLibraryReview: "Revisão da biblioteca clínica",
  assistantThread: "Conversa do assistente",
  clinicService: "Serviço da clínica",
  clinicLocation: "Local de atendimento",
  scheduleAvailability: "Disponibilidade da agenda",
  scheduleBlock: "Bloqueio de agenda",
  holidayPreference: "Feriados da agenda",
  waitlistEntry: "Lista de espera",
  patientGroup: "Grupo de pacientes",
  patientExtended: "Cadastro estendido",
  appointment: "Agendamento",
  prescription: "Receita",
  examOrderItem: "Acompanhamento de exame",
  examRequest: "Solicitação de exame",
  documentDelivery: "Entrega documental",
  returnRequest: "Solicitação de retorno",
  patientDocument: "Documento do paciente",
  medicalCertificate: "Atestado",
  clinicalRevision: "Revisão clínica",
  pairingToken: "Token de pareamento",
  clinicalSummary: "Resumo clínico",
  vitalSigns: "Sinais vitais",
  labResult: "Resultado laboratorial",
  acceptedScore: "Escore clínico aceito",
  scribeGeneration: "Proposta do Scribe",
  scribeDecision: "Revisão de uso do Scribe",
  transcriptFinal: "Transcrição",
  patientSafetyEntry: "Segurança clínica",
  pendingItem: "Pendência",
  notificationAlert: "Notificação",
  notificationPreferences: "Preferências de notificação",
  apiKey: "Chave de API",
  mcpServer: "Servidor MCP",
  googleCalendarBinding: "Google Agenda",
  settings: "Configurações",
  session: "Sessão",
  vault: "Cofre",
  credential: "Credencial",
  verification: "Verificação",
  draft: "Rascunho",
} satisfies Record<AuditEntityType, string>;

const auditEntityOptions: ReadonlyArray<readonly [AuditEntityType | "", string]> = [
  ["", "Todos os tipos"],
  ...[...auditEntityTypeSchema.literals]
    .toSorted((a, b) => entityTypeLabels[a].localeCompare(entityTypeLabels[b], "pt-BR"))
    .map((key) => [key, entityTypeLabels[key]] as const),
];

const priorityRank: Record<PendingItem["priority"], number> = {
  high: 0,
  medium: 1,
  low: 2,
};

function comparePending(left: PendingItem, right: PendingItem, nowMs: number) {
  const leftOverdue =
    left.status === "open" && Boolean(left.dueAt && Date.parse(left.dueAt) < nowMs);
  const rightOverdue =
    right.status === "open" && Boolean(right.dueAt && Date.parse(right.dueAt) < nowMs);
  if (leftOverdue !== rightOverdue) return leftOverdue ? -1 : 1;
  if (priorityRank[left.priority] !== priorityRank[right.priority])
    return priorityRank[left.priority] - priorityRank[right.priority];
  if (left.dueAt && right.dueAt) return Date.parse(left.dueAt) - Date.parse(right.dueAt);
  if (left.dueAt !== right.dueAt) return left.dueAt ? -1 : 1;
  return Date.parse(right.createdAt) - Date.parse(left.createdAt);
}

export function Pending({
  hub,
  user,
  open,
  initialTab,
}: ScreenProps & { initialTab?: "pending" | "returns" }) {
  const { colors } = useTheme();
  const nowMs = useDisplayClock(30_000);
  const [section, setSection] = useState<"pending" | "returns">(initialTab ?? "pending");
  const [scope, setScope] = useState<"mine" | "area" | "all">("mine");
  const [status, setStatus] = useState<PendingItem["status"]>("open");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [area, setArea] = useState<PendingItem["area"]>("clinical");
  const [priority, setPriority] = useState<PendingItem["priority"]>("medium");
  const [creating, setCreating] = useState(false);
  const search = useSubmittedSearch();
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const list = useQuery({
    queryKey: ["pending", scope, status, search.search],
    enabled: section === "pending",
    queryFn: () =>
      hub.request(
        "/api/pending-items?" + new URLSearchParams({ scope, status, search: search.search }),
        pendingList,
      ),
  });
  return (
    <Screen
      title={section === "returns" ? "Retornos solicitados" : "Pendências"}
      hideTitle
      icon="list-todo"
      action={
        section === "pending" && canWrite ? (
          <Action
            size="sm"
            variant={creating ? "secondary" : "primary"}
            icon={creating ? "x" : "plus"}
            label="Nova pendência"
            onPress={() => setCreating(!creating)}
          />
        ) : undefined
      }
    >
      <Section>
        <Choices
          label="Fila"
          variant="segmented"
          values={[
            ["pending", "Pendências"],
            ["returns", "Retornos"],
          ]}
          value={section}
          change={setSection}
        />
      </Section>
      {section === "returns" ? (
        <ReturnRequestsSection hub={hub} open={open} canWrite={canWrite} />
      ) : (
        <>
          <Section>
            <Choices
              label="Responsável"
              variant="segmented"
              values={[
                ["mine", "Minhas"],
                ["area", "Minha área"],
                ["all", "Todas"],
              ]}
              value={scope}
              change={setScope}
            />
            <View style={styles.searchRow}>
              <View style={styles.searchFlex}>
                <SearchField
                  label="Buscar pendência"
                  placeholder="Buscar…"
                  value={search.text}
                  onChangeText={search.setText}
                  onSubmitEditing={search.submit}
                />
              </View>
              <Action size="sm" variant="secondary" label="Buscar" onPress={search.submit} />
            </View>
            <Choices
              label="Estado"
              variant="segmented"
              values={[
                ["open", "Em aberto"],
                ["done", "Concluídas"],
              ]}
              value={status}
              change={setStatus}
            />
          </Section>

          {creating && canWrite ? (
            <Dialog title="Nova pendência" onClose={() => setCreating(false)}>
              <Field label="Título" value={title} onChangeText={setTitle} />
              <Field
                label="Descrição"
                multiline
                value={description}
                onChangeText={setDescription}
              />
              <SelectField label="Área" options={areas} value={area} onChange={setArea} />
              <View style={styles.choiceGroup}>
                <Message strong>Prioridade</Message>
                <Choices
                  label="Prioridade"
                  variant="segmented"
                  values={priorities}
                  value={priority}
                  change={setPriority}
                />
              </View>
              <Save
                icon="check"
                label="Criar pendência"
                disabled={!title.trim()}
                run={() =>
                  hub.request("/api/pending-items", itemResult, {
                    method: "POST",
                    body: { title, description, area, priority, assigneeUserId: user.id },
                  })
                }
                done={() => {
                  setTitle("");
                  setDescription("");
                  setCreating(false);
                }}
              />
              <Action secondary label="Cancelar" onPress={() => setCreating(false)} />
            </Dialog>
          ) : null}

          <Load query={list}>
            {({ items }) => {
              const ordered = items.toSorted((left, right) => comparePending(left, right, nowMs));
              return ordered.length ? (
                <View style={styles.list}>
                  {ordered.map((item) => (
                    <Section key={item.id}>
                      <View style={styles.badgeRow}>
                        <Text style={[styles.metaText, { color: colors.muted }]}>
                          {areas.find(([v]) => v === item.area)?.[1] ?? item.area}
                          {item.priority === "high" && item.status === "open"
                            ? ""
                            : ` · Prioridade ${(
                                priorities.find(([v]) => v === item.priority)?.[1] ?? item.priority
                              ).toLocaleLowerCase("pt-BR")}`}
                          {item.status === "done" ? " · Concluída" : ""}
                        </Text>
                        {item.priority === "high" && item.status === "open" ? (
                          <Badge tone="red">Prioridade alta</Badge>
                        ) : null}
                        {item.status === "open" && item.dueAt && Date.parse(item.dueAt) < nowMs ? (
                          <Badge tone="amber">Atrasada</Badge>
                        ) : null}
                      </View>
                      <Text style={[styles.itemTitle, { color: colors.text }]}>{item.title}</Text>
                      {item.description ? <Message muted>{item.description}</Message> : null}
                      {item.dueAt ? (
                        <Text style={[styles.metaText, { color: colors.muted }]}>
                          Prazo: {dateTime(item.dueAt)}
                        </Text>
                      ) : null}
                      <ActionRow>
                        {item.patientId ? (
                          <Action
                            size="sm"
                            variant="soft"
                            icon="users"
                            label="Abrir prontuário"
                            onPress={() => {
                              if (item.patientId)
                                open({ name: "chart", patientId: item.patientId });
                            }}
                          />
                        ) : null}
                        {canWrite && !item.origin ? (
                          <>
                            <Save
                              size="sm"
                              variant="secondary"
                              icon={item.status === "open" ? "check" : "rotate-ccw"}
                              label={item.status === "open" ? "Concluir" : "Reabrir"}
                              run={() =>
                                hub.request("/api/pending-items/" + item.id, itemResult, {
                                  method: "PATCH",
                                  body: { status: item.status === "open" ? "done" : "open" },
                                })
                              }
                            />
                            <Save
                              size="sm"
                              variant="danger"
                              icon="trash-2"
                              label="Excluir pendência"
                              confirm={item.title}
                              run={() =>
                                hub.request("/api/pending-items/" + item.id, ok, {
                                  method: "DELETE",
                                  body: { reason: "Exclusão confirmada pelo profissional" },
                                })
                              }
                            />
                          </>
                        ) : null}
                      </ActionRow>
                    </Section>
                  ))}
                </View>
              ) : (
                <EmptyState icon="list-todo" title="Nenhuma pendência neste filtro">
                  Crie uma nova pendência ou altere o filtro de responsabilidade.
                </EmptyState>
              );
            }}
          </Load>
        </>
      )}
    </Screen>
  );
}

async function readAuditCsvError(response: Response): Promise<string> {
  try {
    const parsed: unknown = await response.json();
    if (
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof parsed.error === "string" &&
      parsed.error.trim()
    ) {
      return parsed.error;
    }
  } catch {
    // Keep localized fallback when response body is not JSON.
  }
  return "Não foi possível exportar a auditoria em CSV.";
}

export function Audit({ hub, user }: ScreenProps) {
  const { colors } = useTheme();
  const [expandedId, setExpandedId] = useState<string>();
  const term = useSubmittedSearch();
  const [entityType, setEntityType] = useState<AuditEntityType | "">("");
  const [periodDays, setPeriodDays] = useState<"0" | "1" | "7" | "30">("0");
  const [excludeReads, setExcludeReads] = useState(true);
  const [exportFeedback, setExportFeedback] = useState("");
  const allowed = roleHasPermission(user.role, "audit:read");

  const days = Number(periodDays);
  const from = (() => {
    if (!days) return undefined;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (days - 1));
    return start.toISOString();
  })();

  const filter = {
    ...(term.search ? { search: term.search } : {}),
    ...(entityType ? { entityType } : {}),
    ...(from ? { from } : {}),
    excludeReads,
  };

  const list = useInfiniteQuery({
    queryKey: ["audit", filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      hub.settings.listAuditEvents({
        ...filter,
        limit: 50,
        ...(pageParam ? { cursor: pageParam } : {}),
      }),
    getNextPageParam: (lastPage) =>
      lastPage.hasMore ? (lastPage.nextCursor ?? undefined) : undefined,
    enabled: allowed,
  });

  const snapshot = list.data?.pages[0]?.snapshot;

  const exportCsv = useMutation({
    mutationFn: async () => {
      setExportFeedback("");
      const epoch = hub.http.accessEpoch();
      const params = new URLSearchParams();
      if (filter.search) params.set("search", filter.search);
      if (filter.entityType) params.set("entityType", filter.entityType);
      if (filter.from) params.set("from", filter.from);
      if (snapshot) params.set("snapshot", snapshot);
      params.set("excludeReads", String(filter.excludeReads));
      const url = new URL(`/api/audit-events/export.csv?${params.toString()}`, hub.origin);
      const response = await hub.http.fetch(url, {
        method: "GET",
        headers: { Accept: "text/csv" },
      });
      if (!response.ok) {
        throw new Error(await readAuditCsvError(response));
      }
      const csv = await response.text();
      return savePatientFile(
        hub,
        { fileName: "auditoria.csv", mimeType: "text/csv", content: csv },
        epoch,
      );
    },
    onSuccess: (saved) => {
      setExportFeedback(
        saved
          ? "Arquivo auditoria.csv salvo no destino escolhido."
          : "Exportação cancelada. Nenhum arquivo foi salvo.",
      );
    },
  });

  const auditEvents = useMemo(
    () => list.data?.pages.flatMap((page) => page.auditEvents) ?? [],
    [list.data],
  );

  if (!allowed) {
    return (
      <Screen title="Auditoria" hideTitle icon="file-clock">
        <EmptyState icon="shield" title="Acesso restrito à administração">
          Seu perfil não possui permissão para consultar o histórico de auditoria.
        </EmptyState>
      </Screen>
    );
  }

  return (
    <ListScreen
      title="Auditoria"
      hideTitle
      icon="file-clock"
      header={
        <Section title="Filtros">
          <View style={styles.searchRow}>
            <View style={styles.searchFlex}>
              <SearchField
                label="Buscar eventos"
                placeholder="Buscar ação, registro ou ID…"
                value={term.text}
                onChangeText={term.setText}
                onSubmitEditing={term.submit}
              />
            </View>
            <Action size="sm" variant="secondary" label="Buscar" onPress={term.submit} />
          </View>
          <SelectField
            label="Tipo de registro"
            options={auditEntityOptions}
            value={entityType}
            onChange={setEntityType}
          />
          <Choices
            label="Período"
            variant="segmented"
            values={[
              ["0", "Todos"],
              ["1", "Hoje"],
              ["7", "7 dias"],
              ["30", "30 dias"],
            ]}
            value={periodDays}
            change={setPeriodDays}
          />
          <SwitchRow
            label="Apenas alterações (ocultar leituras e progresso)"
            value={excludeReads}
            onValueChange={setExcludeReads}
          />
          <ActionRow>
            <Action
              size="sm"
              variant="secondary"
              icon="send"
              label={exportCsv.isPending ? "Exportando…" : "Exportar CSV"}
              disabled={exportCsv.isPending || !auditEvents.length}
              onPress={() => exportCsv.mutate()}
            />
          </ActionRow>
          {exportCsv.error ? <Message error>{exportCsv.error.message}</Message> : null}
          {exportFeedback ? <Message muted>{exportFeedback}</Message> : null}
        </Section>
      }
      listTitle="Eventos recentes"
      listDescription={`${auditEvents.length} ${auditEvents.length === 1 ? "registro carregado" : "registros carregados"}`}
      listIcon="file-clock"
      data={auditEvents}
      extraData={expandedId}
      keyExtractor={(e) => e.id}
      initialNumToRender={14}
      maxToRenderPerBatch={12}
      renderItem={({ item: e, last }) => (
        <View
          style={[
            styles.auditRow,
            !last && {
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: colors.border,
            },
          ]}
        >
          <View style={styles.auditTop}>
            <Text style={[styles.auditTitle, { color: colors.text }]}>
              {auditTypeLabel(e.type)}
            </Text>
            <Text style={[styles.auditTime, { color: colors.muted }]}>{dateTime(e.createdAt)}</Text>
          </View>
          <View style={styles.badgeRow}>
            <Text style={[styles.metaText, { color: colors.muted }]}>
              {entityTypeLabels[e.entityType] ?? e.entityType}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                expandedId === e.id
                  ? "Ocultar identificador do registro"
                  : "Mostrar identificador do registro"
              }
              onPress={() => setExpandedId(expandedId === e.id ? undefined : e.id)}
            >
              <Text style={[styles.metaText, { color: colors.primary }]}>
                {expandedId === e.id ? "Ocultar ID" : "Ver ID"}
              </Text>
            </Pressable>
          </View>
          {expandedId === e.id ? (
            <Text style={[styles.auditEntityId, { color: colors.muted }]}>{e.entityId}</Text>
          ) : null}
        </View>
      )}
      listBody={
        list.isPending ? (
          <Message muted>Carregando auditoria…</Message>
        ) : list.isError ? (
          <>
            <Message error>{list.error.message}</Message>
            <Action
              size="sm"
              variant="secondary"
              label="Tentar novamente"
              onPress={() => void list.refetch()}
            />
          </>
        ) : (
          <EmptyState icon="file-clock" title="Nenhum evento registrado">
            Os eventos de segurança e acesso aparecerão aqui.
          </EmptyState>
        )
      }
      listFooter={
        list.isError || list.hasNextPage ? (
          <View style={{ gap: 8 }}>
            {list.isError ? (
              <>
                <Message error>{list.error.message}</Message>
                <Action
                  size="sm"
                  variant="secondary"
                  label="Recarregar auditoria"
                  onPress={() => void list.refetch()}
                />
              </>
            ) : null}
            {list.hasNextPage ? (
              <Action
                variant="secondary"
                label={list.isFetchingNextPage ? "Carregando…" : "Carregar mais"}
                disabled={list.isFetchingNextPage}
                onPress={() => void list.fetchNextPage()}
              />
            ) : null}
          </View>
        ) : undefined
      }
    />
  );
}

export function Alerts({ hub }: Pick<ScreenProps, "hub">) {
  const { colors } = useTheme();
  const list = useQuery({
    queryKey: ["notifications"],
    queryFn: () => hub.request("/api/notifications", notifications),
  });
  const cache = useQueryClient();
  const markRead = useMutation({
    mutationFn: (id: string) =>
      hub.request("/api/notifications/" + id + "/read", alertResult, { method: "POST" }),
    onSuccess: () => cache.invalidateQueries({ queryKey: ["notifications"] }),
  });
  return (
    <Load query={list}>
      {({ alerts }) => {
        const unreadCount = alerts.filter((a) => !a.readAt).length;
        return (
          <Section
            title={unreadCount ? `Avisos (${unreadCount} não lidos)` : "Avisos"}
            icon="bell"
            action={
              unreadCount > 0 ? (
                <Save
                  size="sm"
                  variant="soft"
                  icon="check"
                  label="Marcar todos como lidos"
                  run={() => hub.request("/api/notifications/read-all", ok, { method: "POST" })}
                />
              ) : undefined
            }
          >
            {markRead.error ? <Message error>{markRead.error.message}</Message> : null}
            {!alerts.length ? (
              <EmptyState icon="bell" title="Nenhum aviso no momento">
                Você será notificado sobre pendências, agenda e alertas da clínica.
              </EmptyState>
            ) : (
              <View style={styles.list}>
                {alerts.map((a) => {
                  const unread = !a.readAt;
                  return (
                    <Pressable
                      key={a.id}
                      accessibilityRole={unread ? "button" : undefined}
                      accessibilityLabel={
                        unread
                          ? a.title +
                            (a.body ? ". " + a.body : "") +
                            ". Toque para marcar como lido."
                          : undefined
                      }
                      accessibilityState={unread ? { disabled: markRead.isPending } : undefined}
                      disabled={!unread || markRead.isPending}
                      onPress={() => markRead.mutate(a.id)}
                      style={({ pressed }) => [
                        styles.alertCard,
                        {
                          backgroundColor: pressed
                            ? colors.surfaceSubtle
                            : unread
                              ? colors.primaryTintSubtle
                              : colors.surfaceSubtle,
                          borderColor: unread ? colors.primaryBorder : colors.border,
                        },
                      ]}
                    >
                      <View style={styles.alertHeader}>
                        {unread ? (
                          <View style={[styles.unreadDot, { backgroundColor: colors.primary }]} />
                        ) : null}
                        <Text style={[styles.itemTitle, { color: colors.text, flex: 1 }]}>
                          {a.title}
                        </Text>
                      </View>
                      {a.body ? <Message muted>{a.body}</Message> : null}
                    </Pressable>
                  );
                })}
              </View>
            )}
          </Section>
        );
      }}
    </Load>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchFlex: { flex: 1 },
  choiceGroup: { gap: 6 },
  list: { gap: 10 },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  itemTitle: { fontSize: 15, fontWeight: "600" },
  metaText: { fontSize: 12 },
  auditRow: { paddingVertical: 11, gap: 6 },
  auditTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  auditTitle: { fontSize: 14, fontWeight: "600", flex: 1 },
  auditTime: { fontSize: 11, fontVariant: ["tabular-nums"] },
  auditEntityId: { fontSize: 11, fontFamily: "monospace", flex: 1 },
  alertCard: { borderRadius: 12, borderWidth: 1, padding: 13, gap: 8 },
  alertHeader: { flexDirection: "row", alignItems: "center", gap: 8 },
  unreadDot: { width: 8, height: 8, borderRadius: 4 },
});
