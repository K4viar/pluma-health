import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  pendingItemSchema,
  notificationAlertSchema,
  type PendingItem,
} from "@pluma/contracts/clinical/workspace-ops";
import type { ScreenProps } from "../navigation";
import { useTheme } from "../theme";
import {
  Action,
  ActionRow,
  Badge,
  EmptyState,
  Dialog,
  SelectField,
  Field,
  Message,
  Screen,
  SearchField,
  Section,
  type BadgeTone,
} from "../ui";
import { Choices, Load, Save, dateTime, useSubmittedSearch } from "./controls";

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
const priorityTone: Record<PendingItem["priority"], BadgeTone> = {
  low: "slate",
  medium: "amber",
  high: "red",
};
const notifications = Schema.Struct({ alerts: Schema.Array(notificationAlertSchema) });
const alertResult = Schema.Struct({ alert: notificationAlertSchema });

const auditTypeLabels: Readonly<Partial<Record<string, string>>> = {
  "auth.login": "Entrada no sistema",
  "auth.logout": "Saída do sistema",
  "auth.passwordChanged": "Senha alterada",
  "SessionStarted.v1": "Sessão iniciada",
  "SessionRevoked.v1": "Sessão revogada",
  "AuthenticationFailed.v1": "Falha de autenticação",
  "DeltaImported.v1": "Alterações de outro dispositivo importadas",
  "VaultInitialized.v1": "Cofre inicializado",
  "VaultUnlocked.v1": "Cofre desbloqueado",
  "VaultLocked.v1": "Cofre bloqueado",
  "PatientRegistered.v1": "Paciente cadastrado",
  "PatientDemographicsCorrected.v1": "Cadastro do paciente corrigido",
  "PatientSearchPerformed.v1": "Busca de pacientes realizada",
  "PatientChartExported.v1": "Prontuário exportado",
  "AppointmentScheduled.v1": "Horário agendado",
  "AppointmentUpdated.v1": "Agendamento atualizado",
  "ConsultationStarted.v1": "Atendimento iniciado",
  "ConsultationUpdated.v1": "Atendimento atualizado",
  "ConsultationCompleted.v1": "Atendimento concluído",
  "ConsultationReopened.v1": "Atendimento reaberto",
  "ClinicalSummaryUpdated.v1": "Resumo clínico atualizado",
  "VitalSignsRecorded.v1": "Sinais vitais registrados",
  "LabResultRecorded.v1": "Resultado laboratorial registrado",
  "LabResultCorrected.v1": "Resultado laboratorial corrigido",
  "AcceptedScoreFact.v1": "Escore clínico aceito",
  "PatientSafetyEntryAdded.v1": "Alerta de segurança adicionado",
  "PatientSafetyEntryUpdated.v1": "Alerta de segurança atualizado",
  "PrescriptionCreated.v1": "Receita emitida",
  "PrescriptionUpdated.v1": "Receita atualizada",
  "ExamRequestCreated.v1": "Solicitação de exame emitida",
  "MedicalCertificateCreated.v1": "Atestado emitido",
  "SettingsUpdated.v1": "Configurações atualizadas",
  "ClinicianAiSettingsUpdated.v1": "Configurações de IA atualizadas",
  "BackupPolicyChanged.v1": "Política de backup alterada",
  "RestoreCompleted.v1": "Restauração concluída",
};

const entityTypeLabels: Readonly<Partial<Record<string, string>>> = {
  user: "Usuário",
  patient: "Paciente",
  consultation: "Atendimento",
  appointment: "Agendamento",
  prescription: "Receita",
  examRequest: "Exames",
  medicalCertificate: "Atestado",
  clinicalSummary: "Resumo clínico",
  vitalSigns: "Sinais vitais",
  labResult: "Laboratório",
  patientSafetyEntry: "Segurança",
  pendingItem: "Pendência",
  notificationAlert: "Notificação",
  settings: "Configurações",
  session: "Sessão",
  vault: "Cofre",
};

export function Pending({ hub, user, open }: ScreenProps) {
  const { colors } = useTheme();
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
    queryFn: () =>
      hub.request(
        "/api/pending-items?" + new URLSearchParams({ scope, status, search: search.search }),
        pendingList,
      ),
  });
  return (
    <Screen
      title="Pendências"
      subtitle="Tarefas clínicas, administrativas e de acompanhamento."
      icon="list-todo"
      action={
        canWrite ? (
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
              placeholder="Buscar por tipo, paciente ou motivo…"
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
          <Field label="Descrição" multiline value={description} onChangeText={setDescription} />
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
        {({ items }) =>
          items.length ? (
            <View style={styles.list}>
              {items.map((item) => (
                <Section key={item.id}>
                  <View style={styles.badgeRow}>
                    <Badge tone={priorityTone[item.priority]}>
                      {priorities.find(([v]) => v === item.priority)?.[1] ?? item.priority}
                    </Badge>
                    <Badge tone="slate">
                      {areas.find(([v]) => v === item.area)?.[1] ?? item.area}
                    </Badge>
                    {item.status === "done" ? <Badge tone="green">Concluída</Badge> : null}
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
                          if (item.patientId) open({ name: "chart", patientId: item.patientId });
                        }}
                      />
                    ) : null}
                    {canWrite ? (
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
                          label="Lixeira"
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
          )
        }
      </Load>
    </Screen>
  );
}

export function Audit({ hub, user }: ScreenProps) {
  const { colors } = useTheme();
  const allowed = roleHasPermission(user.role, "audit:read");
  const list = useQuery({
    queryKey: ["audit"],
    queryFn: () => hub.settings.listAuditEvents(),
    enabled: allowed,
  });
  return (
    <Screen
      title="Auditoria"
      subtitle="Registro operacional das ações principais no prontuário local."
      icon="file-clock"
    >
      {allowed ? (
        <Load query={list}>
          {({ auditEvents }) => (
            <Section
              title="Eventos recentes"
              description={`Últimos ${auditEvents.length} registros encadeados`}
              icon="file-clock"
            >
              {!auditEvents.length ? (
                <EmptyState icon="file-clock" title="Nenhum evento registrado">
                  Os eventos de segurança e acesso aparecerão aqui.
                </EmptyState>
              ) : (
                <View style={styles.auditList}>
                  {auditEvents.map((e, index) => (
                    <View
                      key={e.id}
                      style={[
                        styles.auditRow,
                        index < auditEvents.length - 1 && {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: colors.border,
                        },
                      ]}
                    >
                      <View style={styles.auditTop}>
                        <Text style={[styles.auditTitle, { color: colors.text }]}>
                          {auditTypeLabels[e.type] ?? e.type}
                        </Text>
                        <Text style={[styles.auditTime, { color: colors.muted }]}>
                          {dateTime(e.createdAt)}
                        </Text>
                      </View>
                      <View style={styles.badgeRow}>
                        <Badge tone="slate">{entityTypeLabels[e.entityType] ?? e.entityType}</Badge>
                        <Text
                          numberOfLines={1}
                          style={[styles.auditEntityId, { color: colors.muted }]}
                        >
                          {e.entityId}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              )}
            </Section>
          )}
        </Load>
      ) : (
        <EmptyState icon="shield" title="Acesso restrito à administração">
          Seu perfil não possui permissão para consultar o histórico de auditoria.
        </EmptyState>
      )}
    </Screen>
  );
}

export function Alerts({ hub }: Pick<ScreenProps, "hub">) {
  const { colors } = useTheme();
  const list = useQuery({
    queryKey: ["notifications"],
    queryFn: () => hub.request("/api/notifications", notifications),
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
                  label="Marcar todos"
                  run={() => hub.request("/api/notifications/read-all", ok, { method: "POST" })}
                />
              ) : undefined
            }
          >
            {!alerts.length ? (
              <EmptyState icon="bell" title="Nenhum aviso no momento">
                Você será notificado sobre pendências, agenda e alertas da clínica.
              </EmptyState>
            ) : (
              <View style={styles.list}>
                {alerts.map((a) => {
                  const unread = !a.readAt;
                  return (
                    <View
                      key={a.id}
                      style={[
                        styles.alertCard,
                        {
                          backgroundColor: unread ? colors.primaryTintSubtle : colors.surfaceSubtle,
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
                      {unread ? (
                        <ActionRow>
                          <Save
                            size="sm"
                            variant="secondary"
                            icon="check"
                            label="Marcar como lido"
                            run={() =>
                              hub.request("/api/notifications/" + a.id + "/read", alertResult, {
                                method: "POST",
                              })
                            }
                          />
                        </ActionRow>
                      ) : null}
                    </View>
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
  auditList: { gap: 2 },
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
