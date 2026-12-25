import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import type { LibraryScope, SavedPrompt } from "@pluma/contracts/clinical/library";
import {
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  Select,
  Textarea,
} from "../../components/ui/primitives";
import {
  createLibraryPrompt,
  listLibraryPrompts,
  restoreLibraryPrompt,
  trashLibraryPrompt,
  updateLibraryPrompt,
} from "../../lib/api/library";
import {
  LibraryCard,
  LibraryDialog,
  LibraryError,
  LibraryRemoveDialog,
  ScopeField,
  type LibrarySectionProps,
  useLibraryAccess,
  useLibraryKey,
  useLibraryWrite,
} from "./library-controls";
import { MemoriesSection } from "./memories-section";
import { CardsSkeleton } from "../ui-feedback";

const starters = [
  {
    name: "Resumir a consulta em tópicos",
    body: "Resuma em tópicos as informações fornecidas sobre a consulta. Inclua queixa, achados, conduta registrada e pendências. Preserve incertezas e sinalize informações ausentes.",
  },
  {
    name: "Revisar clareza de um texto",
    body: "Revise o texto clínico a seguir para melhorar a clareza e a concisão. Preserve o sentido e todos os fatos. Destaque ambiguidades que precisam de confirmação.",
  },
  {
    name: "Organizar pendências do atendimento",
    body: "Organize as pendências mencionadas no atendimento. Indique prazo e responsável apenas se estiverem registrados e identifique os pontos que precisam de confirmação.",
  },
];

export function PromptsSection({ createOpen, closeCreate }: LibrarySectionProps) {
  const { canWrite, canManage } = useLibraryAccess();
  const key = useLibraryKey();
  const write = useLibraryWrite();
  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<"all" | LibraryScope>("all");
  const [trashed, setTrashed] = useState(false);
  const [editor, setEditor] = useState<{
    item?: SavedPrompt;
    starter?: (typeof starters)[number];
  }>();
  const [remove, setRemove] = useState<SavedPrompt>();
  const deferred = useDeferredValue(search);
  const filters = { search: deferred, scope, trashed };
  const rows = useQuery({
    queryKey: [...key, "prompts", filters],
    queryFn: () => listLibraryPrompts(filters),
    placeholderData: (previous, previousQuery) => {
      const prevFilters = previousQuery?.queryKey[4];
      return previousQuery?.queryKey[1] === key[1] &&
        typeof prevFilters === "object" &&
        prevFilters !== null &&
        "trashed" in prevFilters &&
        prevFilters.trashed === trashed
        ? previous
        : undefined;
    },
  });
  return (
    <section className="grid gap-4">
      <SectionHeader
        title="Prompts salvos"
        action={canWrite ? <Button onClick={() => setEditor({})}>Criar prompt</Button> : undefined}
      />
      {canWrite && !trashed ? (
        <div className="flex flex-wrap gap-2">
          {starters.map((starter) => (
            <Button key={starter.name} variant="secondary" onClick={() => setEditor({ starter })}>
              {starter.name}
            </Button>
          ))}
        </div>
      ) : null}
      <div className="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto]">
        <Field label="Buscar prompts">
          <Input
            type="search"
            maxLength={200}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label="Dono">
          <Select
            value={scope}
            onChange={(event) => {
              const value = event.target.value;
              setScope(value === "organization" || value === "personal" ? value : "all");
            }}
          >
            <option value="all">Todos</option>
            <option value="personal">Meus</option>
            <option value="organization">Clínica</option>
          </Select>
        </Field>
        <Button variant="secondary" aria-pressed={trashed} onClick={() => setTrashed(!trashed)}>
          Lixeira
        </Button>
      </div>
      <LibraryError
        error={rows.error ?? write.error}
        message={
          rows.error
            ? "Não foi possível carregar os prompts."
            : "Não foi possível salvar a alteração no prompt."
        }
        onRetry={rows.error ? () => void rows.refetch() : undefined}
      />
      {rows.isPending && !rows.data ? <CardsSkeleton label="Carregando prompts" /> : null}
      {rows.isFetching && rows.data ? (
        <output className="text-xs text-clinical-muted">Atualizando prompts…</output>
      ) : null}
      {!rows.isPending && rows.data?.length === 0 ? (
        <EmptyState>
          <p>Nenhum prompt encontrado.</p>
          {deferred || scope !== "all" || trashed ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSearch("");
                setScope("all");
                setTrashed(false);
              }}
            >
              Limpar filtros
            </Button>
          ) : canWrite ? (
            <Button variant="secondary" onClick={() => setEditor({})}>
              Criar primeiro prompt
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {rows.data?.map((item) => (
          <LibraryCard key={item.id}>
            <p className="text-xs text-clinical-muted">
              {item.scope === "organization" ? "Clínica" : "Pessoal"}
            </p>
            <h3 className="font-semibold">{item.name}</h3>
            {item.description ? (
              <p className="text-sm text-clinical-muted">{item.description}</p>
            ) : null}
            <details className="text-sm">
              <summary className="cursor-pointer text-clinical-muted">Ver texto do prompt</summary>
              <p className="mt-2 whitespace-pre-wrap break-words">{item.body}</p>
            </details>
            <div className="flex flex-wrap items-center gap-2">
              {trashed ? (
                canManage(item) ? (
                  <Button
                    variant="secondary"
                    disabled={write.isPending}
                    onClick={() =>
                      write.mutate({
                        run: () => restoreLibraryPrompt(item.id),
                        success: "Prompt restaurado para a biblioteca.",
                      })
                    }
                  >
                    Restaurar
                  </Button>
                ) : null
              ) : (
                <>
                  {canWrite ? (
                    <Link
                      className="btn-primary inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-clinical-primary"
                      to="/chat"
                      search={{ promptId: item.id }}
                    >
                      Usar no Assistente Clínico
                    </Link>
                  ) : null}
                  {canManage(item) ? (
                    <Button variant="ghost" onClick={() => setEditor({ item })}>
                      Editar
                    </Button>
                  ) : null}
                  {canManage(item) && item.scope === "personal" ? (
                    <Button
                      variant="ghost"
                      disabled={write.isPending}
                      onClick={() =>
                        write.mutate({
                          run: () => updateLibraryPrompt(item.id, { scope: "organization" }),
                        })
                      }
                    >
                      Tornar da organização
                    </Button>
                  ) : null}
                  {canManage(item) ? (
                    <Button variant="ghost" onClick={() => setRemove(item)}>
                      Enviar para lixeira
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          </LibraryCard>
        ))}
      </div>
      {canWrite && (createOpen || editor) ? (
        <PromptEditor
          item={editor?.item}
          starter={editor?.starter}
          onClose={() => {
            setEditor(undefined);
            closeCreate();
          }}
        />
      ) : null}
      {remove ? (
        <LibraryRemoveDialog
          name={remove.name}
          action="Enviar para lixeira"
          onClose={() => setRemove(undefined)}
          onConfirm={() => trashLibraryPrompt(remove.id)}
        />
      ) : null}
      <div className="border-t border-clinical-border pt-4">
        <MemoriesSection createOpen={false} closeCreate={() => undefined} />
      </div>
    </section>
  );
}

function PromptEditor({
  item,
  starter,
  onClose,
}: {
  item: SavedPrompt | undefined;
  starter: (typeof starters)[number] | undefined;
  onClose: () => void;
}) {
  const write = useLibraryWrite();
  const [name, setName] = useState(item?.name ?? starter?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [body, setBody] = useState(item?.body ?? starter?.body ?? "");
  const [scope, setScope] = useState<LibraryScope>(item?.scope ?? "personal");
  return (
    <LibraryDialog
      title={item ? "Editar prompt" : "Criar prompt"}
      onClose={onClose}
      busy={write.isPending}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = {
            name: name.trim(),
            description: description.trim(),
            body: body.trim(),
            scope,
          };
          write.mutate({
            run: () => (item ? updateLibraryPrompt(item.id, data) : createLibraryPrompt(data)),
            complete: onClose,
          });
        }}
      >
        <Field label="Nome">
          <Input
            required
            maxLength={160}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field label="Descrição">
          <Input
            maxLength={500}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </Field>
        <Field label="Texto do prompt">
          <Textarea
            required
            rows={7}
            maxLength={12000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
          />
        </Field>
        <ScopeField value={scope} onChange={setScope} />
        <LibraryError error={write.error} />
        <Button
          className="justify-self-end"
          disabled={!name.trim() || !body.trim() || write.isPending}
        >
          Salvar prompt
        </Button>
      </form>
    </LibraryDialog>
  );
}

export function LibraryPromptsPage() {
  return (
    <div className="grid gap-5 text-clinical-text">
      <nav aria-label="Biblioteca">
        <Link className="text-sm text-clinical-primary underline underline-offset-4" to="/library">
          Voltar à biblioteca clínica
        </Link>
      </nav>
      <PromptsSection createOpen={false} closeCreate={() => undefined} />
    </div>
  );
}
