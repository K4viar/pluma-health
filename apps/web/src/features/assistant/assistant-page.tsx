import { withAsyncCleanup } from "../../lib/async-cleanup";
import { roleHasPermission } from "@pluma/contracts/permissions";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { ArrowLeft, Ellipsis, MessageCircle, Plus, Search, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { clickableRowClass, rowActivationHandler } from "../../components/ui/clickable-row";
import { useDebouncedValue } from "../../lib/use-debounced-value";
import { ErrorNotice, RowsSkeleton } from "../ui-feedback";
import { useAccessScope } from "../../lib/access-scope";
import {
  deleteAssistantThread,
  listAssistantThreads,
  renameAssistantThread,
  restoreAssistantThread,
} from "../../lib/api/assistant";
import { queryKeys } from "../../lib/api/query-keys";
import { getSession } from "../../lib/api/session";
import { AssistantChatPanel, assistantThreadKeys } from "./assistant-chat-panel";

interface AssistantSearch {
  threadId?: string | undefined;
  promptId?: string | undefined;
  patientId?: string | undefined;
  consultationId?: string | undefined;
  new?: 1 | undefined;
}

const string = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export function parseAssistantSearch(search: Record<string, unknown>): AssistantSearch {
  return {
    threadId: string(search.threadId),
    promptId: string(search.promptId),
    patientId: string(search.patientId),
    consultationId: string(search.consultationId),
    new: search.new === 1 || search.new === "1" ? 1 : undefined,
  };
}

const control =
  "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-clinical-border bg-clinical-surface px-3 text-sm font-medium hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:outline-clinical-accent disabled:opacity-50";

function AssistantAccess({ children }: { children: ReactNode }) {
  const { data } = useQuery({ queryKey: queryKeys.session, queryFn: getSession });
  if (!data?.user) return null;
  if (!roleHasPermission(data.user.role, "clinical:write"))
    return (
      <output className="block text-sm text-clinical-muted">
        Seu perfil não tem acesso ao Assistente Clínico.
      </output>
    );
  return children;
}

export function AssistantPage() {
  return (
    <AssistantAccess>
      <ChatWorkspace />
    </AssistantAccess>
  );
}

function ChatWorkspace() {
  const { epoch } = useAccessScope();
  const navigate = useNavigate();
  const search = useLocation({ select: (location) => location.searchStr });
  const {
    threadId,
    promptId,
    patientId,
    consultationId,
    new: newChat,
  } = parseAssistantSearch(Object.fromEntries(new URLSearchParams(search)));
  const scope = { patientId, consultationId, promptId };
  const [instance, setInstance] = useState(0);
  const recent = useQuery({
    queryKey: [...assistantThreadKeys(epoch), "recent"],
    queryFn: () => listAssistantThreads(),
    retry: false,
  });
  return (
    <div className="flex h-[calc(100dvh-7rem)] min-h-[32rem] flex-col overflow-hidden rounded-2xl border border-clinical-border bg-clinical-surface text-clinical-text md:flex-row">
      <aside
        aria-label="Conversas recentes"
        className="flex shrink-0 flex-col gap-2 border-b border-clinical-border bg-clinical-bg p-3 md:w-56 md:border-b-0 md:border-r xl:w-64"
      >
        <div className="flex items-center gap-2 md:flex-col md:items-stretch">
          {patientId && consultationId ? (
            <Link
              className={control}
              to="/patients/$patientId"
              params={{ patientId }}
              search={{ tab: "consulta", encounterId: consultationId }}
            >
              <ArrowLeft size={16} /> Voltar à consulta
            </Link>
          ) : null}
          <Link
            className={control}
            to="/chat"
            search={{ new: 1, patientId, consultationId }}
            onClick={() => setInstance((value) => value + 1)}
          >
            <Plus size={16} /> Nova conversa
          </Link>
          <h2 className="px-1 text-sm font-semibold md:mt-2">Conversas recentes</h2>
        </div>
        {recent.isError && (
          <ErrorNotice
            error={recent.error}
            message="Não foi possível carregar as conversas recentes."
            onRetry={() => void recent.refetch()}
          />
        )}
        {recent.isPending && (
          <RowsSkeleton label="Carregando conversas recentes" rows={4} rowClassName="min-h-10" />
        )}
        <nav className="flex min-h-0 gap-1 overflow-auto md:flex-col">
          {recent.data?.slice(0, 15).map((thread) => (
            <Link
              key={thread.id}
              to="/chat"
              search={{ threadId: thread.id }}
              title={thread.title}
              aria-current={thread.id === threadId ? "page" : undefined}
              className="flex min-w-0 shrink-0 items-center gap-2 rounded-lg px-2 py-2 text-sm hover:bg-clinical-surface-subtle focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-clinical-accent aria-[current=page]:bg-clinical-accent-surface"
            >
              <MessageCircle className="shrink-0 text-clinical-muted" size={15} />
              <span className="max-w-48 truncate">{thread.title}</span>
            </Link>
          ))}
          {recent.data?.length === 0 && (
            <p className="px-1 py-2 text-xs text-clinical-muted">Nenhuma conversa ainda.</p>
          )}
        </nav>
      </aside>
      <div className="min-h-0 min-w-0 flex-1">
        <AssistantChatPanel
          key={JSON.stringify([
            epoch,
            threadId,
            newChat,
            patientId,
            consultationId,
            promptId,
            instance,
          ])}
          threadId={threadId}
          scope={scope}
          onThreadCreated={(id) =>
            void navigate({
              to: "/chat",
              search: {
                threadId: id,
                ...(patientId ? { patientId } : {}),
                ...(consultationId ? { consultationId } : {}),
              },
              replace: true,
            })
          }
        />
      </div>
    </div>
  );
}

export function AssistantHistoryPage() {
  return (
    <AssistantAccess>
      <ChatHistory />
    </AssistantAccess>
  );
}

function ChatHistory() {
  const navigate = useNavigate();
  const { epoch } = useAccessScope();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("recent");
  const [trashed, setTrashed] = useState(false);
  const [editing, setEditing] = useState<{ id: string; title: string }>();
  const [confirmTrash, setConfirmTrash] = useState<string>();
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: unknown }>({ text: "" });
  const term = useDebouncedValue(search.trim(), 250);
  const history = useQuery({
    queryKey: [...assistantThreadKeys(epoch), "history", term, String(trashed)],
    queryFn: () => listAssistantThreads({ search: term, trashed }),
    retry: false,
    // Keep the previous list while searching; never across epoch or trash view.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[1] === epoch && previousQuery.queryKey[5] === String(trashed)
        ? previous
        : undefined,
  });
  const sorted = sort === "oldest" ? history.data?.slice().toReversed() : history.data;

  async function change(work: () => Promise<unknown>, id: string, message: string) {
    setPending(true);
    setNotice({ text: "" });
    await withAsyncCleanup(
      async () => {
        try {
          await work();
          await Promise.all([
            client.invalidateQueries({ queryKey: assistantThreadKeys(epoch) }),
            client.invalidateQueries({ queryKey: ["private", epoch, "assistantThread", id] }),
          ]);
          setEditing(undefined);
          setConfirmTrash(undefined);
          setNotice({ text: message });
        } catch (error) {
          setNotice({ text: "Não foi possível atualizar a conversa. Tente novamente.", error });
        }
      },
      async () => {
        setPending(false);
      },
    );
  }

  return (
    <main className="mx-auto w-full max-w-4xl space-y-5 text-clinical-text">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            to="/chat"
            className="inline-flex items-center gap-1 text-sm text-clinical-accent hover:underline focus-visible:outline-2"
          >
            <ArrowLeft size={15} /> Assistente Clínico
          </Link>
          <h1 className="mt-2 font-serif text-2xl leading-tight font-normal tracking-[-0.025em] text-clinical-text md:text-[26px]">
            Todos os chats
          </h1>
        </div>
        <Link to="/chat" search={{ new: 1 }} className={control}>
          <Plus size={16} /> Nova conversa
        </Link>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-10 min-w-48 flex-1 items-center gap-2 rounded-lg border border-clinical-border bg-clinical-surface px-3 focus-within:border-clinical-accent">
          <Search size={16} className="text-clinical-muted" />
          <input
            type="search"
            aria-label="Buscar chat"
            placeholder="Buscar chat..."
            maxLength={200}
            className="min-w-0 flex-1 py-2 text-sm outline-none"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <select
          aria-label="Ordenar chats"
          className={control}
          value={sort}
          onChange={(event) => setSort(event.target.value)}
        >
          <option value="recent">Mais recentes primeiro</option>
          <option value="oldest">Mais antigos primeiro</option>
        </select>
        <button
          type="button"
          aria-pressed={trashed}
          className={control + " aria-pressed:bg-clinical-accent-surface"}
          disabled={pending}
          onClick={() => {
            setTrashed(!trashed);
            setEditing(undefined);
            setConfirmTrash(undefined);
            setNotice({ text: "" });
          }}
        >
          <Trash2 size={15} /> Lixeira
        </button>
      </div>
      {history.isPending && !history.data && (
        <RowsSkeleton label="Carregando conversas" rows={5} rowClassName="min-h-16" />
      )}
      {history.isFetching && history.data ? (
        <output className="block text-xs text-clinical-muted">Atualizando conversas…</output>
      ) : null}
      {history.isError && (
        <ErrorNotice
          error={history.error}
          message="Não foi possível carregar os chats."
          onRetry={() => void history.refetch()}
        />
      )}
      {notice.error ? (
        <ErrorNotice error={notice.error} message={notice.text} />
      ) : notice.text ? (
        <output className="block text-sm">{notice.text}</output>
      ) : null}
      {!history.isPending && sorted?.length === 0 && (
        <p className="rounded-xl border border-clinical-border bg-clinical-surface p-5 text-sm text-clinical-muted">
          {trashed ? "Nenhuma conversa na lixeira." : "Nenhuma conversa encontrada."}
        </p>
      )}
      {Boolean(sorted?.length) && (
        <ul className="divide-y divide-clinical-border rounded-xl border border-clinical-border bg-clinical-surface">
          {sorted?.map((thread) => (
            <li
              key={thread.id}
              className={`flex flex-wrap items-center gap-2 p-3 ${trashed ? "" : clickableRowClass}`}
              onClick={
                trashed
                  ? undefined
                  : rowActivationHandler(
                      () => void navigate({ to: "/chat", search: { threadId: thread.id } }),
                    )
              }
            >
              <div className="mr-auto min-w-36 flex-1">
                {trashed ? (
                  <p className="break-words text-sm font-semibold">{thread.title}</p>
                ) : (
                  <Link
                    to="/chat"
                    search={{ threadId: thread.id }}
                    className="break-words text-sm font-semibold hover:underline focus-visible:outline-2"
                  >
                    {thread.title}
                  </Link>
                )}
                <p className="mt-1 text-xs text-clinical-muted">
                  {new Intl.DateTimeFormat("pt-BR", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(thread.updatedAt))}
                </p>
              </div>
              {trashed ? (
                <button
                  type="button"
                  className={control}
                  disabled={pending}
                  onClick={() =>
                    void change(
                      () => restoreAssistantThread(thread.id),
                      thread.id,
                      "Conversa restaurada.",
                    )
                  }
                >
                  Restaurar
                </button>
              ) : (
                <DropdownMenu
                  label={`Mais ações da conversa ${thread.title}`}
                  align="end"
                  trigger={<Ellipsis size={19} aria-hidden="true" />}
                  triggerClassName="grid size-10 place-items-center border border-clinical-border bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                >
                  <DropdownMenuItem
                    disabled={pending}
                    onClick={() => {
                      setEditing({ id: thread.id, title: thread.title });
                      setConfirmTrash(undefined);
                    }}
                  >
                    Renomear
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={pending}
                    onClick={() => {
                      setConfirmTrash(thread.id);
                      setEditing(undefined);
                    }}
                  >
                    Mover para a lixeira
                  </DropdownMenuItem>
                </DropdownMenu>
              )}
              {editing?.id === thread.id && (
                <form
                  data-row-action
                  className="flex w-full flex-wrap gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (editing.title.trim())
                      void change(
                        () => renameAssistantThread(thread.id, editing.title.trim()),
                        thread.id,
                        "Título atualizado.",
                      );
                  }}
                >
                  <input
                    aria-label="Novo título"
                    className={control + " min-w-0 flex-1"}
                    maxLength={200}
                    value={editing.title}
                    onChange={(event) => setEditing({ ...editing, title: event.target.value })}
                  />
                  <button
                    type="submit"
                    className={control}
                    disabled={pending || !editing.title.trim()}
                  >
                    Salvar
                  </button>
                  <button
                    type="button"
                    className={control}
                    disabled={pending}
                    onClick={() => setEditing(undefined)}
                  >
                    Cancelar
                  </button>
                </form>
              )}
              {confirmTrash === thread.id && (
                <div
                  data-row-action
                  className="flex w-full flex-wrap items-center gap-2 rounded-lg bg-clinical-warning-surface p-2 text-sm"
                >
                  <span className="mr-auto">Mover esta conversa para a lixeira?</span>
                  <button
                    type="button"
                    className={control}
                    disabled={pending}
                    onClick={() =>
                      void change(
                        () => deleteAssistantThread(thread.id),
                        thread.id,
                        "Conversa movida para a lixeira.",
                      )
                    }
                  >
                    Mover para a lixeira
                  </button>
                  <button
                    type="button"
                    className={control}
                    disabled={pending}
                    onClick={() => setConfirmTrash(undefined)}
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
