import { settleAssistantDetail } from "@pluma/client-runtime/assistant";
import { useEffect, useRef, useState, type RefObject } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Schema } from "effect";
import {
  assistantThreadSchema,
  assistantSnapshotSchema,
  type AssistantSnapshot,
  type AssistantEffort,
  type AssistantQuickAction,
} from "@pluma/contracts/ai/assistant";
import { savedPromptSchema } from "@pluma/contracts/clinical/library";
import { consultationAllowsAi } from "@pluma/contracts/consultation";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useTheme } from "../theme";
import {
  Action,
  ActionRow,
  Badge,
  Banner,
  EmptyState,
  Field,
  IconButton,
  Screen,
  SearchField,
  Section,
} from "../ui";
import type { ScreenProps } from "../navigation";
import type { Hub } from "../hub";
import { keyedContent } from "../list-content";
import { Choices, Load, Row, Save, dateTime, useSubmittedSearch } from "./controls";

const threads = "/api/assistant/threads";
const listSchema = Schema.Array(assistantThreadSchema);
const promptList = Schema.Struct({ prompts: Schema.Array(savedPromptSchema) });
const trashed = Schema.Struct({ trashed: Schema.Boolean });
const cancelled = Schema.Struct({ cancelled: Schema.Boolean });
const quickActions = [
  ["general", "Geral"],
  ["clinical_support", "Apoio clínico"],
  ["medications", "Medicamentos"],
  ["guidance", "Orientações"],
  ["documents", "Documentos"],
  ["files_reports", "Laudos"],
] as const;

const citationLabels: Record<string, string> = {
  knowledge_base: "Base de conhecimento",
  medcalc: "MedCalc",
  chart: "Prontuário",
  transcript: "Transcrição",
};

interface AssistantRequest {
  baseThread: AssistantSnapshot;
  id: string;
  threadId: string;
  epoch: number | null;
  controller: AbortController;
  cancellation?: Promise<unknown>;
}

interface AssistantMessageInput {
  content: string;
  effort: AssistantEffort;
  quickAction: AssistantQuickAction;
  promptId: string | null;
}

interface LiveAssistantMessage {
  id: string;
  threadId: string;
  sent: string;
  response: string;
}

async function sendAssistantMessage(
  hub: Hub,
  request: AssistantRequest,
  body: AssistantMessageInput,
  controller: RefObject<AssistantRequest | null>,
  onDelta: (delta: string) => void,
) {
  try {
    return await hub.streamAssistantMessage(request.threadId, body, {
      signal: request.controller.signal,
      baseThread: request.baseThread,
      onDelta(delta) {
        if (controller.current === request && !request.controller.signal.aborted) onDelta(delta);
      },
    });
  } catch (error) {
    if (request.controller.signal.aborted) return null;
    throw error;
  } finally {
    await request.cancellation;
    if (controller.current === request) controller.current = null;
  }
}

async function cancelAssistantMessage(hub: Hub, request: AssistantRequest | null) {
  if (!request || request.cancellation) return request?.cancellation;
  const cancellation = hub.request(threads + "/" + request.threadId + "/cancel", cancelled, {
    method: "POST",
  });
  request.cancellation = cancellation.catch(() => undefined);
  try {
    request.controller.abort();
    return await cancellation;
  } finally {
    request.controller.abort();
  }
}

export function Assistant({
  hub,
  user,
  promptId,
  patientId,
  encounterId,
}: ScreenProps & { promptId?: string; patientId?: string; encounterId?: string }) {
  const { colors } = useTheme();
  const { height: windowHeight } = useWindowDimensions();
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<"active" | "trash">("active");
  const [question, setQuestion] = useState("");
  const [effort, setEffort] = useState<AssistantEffort>("low");
  const [action, setAction] = useState<AssistantQuickAction>("general");
  const [newTitle, setNewTitle] = useState("");
  const [manageOpen, setManageOpen] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [live, setLive] = useState<LiveAssistantMessage | null>(null);
  const [notice, setNotice] = useState("");
  const search = useSubmittedSearch();
  const cache = useQueryClient();
  const controller = useRef<AssistantRequest | null>(null);
  useEffect(() => () => controller.current?.controller.abort(), []);
  const canWrite = roleHasPermission(user.role, "clinical:write");
  const list = useQuery({
    queryKey: ["threads", mode, search.search],
    enabled: canWrite,
    queryFn: () =>
      hub.request(
        threads +
          "?" +
          new URLSearchParams({
            ...(search.search ? { search: search.search } : {}),
            ...(mode === "trash" ? { trashed: "true" } : {}),
          }),
        listSchema,
      ),
  });
  const prompt = useQuery({
    queryKey: ["prompts"],
    enabled: canWrite && Boolean(promptId),
    queryFn: () => hub.request("/api/library/prompts", promptList),
  });
  const saved = prompt.data?.prompts.find((p) => p.id === promptId);
  const thread = useQuery({
    queryKey: ["thread", selected],
    enabled: canWrite && selected !== null,
    queryFn: ({ signal }) =>
      hub.request(threads + "/" + selected + "?revision=1", assistantSnapshotSchema, { signal }),
  });
  const linkedId = thread.data?.consultationId;
  const linkedChoice = useQuery({
    queryKey: ["assistantEncounterChoice", hub.http.accessEpoch(), linkedId],
    enabled: canWrite && !!linkedId,
    queryFn: () => hub.consultations.getConsultation(linkedId ?? ""),
    refetchOnMount: "always",
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  });
  const consultation = linkedChoice.data?.consultation;
  const permission =
    thread.isSuccess &&
    (linkedId === null ||
      (linkedId &&
        linkedChoice.isSuccess &&
        linkedChoice.isFetchedAfterMount &&
        consultation?.id === linkedId &&
        consultation.patientId === thread.data?.patientId &&
        consultation.status === "in_progress" &&
        consultationAllowsAi(consultation.aiPreference) &&
        JSON.stringify([linkedId, consultation.aiPreferenceRecordedAt ?? null])));
  useEffect(() => {
    if (!linkedId) return undefined;
    return hub.observeChanges((event) => {
      if (
        event.type === "record.changed" &&
        event.entityType === "consultation" &&
        event.entityId === linkedId &&
        !event.draft
      )
        void cache.invalidateQueries({
          queryKey: ["assistantEncounterChoice", hub.http.accessEpoch(), linkedId],
        });
    });
  }, [hub, cache, linkedId]);
  useEffect(() => {
    if (!permission) return undefined;
    return () => controller.current?.controller.abort();
  }, [permission]);
  const send = useMutation({
    mutationFn: ({ request, body }: { request: AssistantRequest; body: AssistantMessageInput }) =>
      sendAssistantMessage(hub, request, body, controller, (delta) => {
        setLive((current) =>
          current?.id === request.id ? { ...current, response: current.response + delta } : current,
        );
      }),
    onSuccess: async (result, { request }) => {
      const currentAccess = () =>
        request.epoch !== null && hub.http.accessEpoch() === request.epoch;
      if (!currentAccess()) return;
      if (result) {
        await settleAssistantDetail(cache, ["thread", result.id], currentAccess, {
          base: request.baseThread,
          saved: result,
        });
        if (!currentAccess()) return;
        setQuestion("");
        void cache.invalidateQueries({ queryKey: ["threads"] });
      } else setNotice("Geração interrompida.");
    },
    onSettled: (result, _error, { request }) => {
      if (!result && request.epoch !== null && hub.http.accessEpoch() === request.epoch)
        void settleAssistantDetail(
          cache,
          ["thread", request.threadId],
          () => hub.http.accessEpoch() === request.epoch,
        );
      setLive((current) => (current?.id === request.id ? null : current));
    },
  });
  if (!canWrite)
    return (
      <Screen title="Assistente Clínico" icon="message-square">
        <EmptyState icon="shield" title="Acesso restrito ao profissional clínico">
          Somente perfis com permissão de escrita clínica podem usar o Assistente.
        </EmptyState>
      </Screen>
    );
  const select = (id: string) => {
    setSelected(id);
    setNewTitle("");
    setQuestion("");
    setManageOpen(false);
    setNotice("");
    send.reset();
  };
  const actionLabel = quickActions.find(([id]) => id === action)?.[1] ?? "Geral";
  const effortLabel = { low: "Rápido", medium: "Equilibrado", high: "Profundo" }[effort];
  // Compositor fixo no rodapé, fora da rolagem: o streaming não empurra
  // campo, Enviar nem Cancelar geração para fora da tela (F-59/F-62).
  // A área variável rola dentro de um teto proporcional à altura disponível
  // com teclado aberto para manter Enviar/Cancelar sempre alcançáveis.
  const composerScrollMaxHeight = Math.max(120, Math.min(260, Math.round(windowHeight * 0.42)));
  const composer = thread.data ? (
    <View style={styles.composer}>
      <ScrollView
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={{ maxHeight: composerScrollMaxHeight }}
        contentContainerStyle={styles.composerScrollContent}
      >
        {!permission && (
          <Banner>
            Assistente sem autorização neste atendimento. O histórico continua disponível.
          </Banner>
        )}
        {saved ? (
          <Action
            size="sm"
            variant="soft"
            icon="sparkles"
            label={"Usar prompt: " + saved.name}
            disabled={!permission || send.isPending}
            onPress={() => setQuestion(saved.body)}
          />
        ) : null}
        <Action
          size="sm"
          variant="ghost"
          icon="sliders-horizontal"
          label={`Finalidade: ${actionLabel} · ${effortLabel}`}
          disabled={!permission || send.isPending}
          onPress={() => setOptionsOpen(!optionsOpen)}
        />
        {optionsOpen ? (
          <>
            <Choices label="Finalidade" values={quickActions} value={action} change={setAction} />
            <Choices
              label="Esforço"
              variant="segmented"
              values={[
                ["low", "Rápido"],
                ["medium", "Equilibrado"],
                ["high", "Profundo"],
              ]}
              value={effort}
              change={setEffort}
            />
          </>
        ) : null}
        <Field
          label="Mensagem"
          placeholder="Descreva o caso, dúvida clínica ou documento…"
          multiline
          editable={!!permission && !send.isPending}
          value={question}
          onChangeText={setQuestion}
          style={styles.composerInput}
        />
        {send.error ? <Banner tone="danger">{send.error.message}</Banner> : null}
        {notice ? <Banner>{notice}</Banner> : null}
      </ScrollView>
      <ActionRow>
        <Action
          icon="send"
          label={send.isPending ? "Gerando resposta…" : "Enviar"}
          loading={send.isPending}
          activity="respond"
          disabled={!permission || !question.trim() || send.isPending}
          onPress={() => {
            if (!permission || !selected || !thread.data || controller.current) return;
            const request: AssistantRequest = {
              id: hub.newRequestId(),
              threadId: selected,
              baseThread: thread.data,
              epoch: hub.http.accessEpoch(),
              controller: new AbortController(),
            };
            controller.current = request;
            const content = question.trim();
            setNotice("");
            setLive({ id: request.id, threadId: selected, sent: content, response: "" });
            send.mutate({
              request,
              body: { content, effort, quickAction: action, promptId: promptId ?? null },
            });
          }}
        />
        {send.isPending ? (
          <Save
            size="sm"
            variant="danger"
            icon="square"
            label="Cancelar geração"
            run={() => {
              const request = controller.current;
              setLive(null);
              return cancelAssistantMessage(hub, request);
            }}
          />
        ) : null}
      </ActionRow>
    </View>
  ) : undefined;
  if (selected)
    return (
      <Screen title="Assistente Clínico" hideHeader footer={composer}>
        <View
          style={[
            styles.chatTopBar,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Action
            size="sm"
            variant="ghost"
            icon="arrow-left"
            label="Conversas"
            disabled={send.isPending}
            onPress={() => setSelected(null)}
          />
          <Text numberOfLines={1} style={[styles.chatTitle, { color: colors.text }]}>
            {thread.data?.title ?? "Conversa"}
          </Text>
          <IconButton
            icon="sliders-horizontal"
            label="Gerenciar conversa"
            active={manageOpen}
            onPress={() => setManageOpen(!manageOpen)}
          />
        </View>

        <Load query={thread} skeleton="detail">
          {(t) => (
            <>
              {manageOpen ? (
                <Section title="Gerenciar conversa" icon="settings">
                  <Field
                    label="Novo título"
                    placeholder={t.title}
                    value={newTitle}
                    onChangeText={setNewTitle}
                  />
                  <ActionRow>
                    <Save
                      size="sm"
                      icon="check"
                      label="Renomear"
                      disabled={!newTitle.trim() || send.isPending}
                      run={() =>
                        hub.request(threads + "/" + selected, assistantThreadSchema, {
                          method: "PATCH",
                          body: { title: newTitle.trim() },
                        })
                      }
                      done={() => {
                        setNewTitle("");
                        setManageOpen(false);
                      }}
                    />
                    <Save
                      size="sm"
                      variant="danger"
                      icon="trash-2"
                      label="Mover à lixeira"
                      disabled={send.isPending}
                      confirm={t.title}
                      run={() =>
                        hub.request(threads + "/" + selected, trashed, { method: "DELETE" })
                      }
                      done={() => setSelected(null)}
                    />
                  </ActionRow>
                </Section>
              ) : null}

              <View style={styles.messageList}>
                {!t.messages.length && !live ? (
                  <EmptyState icon="sparkles" title="Como posso ajudar?">
                    Faça perguntas clínicas, revise condutas ou gere rascunhos com citações locais.
                  </EmptyState>
                ) : (
                  t.messages.map((m) => {
                    const isUser = m.role === "user";
                    return (
                      <View
                        key={m.id}
                        style={[
                          styles.bubble,
                          isUser
                            ? [
                                styles.userBubble,
                                {
                                  backgroundColor: colors.accentSurface,
                                  borderColor: colors.border,
                                },
                              ]
                            : [
                                styles.assistantBubble,
                                { backgroundColor: colors.surface, borderColor: colors.border },
                              ],
                        ]}
                      >
                        <View style={styles.bubbleHeader}>
                          <Badge
                            tone={isUser ? "accent" : "primary"}
                            {...(!isUser ? { icon: "sparkles" as const } : {})}
                          >
                            {isUser ? "Você" : "Assistente Clínico"}
                          </Badge>
                        </View>
                        <Text selectable style={[styles.bubbleText, { color: colors.text }]}>
                          {m.content}
                        </Text>
                        {m.citations.length > 0 ? (
                          <View style={styles.citationList}>
                            {keyedContent(m.citations).map(({ key, value: c }, i) => (
                              <View
                                key={key}
                                style={[
                                  styles.citationCard,
                                  {
                                    backgroundColor: colors.surfaceSubtle,
                                    borderColor: colors.border,
                                  },
                                ]}
                              >
                                <Text style={[styles.citationHeader, { color: colors.accentInk }]}>
                                  {i + 1}. {citationLabels[c.sourceKind] ?? c.sourceKind} ·{" "}
                                  {c.title}
                                </Text>
                                <Text style={[styles.citationExcerpt, { color: colors.muted }]}>
                                  {c.excerpt}
                                </Text>
                              </View>
                            ))}
                          </View>
                        ) : null}
                      </View>
                    );
                  })
                )}
                {permission && live?.threadId === selected ? (
                  <>
                    <View
                      style={[
                        styles.bubble,
                        styles.userBubble,
                        { backgroundColor: colors.accentSurface, borderColor: colors.border },
                      ]}
                    >
                      <Badge tone="accent">Você</Badge>
                      <Text selectable style={[styles.bubbleText, { color: colors.text }]}>
                        {live.sent}
                      </Text>
                    </View>
                    <View
                      style={[
                        styles.bubble,
                        styles.assistantBubble,
                        { backgroundColor: colors.surface, borderColor: colors.border },
                      ]}
                    >
                      <Badge tone="primary" icon="sparkles">
                        Assistente Clínico
                      </Badge>
                      <Text selectable style={[styles.bubbleText, { color: colors.text }]}>
                        {live.response || "Preparando resposta…"}
                      </Text>
                    </View>
                  </>
                ) : null}
              </View>
            </>
          )}
        </Load>
      </Screen>
    );
  return (
    <Screen
      title="Assistente Clínico"
      subtitle="Conversas criptografadas com citações locais e proteção conforme a rota de IA."
      icon="message-square"
      action={
        <Save
          size="sm"
          icon="plus"
          label="Nova"
          run={() =>
            hub.request(threads, assistantThreadSchema, {
              method: "POST",
              body: { patientId: patientId ?? null, consultationId: encounterId ?? null },
            })
          }
          done={(t) => select(t.id)}
        />
      }
    >
      <Section>
        <Choices
          label="Histórico"
          variant="segmented"
          values={[
            ["active", "Conversas"],
            ["trash", "Lixeira"],
          ]}
          value={mode}
          change={setMode}
        />
        <View style={styles.searchRow}>
          <View style={styles.searchFlex}>
            <SearchField
              label="Buscar conversa"
              placeholder="Buscar…"
              value={search.text}
              onChangeText={search.setText}
              onSubmitEditing={search.submit}
            />
          </View>
          <Action size="sm" variant="secondary" label="Buscar" onPress={search.submit} />
        </View>
      </Section>
      <Load query={list}>
        {(items) => (
          <Section title={mode === "trash" ? "Lixeira do assistente" : "Conversas recentes"}>
            {!items.length ? (
              <EmptyState icon="message-square" title="Nenhuma conversa encontrada">
                Inicie uma nova conversa para usar o Assistente Clínico.
              </EmptyState>
            ) : (
              items.map((t, index) => (
                <View key={t.id} style={styles.threadRow}>
                  <Row
                    icon="message-square"
                    title={t.title}
                    detail={dateTime(t.updatedAt)}
                    last={index === items.length - 1 && mode !== "trash"}
                    onPress={mode === "active" ? () => select(t.id) : undefined}
                  />
                  {mode === "trash" ? (
                    <Save
                      size="sm"
                      variant="soft"
                      icon="rotate-ccw"
                      label="Restaurar conversa"
                      run={() =>
                        hub.request(threads + "/" + t.id + "/restore", assistantThreadSchema, {
                          method: "POST",
                        })
                      }
                    />
                  ) : null}
                </View>
              ))
            )}
          </Section>
        )}
      </Load>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chatTopBar: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 8,
  },
  chatTitle: { flex: 1, fontSize: 15, fontWeight: "700" },
  messageList: { gap: 12 },
  composer: { gap: 8 },
  composerScrollContent: { gap: 8 },
  composerInput: { maxHeight: 112 },
  bubble: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 8 },
  userBubble: { alignSelf: "flex-end", width: "92%", borderBottomRightRadius: 4 },
  assistantBubble: { alignSelf: "stretch", borderBottomLeftRadius: 4 },
  bubbleHeader: { flexDirection: "row", alignItems: "center" },
  bubbleText: { fontSize: 14, lineHeight: 22 },
  citationList: { gap: 6, marginTop: 4 },
  citationCard: { borderRadius: 10, borderWidth: 1, padding: 10, gap: 3 },
  citationHeader: { fontSize: 12, fontWeight: "700" },
  citationExcerpt: { fontSize: 12, lineHeight: 17 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchFlex: { flex: 1 },
  threadRow: { gap: 6 },
});
