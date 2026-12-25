import { settleAssistantDetail } from "@pluma/client-runtime/assistant";
import { useConsultationAiChoice } from "../../lib/use-consultation-ai-choice";
import { useLocalDictation } from "../../lib/use-local-dictation";
import { withAsyncCleanup } from "../../lib/async-cleanup";
import { keyedJsonItems, NoiseRings, useToast } from "@pluma/ui";
import type {
  AssistantAttachment,
  AssistantEffort,
  AssistantMessage,
  AssistantQuickAction,
  AssistantSnapshot,
} from "@pluma/contracts/ai/assistant";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUp, Clipboard, Mic, Paperclip, Pencil, Plus, Square, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";
import { getAiSettings, getPatient, queryKeys } from "../../lib/api";
import { Field, FileInput } from "../../components/ui/primitives";
import { AiSetupLink } from "../settings/ai-setup-link";
import { ErrorNotice, MessagesSkeleton, RowsSkeleton } from "../ui-feedback";
import {
  cancelAssistantGeneration,
  createAssistantThread,
  getAssistantThread,
  listAssistantPrompts,
  renameAssistantThread,
  sendAssistantMessageStream,
} from "../../lib/api/assistant";

export interface AssistantChatScope {
  patientId?: string | undefined;
  consultationId?: string | undefined;
  prefillPrompt?: string | undefined;
  promptId?: string | undefined;
  title?: string | undefined;
}

const actions = [
  ["general", "Geral"],
  ["clinical_support", "Suporte Clínico"],
  ["medications", "Medicações"],
  ["guidance", "Orientações"],
  ["documents", "Documentos"],
  ["files_reports", "Arquivos & Relatórios"],
] satisfies readonly [AssistantQuickAction, string][];

const citationLabels = {
  knowledge_base: "Base de conhecimento",
  medcalc: "MedCalc",
  chart: "Prontuário",
  transcript: "Transcrição",
};

const button =
  "inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-accent disabled:opacity-50";
const inputClass =
  "min-w-0 max-w-full rounded-lg border border-clinical-border bg-clinical-surface px-2.5 py-1.5 text-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-accent";
export const assistantThreadKeys = (epoch: number) =>
  ["private", epoch, "assistantThreads"] as const;
const threadKey = (epoch: number, id: string | undefined) =>
  ["private", epoch, "assistantThread", id] as const;

function Message({ message }: { message: AssistantMessage }) {
  const { toast } = useToast();
  const [copyStatus, setCopyStatus] = useState("");
  const user = message.role === "user";
  return (
    <article
      aria-label={user ? "Sua mensagem" : "Resposta do Assistente Clínico"}
      className={
        user
          ? "ml-auto max-w-[90%] rounded-2xl rounded-br-sm bg-clinical-accent-surface px-4 py-3"
          : "w-full px-1 py-1"
      }
    >
      <div className="whitespace-pre-wrap break-words text-sm leading-6">{message.content}</div>
      {message.citations.length > 0 && (
        <ol aria-label="Fontes citadas" className="mt-3 flex flex-wrap gap-2">
          {keyedJsonItems(message.citations).map(({ item: citation, key }, index) => (
            <li key={key}>
              <details className="rounded-lg border border-clinical-border bg-clinical-surface">
                <summary className="min-h-10 cursor-pointer px-2 py-2.5 text-xs font-medium text-clinical-accent">
                  {index + 1}. {citation.title} · {citationLabels[citation.sourceKind]}
                </summary>
                <div className="max-w-sm px-3 pb-3 pt-1 text-xs">
                  <p className="whitespace-pre-wrap break-words text-clinical-muted">
                    {citation.excerpt}
                  </p>
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
      {!user ? (
        <div className="mt-1 flex flex-wrap items-center text-clinical-muted">
          <button
            type="button"
            className={button}
            onClick={() => {
              if (!navigator.clipboard) {
                setCopyStatus("Área de transferência indisponível.");
                return;
              }
              void (async () => {
                try {
                  await navigator.clipboard.writeText(message.content);
                  setCopyStatus("");
                  toast({ title: "Texto copiado.", tone: "success" });
                } catch {
                  setCopyStatus("Falha ao copiar");
                }
              })();
            }}
          >
            <Clipboard size={14} /> Copiar
          </button>
          <output className="text-xs">{copyStatus}</output>
        </div>
      ) : null}
    </article>
  );
}

interface PendingSend {
  controller: AbortController;
  cancellation?: Promise<unknown>;
  threadId?: string | undefined;
  baseThread?: AssistantSnapshot | undefined;
}

async function streamChatMessage(
  operation: PendingSend,
  threadInput: Parameters<typeof createAssistantThread>[0],
  messageInput: Parameters<typeof sendAssistantMessageStream>[1],
  onCreated: (thread: Awaited<ReturnType<typeof createAssistantThread>>) => void,
  onDelta: (delta: string) => void,
) {
  if (!operation.threadId) {
    const created = await createAssistantThread(threadInput);
    operation.threadId = created.id;
    operation.baseThread = created;
    onCreated(created);
  }
  operation.controller.signal.throwIfAborted();
  return sendAssistantMessageStream(operation.threadId, messageInput, {
    signal: operation.controller.signal,
    baseThread: operation.baseThread,
    onDelta,
  });
}

export function AssistantChatPanel({
  threadId: selected,
  scope,
  onThreadCreated,
}: {
  threadId?: string | undefined;
  scope?: AssistantChatScope;
  onThreadCreated?: (id: string) => void;
}) {
  const { epoch } = useAccessScope();
  const client = useQueryClient();
  const providers = useQuery({ queryKey: queryKeys.aiSettings, queryFn: getAiSettings });
  const missingProvider = providers.isSuccess && !providers.data.scribe;
  const [createdId, setCreatedId] = useState<string>();
  const threadId = selected ?? createdId;
  const details = useQuery({
    queryKey: threadKey(epoch, threadId),
    queryFn: ({ signal }) =>
      threadId ? getAssistantThread(threadId, signal) : Promise.resolve(null),
    enabled: !!threadId,
    retry: false,
  });
  const thread = details.data;
  const [title, setTitle] = useState<string>();
  const [draft, setDraft] = useState<string>();
  const [effortSelection, setEffort] = useState<AssistantEffort>();
  const [actionSelection, setAction] = useState<AssistantQuickAction>();
  const lastMessage = thread?.messages.at(-1);
  const effort = effortSelection ?? lastMessage?.effort ?? "low";
  const action = actionSelection ?? lastMessage?.quickAction ?? "general";
  const [attachments, setAttachments] = useState<AssistantAttachment[]>([]);
  const [filesOpen, openFiles] = useState(false);
  const [attachmentTools, setAttachmentTools] = useState(false);
  const [notice, setNotice] = useState<{
    text: string;
    tone: "neutral" | "danger";
    error?: unknown;
  }>({ text: "", tone: "neutral" });
  const [live, setLive] = useState<{ sent: string; response: string }>();
  const linkedId = threadId
    ? details.isSuccess
      ? thread?.consultationId
      : undefined
    : (scope?.consultationId ?? null);
  const linkedPatient = threadId ? thread?.patientId : scope?.patientId;
  const aiChoice = useConsultationAiChoice(linkedId, linkedPatient);
  const permission = aiChoice.permission;
  const contextPatientId = thread?.patientId ?? scope?.patientId;
  const contextConsultationId = thread?.consultationId ?? scope?.consultationId;
  const contextPatient = useQuery({
    queryKey: queryKeys.patient(contextPatientId ?? ""),
    queryFn: () => getPatient(contextPatientId ?? ""),
    enabled: Boolean(contextPatientId),
  });
  const contextConsultation =
    contextConsultationId && aiChoice.query.data?.consultation.id === contextConsultationId
      ? aiChoice.query.data.consultation
      : undefined;
  const dictation = useLocalDictation(permission);
  const listening = dictation.state === "listening";
  const pending = useRef<PendingSend | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  // Only follow the stream while the reader is already at the bottom;
  // scrolling up to re-read must not be overridden by each token.
  const pinnedToBottom = useRef(true);
  const prompts = useQuery({
    queryKey: ["private", epoch, "assistantPrompts"],
    queryFn: listAssistantPrompts,
    enabled: attachmentTools || Boolean(scope?.promptId),
    retry: false,
  });
  const promptText = prompts.data?.find((prompt) => prompt.id === scope?.promptId)?.body;
  const text = draft ?? scope?.prefillPrompt ?? promptText ?? "";
  const allFiles = [
    ...(thread?.messages.flatMap((message) => message.attachments) ?? []),
    ...attachments,
  ];

  useEffect(() => {
    if (!permission) return undefined;
    return () => pending.current?.controller.abort();
  }, [permission]);
  useEffect(() => {
    const element = scroll.current;
    if (element && pinnedToBottom.current && (live || thread?.messages.length))
      element.scrollTop = element.scrollHeight;
  }, [live, thread?.messages.length]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const content = text.trim();
    if (!permission || missingProvider || pending.current || !content || (threadId && !thread))
      return;
    const operation: PendingSend = {
      controller: new AbortController(),
      threadId,
      baseThread: thread ?? undefined,
    };
    pending.current = operation;
    setNotice({ text: "", tone: "neutral" });
    pinnedToBottom.current = true;
    setLive({ sent: content, response: "" });
    await withAsyncCleanup(
      () =>
        streamChatMessage(
          operation,
          {
            title: scope?.title || content.slice(0, 100),
            patientId: scope?.patientId ?? null,
            consultationId: scope?.consultationId ?? null,
          },
          { content, effort, quickAction: action, attachments },
          (created) => {
            if (getAccessEpoch() !== epoch) operation.controller.abort();
            if (operation.controller.signal.aborted) return;
            client.setQueryData(threadKey(epoch, created.id), created);
            setCreatedId(created.id);
            void client.invalidateQueries({ queryKey: assistantThreadKeys(epoch) });
          },
          (delta) => {
            if (!operation.controller.signal.aborted)
              setLive((current) => current && { ...current, response: current.response + delta });
          },
        )
          .then(async (saved) => {
            const currentAccess = () => getAccessEpoch() === epoch;
            if (!currentAccess()) return undefined;
            await settleAssistantDetail(client, threadKey(epoch, saved.id), currentAccess, {
              base: operation.baseThread,
              saved,
            });
            if (!currentAccess()) return undefined;
            void client.invalidateQueries({ queryKey: assistantThreadKeys(epoch) });
            setDraft("");
            setAttachments([]);
            if (!selected) onThreadCreated?.(saved.id);
            return undefined;
          })
          .catch((error: unknown) => {
            // Losing the final frame does not prove the turn was rolled back. Re-read, never re-POST.
            if (getAccessEpoch() !== epoch) return;
            if (operation.threadId)
              void settleAssistantDetail(
                client,
                threadKey(epoch, operation.threadId),
                () => getAccessEpoch() === epoch,
              );
            if (!operation.controller.signal.aborted)
              setNotice({
                text: "Não foi possível enviar a mensagem. Confira a conexão antes de reenviar.",
                tone: "danger",
                error,
              });
          }),
      async () => {
        await operation.cancellation;
        if (pending.current === operation) {
          pending.current = null;
          setLive(undefined);
        }
      },
    );
  }

  function stop() {
    const operation = pending.current;
    if (!operation || operation.controller.signal.aborted) return;
    if (operation.threadId)
      operation.cancellation = cancelAssistantGeneration(operation.threadId).catch(() => undefined);
    operation.controller.abort();
    setNotice({ text: "Geração interrompida.", tone: "neutral" });
  }

  async function attach(file: File) {
    if (!/\.(txt|md)$/iu.test(file.name) || file.size > 160000) {
      setNotice({
        text: "Escolha um arquivo de texto ou Markdown de até 40 mil caracteres.",
        tone: "danger",
      });
      return;
    }
    await file
      .text()
      .then((excerpt) => {
        if (excerpt.length > 40000 || attachments.length >= 5) {
          setNotice({
            text: "Anexe até cinco arquivos de até 40 mil caracteres cada.",
            tone: "danger",
          });
          return undefined;
        }
        const attachment = {
          id: crypto.randomUUID(),
          name: file.name.slice(0, 200),
          mimeType: /\.md$/iu.test(file.name) ? "text/markdown" : "text/plain",
          excerpt,
        };
        setAttachments((current) => (current.length < 5 ? [...current, attachment] : current));
        setNotice({ text: "", tone: "neutral" });
        return undefined;
      })
      .catch(() => {
        setNotice({ text: "Não foi possível ler o arquivo.", tone: "danger" });
      });
  }

  return (
    <section
      aria-label="Assistente Clínico"
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-clinical-surface text-clinical-text"
    >
      <header className="flex flex-wrap items-center gap-1.5 border-b border-clinical-border px-3 py-2.5 sm:px-4">
        {title !== undefined ? (
          <form
            className="mr-auto flex min-w-0 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!thread || !title.trim()) return;
              void renameAssistantThread(thread.id, title.trim())
                .then((saved) => {
                  if (getAccessEpoch() !== epoch) return undefined;
                  // PATCH may have finished before a later send. Its legacy snapshot isn't authoritative now.
                  void settleAssistantDetail(
                    client,
                    threadKey(epoch, saved.id),
                    () => getAccessEpoch() === epoch,
                  );
                  void client.invalidateQueries({ queryKey: assistantThreadKeys(epoch) });
                  setTitle(undefined);
                  return undefined;
                })
                .catch((error: unknown) =>
                  setNotice({
                    text: "Não foi possível renomear a conversa. Tente novamente.",
                    tone: "danger",
                    error,
                  }),
                );
            }}
          >
            <input
              aria-label="Título da conversa"
              className={inputClass + " min-w-0 w-36"}
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
            <button type="submit" className={button}>
              Salvar
            </button>
            <button
              type="button"
              className={button}
              aria-label="Cancelar edição do título"
              onClick={() => setTitle(undefined)}
            >
              <X size={15} />
            </button>
          </form>
        ) : thread ? (
          <button
            type="button"
            className={button + " mr-auto min-w-0 shrink"}
            aria-label="Renomear conversa"
            onClick={() => setTitle(thread.title)}
          >
            <span className="truncate">{thread.title}</span>
            <Pencil size={13} aria-hidden="true" className="shrink-0 text-clinical-muted" />
          </button>
        ) : (
          <h1 className="mr-auto px-1 text-sm font-semibold">
            {scope?.title || "Assistente Clínico"}
          </h1>
        )}
        {allFiles.length > 0 ? (
          <button
            type="button"
            className={button}
            aria-expanded={filesOpen}
            aria-label="Arquivos da conversa"
            onClick={() => openFiles(!filesOpen)}
          >
            <Paperclip size={16} />
            <span className="hidden lg:inline">Arquivos</span>
          </button>
        ) : null}
        <Link to="/chat/list" className={button}>
          Todos os chats
        </Link>
      </header>
      {contextPatientId || contextConsultationId ? (
        <p className="border-b border-clinical-border bg-clinical-surface-subtle px-3 py-1.5 text-xs text-clinical-muted sm:px-4">
          Contexto:{" "}
          {[
            contextPatientId
              ? `Paciente: ${
                  contextPatient.isSuccess
                    ? contextPatient.data.patient.fullName
                    : contextPatient.isError
                      ? "vinculado (nome indisponível)"
                      : "carregando…"
                }`
              : null,
            contextConsultationId
              ? contextConsultation
                ? `${contextConsultation.status === "in_progress" ? "Consulta em andamento" : "Consulta concluída"}: ${contextConsultation.title}`
                : "Consulta vinculada"
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : threadId && details.isPending ? (
        <p className="border-b border-clinical-border bg-clinical-surface-subtle px-3 py-1.5 text-xs text-clinical-muted sm:px-4">
          Carregando contexto da conversa…
        </p>
      ) : null}
      {filesOpen && (
        <aside
          aria-label="Arquivos da conversa"
          className="max-h-44 overflow-y-auto border-b border-clinical-border bg-clinical-surface-subtle px-4 py-3 text-sm"
        >
          <h2 className="mb-2 font-semibold">Arquivos da conversa</h2>
          {allFiles.length ? (
            <ul>
              {allFiles.map((attachment) => (
                <li key={attachment.id}>
                  <details>
                    <summary className="cursor-pointer break-words py-1">{attachment.name}</summary>
                    <p className="whitespace-pre-wrap break-words py-1 text-xs">
                      {attachment.excerpt}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-clinical-muted">Nenhum arquivo anexado.</p>
          )}
        </aside>
      )}
      <div
        ref={scroll}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget;
          pinnedToBottom.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        {details.isError && (
          <div className="p-5">
            <ErrorNotice
              error={details.error}
              message="Não foi possível carregar esta conversa."
              onRetry={() => void details.refetch()}
            />
          </div>
        )}
        {details.isPending && threadId && <MessagesSkeleton label="Carregando conversa" />}
        {!details.isError && (!threadId || thread) && !thread?.messages.length && !live && (
          <div className="m-auto w-full max-w-xl px-5 py-8">
            <h2 className="text-xl font-semibold sm:text-2xl">Assistente Clínico</h2>
            <p className="mt-2 text-sm leading-6 text-clinical-muted">
              Apoio à decisão e redação clínica. Revise sempre antes de aplicar ao prontuário.
            </p>
          </div>
        )}
        {(Boolean(thread?.messages.length) || live) && (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-5 sm:px-6">
            {thread?.messages.map((message) => (
              <Message key={message.id} message={message} />
            ))}
            {permission && live && (
              <>
                <p className="ml-auto max-w-[90%] whitespace-pre-wrap break-words rounded-2xl bg-clinical-accent-surface px-4 py-3 text-sm">
                  {live.sent}
                </p>
                <div className="grid gap-2 px-1">
                  <div className="inline-flex h-11 w-fit items-center gap-2.5 rounded-xl border border-clinical-border/80 bg-clinical-surface-subtle/80 px-3.5 text-xs font-medium text-clinical-muted">
                    <NoiseRings
                      animation={live.response ? "stream" : effort === "high" ? "ponder" : "think"}
                      size={24}
                      decorative
                      className="text-clinical-primary"
                    />
                    <span className="text-clinical-text">
                      {live.response
                        ? "Respondendo…"
                        : effort === "high"
                          ? "Raciocinando em profundidade…"
                          : "Analisando contexto clínico…"}
                    </span>
                  </div>
                  {live.response ? (
                    <p className="whitespace-pre-wrap break-words text-sm leading-6">
                      {live.response}
                    </p>
                  ) : null}
                </div>
                <output className="sr-only">Gerando resposta</output>
              </>
            )}
          </div>
        )}
      </div>
      <form
        onSubmit={(event) => void submit(event)}
        className="mx-auto w-full max-w-3xl p-3 sm:px-5"
      >
        {/* One notice at a time in a reserved slot, so the composer never
            moves; AI authorization states stay distinct (verifying/error are
            never shown as denied). */}
        <div className="mb-2 flex min-h-11 items-stretch">
          {!permission && aiChoice.status === "verifying" && !details.isError ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
              Verificando autorização de IA neste atendimento…
            </output>
          ) : !permission && aiChoice.status === "error" ? (
            <div
              role="alert"
              className="w-full rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm"
            >
              <p>Não foi possível verificar a autorização de IA neste atendimento.</p>
              <button
                type="button"
                className="mt-1 font-medium text-clinical-primary underline"
                onClick={() => void aiChoice.query.refetch()}
              >
                Tentar novamente
              </button>
            </div>
          ) : !permission && aiChoice.status === "denied" ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
              Assistente sem autorização neste atendimento. A consulta deve estar ativa com escolha
              de IA registrada; o histórico continua disponível.
            </output>
          ) : notice.text && notice.tone === "danger" ? (
            <ErrorNotice
              error={notice.error ?? notice.text}
              message={notice.text}
              className="w-full"
            />
          ) : missingProvider ? (
            <p className="flex w-full items-center rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
              <span>
                Nenhum provedor de IA configurado ainda. <AiSetupLink /> para enviar sua primeira
                mensagem.
              </span>
            </p>
          ) : scope?.promptId && (prompts.isError || (prompts.data && !promptText)) ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-danger-surface px-3 py-2 text-sm text-clinical-danger-ink">
              Prompt salvo indisponível.
            </output>
          ) : dictation.state === "error" ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-danger-surface px-3 py-2 text-sm text-clinical-danger-ink">
              Não foi possível usar o ditado local. Confira o microfone e o pacote de português do
              navegador.
            </output>
          ) : dictation.state === "unsupported" ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
              Ditado local em português indisponível neste navegador.
            </output>
          ) : notice.text ? (
            <output className="flex w-full items-center rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
              {notice.text}
            </output>
          ) : null}
        </div>
        <fieldset
          disabled={!permission}
          className="min-w-0 rounded-2xl border border-clinical-border bg-clinical-surface-elevated p-2 focus-within:border-clinical-accent"
        >
          {attachments.length > 0 && (
            <ul className="flex flex-wrap gap-2 px-1 py-2 text-xs">
              {attachments.map((attachment) => (
                <li
                  key={attachment.id}
                  className="flex max-w-full items-center gap-1 rounded-lg bg-clinical-surface-subtle px-2"
                >
                  <span className="truncate">{attachment.name}</span>
                  <button
                    type="button"
                    disabled={!!live}
                    className={button}
                    aria-label={`Remover ${attachment.name}`}
                    onClick={() =>
                      setAttachments((current) => current.filter(({ id }) => id !== attachment.id))
                    }
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            ref={composer}
            aria-label="Mensagem para o Assistente Clínico"
            placeholder="Escreva ou fale para o Assistente Clínico o que você precisa"
            className="min-h-20 w-full resize-y rounded-lg bg-transparent p-2 text-sm outline-offset-2 focus-visible:outline-clinical-accent"
            value={text}
            maxLength={20000}
            onChange={(event) => setDraft(event.target.value)}
            disabled={!!live || Boolean(threadId && !thread)}
          />
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className={button}
              title="Anexar arquivos e prompts"
              aria-label="Anexar arquivos e prompts"
              aria-expanded={attachmentTools}
              disabled={!!live}
              onClick={() => setAttachmentTools(!attachmentTools)}
            >
              <Plus size={17} />
            </button>
            <button
              type="button"
              className={
                button + (listening ? " bg-clinical-primary/10 text-clinical-primary" : "")
              }
              title={listening ? "Parar ditado" : "Ditado por voz"}
              aria-label={listening ? "Parar ditado" : "Ditado por voz"}
              disabled={dictation.state === "checking" || (!!live && !listening)}
              aria-pressed={listening}
              onClick={async () => {
                if (!listening && !(await aiChoice.confirm())) return;
                await dictation.toggle((words) =>
                  setDraft((previous) =>
                    [previous ?? text, words].filter(Boolean).join(" ").slice(0, 20000),
                  ),
                );
              }}
            >
              {listening ? (
                <NoiseRings
                  animation="voice"
                  level={0.68}
                  size={18}
                  decorative
                  className="text-clinical-primary"
                />
              ) : (
                <Mic size={16} />
              )}
            </button>
            <label className="flex min-w-0 items-center gap-1.5 text-xs text-clinical-muted">
              Finalidade
              <select
                className={inputClass + " flex-1 sm:flex-none"}
                value={action}
                disabled={!!live}
                onChange={(event) => {
                  const value = actions.find(([key]) => key === event.target.value)?.[0];
                  if (value) setAction(value);
                }}
              >
                {actions.map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mr-auto flex min-w-0 flex-1 items-center gap-1.5 text-xs text-clinical-muted sm:flex-none">
              Esforço
              <select
                className={inputClass + " flex-1 sm:flex-none"}
                value={effort}
                disabled={!!live}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value === "low" || value === "medium" || value === "high") setEffort(value);
                }}
              >
                <option value="low">Baixo — resposta rápida</option>
                <option value="medium">Médio</option>
                <option value="high">Alto — análise profunda, mais demorada</option>
              </select>
            </label>
            {live ? (
              <button type="button" className={button} onClick={stop}>
                <Square size={14} />
                Parar geração
              </button>
            ) : (
              <button
                type="submit"
                title="Enviar mensagem"
                aria-label="Enviar mensagem"
                className={
                  button +
                  " bg-clinical-primary text-clinical-primary-foreground hover:bg-clinical-primary-hover"
                }
                disabled={missingProvider || !text.trim() || Boolean(threadId && !thread)}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </div>
          {attachmentTools && !live && (
            <div className="mt-2 grid gap-2 border-t border-clinical-border px-2 py-2 text-xs">
              <Field label="Anexar arquivo de texto ou Markdown">
                <FileInput
                  accept=".txt,.md"
                  onChange={(event) => {
                    const file = event.target.files?.item(0);
                    if (file) void attach(file);
                    event.target.value = "";
                  }}
                />
              </Field>
              <div>
                <p className="font-semibold">Prompts salvos</p>
                {prompts.isPending && (
                  <RowsSkeleton label="Carregando prompts" rows={2} rowClassName="min-h-9" />
                )}
                {prompts.isError && (
                  <ErrorNotice
                    error={prompts.error}
                    message="Não foi possível carregar os prompts salvos."
                    onRetry={() => void prompts.refetch()}
                  />
                )}
                {prompts.data?.length === 0 && <p>Nenhum prompt salvo.</p>}
                <ul className="max-h-32 overflow-y-auto">
                  {prompts.data?.map((prompt) => (
                    <li key={prompt.id} className="flex items-center justify-between gap-2">
                      <span>{prompt.name}</span>
                      <button
                        type="button"
                        className={button}
                        onClick={() => {
                          setDraft(
                            [text, prompt.body].filter(Boolean).join("\n\n").slice(0, 20000),
                          );
                          setAttachmentTools(false);
                          composer.current?.focus();
                        }}
                      >
                        Inserir prompt
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </fieldset>
      </form>
    </section>
  );
}
