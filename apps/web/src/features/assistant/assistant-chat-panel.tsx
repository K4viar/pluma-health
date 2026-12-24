import { settleAssistantDetail } from "@pluma/client-runtime/assistant";
import { useConsultationAiChoice } from "../../lib/use-consultation-ai-choice";
import { useLocalDictation } from "../../lib/use-local-dictation";
import { withAsyncCleanup } from "../../lib/async-cleanup";
import { DotCircle, keyedJsonItems, NoiseRings, useToast } from "@pluma/ui";
import type {
  AssistantAttachment,
  AssistantEffort,
  AssistantMessage,
  AssistantQuickAction,
  AssistantSnapshot,
} from "@pluma/contracts/ai/assistant";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  ArrowUp,
  BookOpen,
  Clipboard,
  FileText,
  HeartPulse,
  MessageCircle,
  Mic,
  Paperclip,
  Pill,
  Plus,
  Square,
  X,
} from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { getAccessEpoch, useAccessScope } from "../../lib/access-scope";
import { getAiSettings, getPatient, queryKeys } from "../../lib/api";
import { Field, FileInput } from "../../components/ui/primitives";
import { AiSetupLink } from "../settings/ai-setup-link";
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
  ["clinical_support", "Suporte Clínico", HeartPulse],
  ["medications", "Medicações", Pill],
  ["guidance", "Orientações", MessageCircle],
  ["documents", "Documentos", FileText],
  ["files_reports", "Arquivos & Relatórios", BookOpen],
] satisfies readonly [AssistantQuickAction, string, typeof HeartPulse][];

const citationLabels = {
  knowledge_base: "Base de conhecimento",
  medcalc: "MedCalc",
  chart: "Prontuário",
  transcript: "Transcrição",
};

const button =
  "inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-sm font-medium hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-accent disabled:opacity-50";
const inputClass =
  "rounded-lg border border-clinical-border bg-clinical-surface px-2.5 py-1.5 text-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-clinical-accent";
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
      {message.attachments.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2 text-xs text-clinical-muted">
          {message.attachments.map((attachment) => (
            <li key={attachment.id}>{attachment.name}</li>
          ))}
        </ul>
      )}
      {message.citations.length > 0 && (
        <ol aria-label="Fontes citadas" className="mt-3 flex flex-wrap gap-2">
          {keyedJsonItems(message.citations).map(({ item: citation, key }, index) => (
            <li key={key}>
              <details className="rounded-lg border border-clinical-border bg-clinical-surface">
                <summary className="cursor-pointer px-2 py-1 text-xs font-medium text-clinical-accent">
                  {index + 1}. {citationLabels[citation.sourceKind]}
                </summary>
                <div className="max-w-sm px-3 pb-3 pt-1 text-xs">
                  <p className="font-semibold">{citation.title}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-clinical-muted">
                    {citation.excerpt}
                  </p>
                </div>
              </details>
            </li>
          ))}
        </ol>
      )}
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
  const [notice, setNotice] = useState("");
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
    if (element && (live || thread?.messages.length)) element.scrollTop = element.scrollHeight;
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
    setNotice("");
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
              setNotice(
                error instanceof Error ? error.message : "Não foi possível enviar a mensagem.",
              );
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
    setNotice("Geração interrompida.");
  }

  async function attach(file: File) {
    if (!/\.(txt|md)$/iu.test(file.name) || file.size > 160000) {
      setNotice("Escolha um arquivo de texto ou Markdown de até 40 mil caracteres.");
      return;
    }
    await file
      .text()
      .then((excerpt) => {
        if (excerpt.length > 40000 || attachments.length >= 5) {
          setNotice("Anexe até cinco arquivos de até 40 mil caracteres cada.");
          return undefined;
        }
        const attachment = {
          id: crypto.randomUUID(),
          name: file.name.slice(0, 200),
          mimeType: /\.md$/iu.test(file.name) ? "text/markdown" : "text/plain",
          excerpt,
        };
        setAttachments((current) => (current.length < 5 ? [...current, attachment] : current));
        setNotice("");
        return undefined;
      })
      .catch(() => {
        setNotice("Não foi possível ler o arquivo.");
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
                  setNotice(
                    error instanceof Error
                      ? error.message
                      : "Não foi possível renomear a conversa.",
                  ),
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
          </button>
        ) : (
          <h1 className="mr-auto px-1 text-sm font-semibold">
            {scope?.title || "Assistente Clínico"}
          </h1>
        )}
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
      <div ref={scroll} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {details.isError && (
          <p role="alert" className="p-5 text-sm text-clinical-danger">
            {details.error.message}
          </p>
        )}
        {details.isPending && threadId && (
          <output className="flex items-center gap-2.5 p-5 text-sm text-clinical-muted">
            <DotCircle animation="load" size={20} decorative className="text-clinical-primary" />
            <span>Carregando conversa…</span>
          </output>
        )}
        {!details.isError && (!threadId || thread) && !thread?.messages.length && !live && (
          <div className="m-auto w-full max-w-xl px-5 py-8">
            <div className="mb-4 inline-flex rounded-2xl bg-clinical-accent-surface p-3 text-clinical-accent">
              <MessageCircle size={24} />
            </div>
            <h2 className="text-xl font-semibold sm:text-2xl">Assistente Clínico</h2>
            <p className="mt-2 text-sm leading-6 text-clinical-muted">
              Apoio à decisão e redação clínica. Revise sempre antes de aplicar ao prontuário.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              {actions.map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  className={
                    button +
                    " border border-clinical-border aria-pressed:border-clinical-accent aria-pressed:bg-clinical-accent-surface"
                  }
                  aria-pressed={action === key}
                  disabled={!permission}
                  onClick={() => {
                    setAction(action === key ? "general" : key);
                    composer.current?.focus();
                  }}
                >
                  <Icon size={15} />
                  {label}
                </button>
              ))}
            </div>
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
                  <div
                    className={`inline-flex w-fit items-center gap-2.5 rounded-xl border border-clinical-border/80 bg-clinical-surface-subtle/80 text-xs font-medium text-clinical-muted transition-[padding] duration-[var(--motion-duration-normal)] ${
                      live.response ? "px-2.5 py-1.5" : "px-3.5 py-2.5"
                    }`}
                  >
                    <NoiseRings
                      animation={live.response ? "stream" : effort === "high" ? "ponder" : "think"}
                      size={live.response ? 22 : 34}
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
        {dictation.state === "unsupported" && (
          <output>Ditado local em português indisponível neste navegador.</output>
        )}
        {dictation.state === "error" && (
          <output>
            Não foi possível usar o ditado local. Confira o microfone e o pacote de português do
            navegador.
          </output>
        )}
        {missingProvider && (
          <p className="mb-2 rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
            O Assistente usa o modelo de rascunho clínico. <AiSetupLink /> para enviar sua primeira
            mensagem.
          </p>
        )}
        {notice && (
          <output className="block mb-2 rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
            {notice}
          </output>
        )}
        {scope?.promptId && (prompts.isError || (prompts.data && !promptText)) && (
          <output className="block mb-2 text-sm text-clinical-danger">
            Prompt salvo indisponível.
          </output>
        )}
        {!permission && aiChoice.status === "verifying" && !details.isError && (
          <output className="block mb-2 rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
            Verificando autorização de IA neste atendimento…
          </output>
        )}
        {!permission && aiChoice.status === "error" && (
          <div
            role="alert"
            className="mb-2 rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm"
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
        )}
        {!permission && aiChoice.status === "denied" && (
          <output className="block mb-2 rounded-lg bg-clinical-surface-subtle px-3 py-2 text-sm">
            Assistente sem autorização neste atendimento. A consulta deve estar ativa com escolha de
            IA registrada; o histórico continua disponível.
          </output>
        )}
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
            <label className="mr-auto flex items-center gap-1.5 text-xs text-clinical-muted">
              Esforço
              <select
                className={inputClass}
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
                  <p className="flex items-center gap-1.5 text-clinical-muted">
                    <DotCircle animation="load" size={16} decorative />
                    <span>Carregando prompts…</span>
                  </p>
                )}
                {prompts.isError && <p>Não foi possível carregar os prompts.</p>}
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
