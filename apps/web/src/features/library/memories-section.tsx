import { DropdownMenu, DropdownMenuItem } from "@pluma/ui";
import { useQuery } from "@tanstack/react-query";
import { Ellipsis } from "lucide-react";
import { useState } from "react";
import type { AssistantMemory, LibraryScope } from "@pluma/contracts/clinical/library";
import {
  Button,
  EmptyState,
  Field,
  Input,
  SectionHeader,
  Textarea,
} from "../../components/ui/primitives";
import {
  createLibraryMemory,
  deleteLibraryMemory,
  listLibraryMemories,
  updateLibraryMemory,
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
import { CardsSkeleton } from "../ui-feedback";

export function MemoriesSection({ createOpen, closeCreate }: LibrarySectionProps) {
  const { canWrite, canManage } = useLibraryAccess();
  const key = useLibraryKey();
  const write = useLibraryWrite();
  const [editor, setEditor] = useState<{ item?: AssistantMemory }>();
  const [remove, setRemove] = useState<AssistantMemory>();
  const rows = useQuery({ queryKey: [...key, "memories"], queryFn: listLibraryMemories });
  return (
    <section className="grid gap-4">
      <SectionHeader
        title="Memórias do assistente"
        description="Instruções de escrita que o assistente usa enquanto estiverem ativas."
        action={canWrite ? <Button onClick={() => setEditor({})}>Nova memória</Button> : undefined}
      />
      <LibraryError
        error={rows.error ?? write.error}
        message={
          rows.error ? "Não foi possível carregar a lista." : "Não foi possível salvar a alteração."
        }
        onRetry={rows.error ? () => void rows.refetch() : undefined}
      />
      {rows.isPending ? <CardsSkeleton label="Carregando memórias" /> : null}
      {!rows.isPending && rows.data?.length === 0 ? (
        <EmptyState>
          <p>Nenhuma instrução cadastrada.</p>
          {canWrite ? (
            <Button variant="secondary" onClick={() => setEditor({})}>
              Criar primeira memória
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2">
        {rows.data?.map((item) => (
          <LibraryCard
            key={item.id}
            onOpen={canManage(item) ? () => setEditor({ item }) : undefined}
          >
            <p className="text-xs text-clinical-muted">
              {item.scope === "organization" ? "Clínica" : "Pessoal"} ·{" "}
              {item.active ? "Ativa" : "Inativa"}
            </p>
            <h3 className="font-semibold">
              {canManage(item) ? (
                <button
                  type="button"
                  className="inline-flex min-h-10 items-center rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                  onClick={() => setEditor({ item })}
                >
                  {item.title}
                </button>
              ) : (
                item.title
              )}
            </h3>
            <p className="whitespace-pre-wrap break-words text-sm">{item.instruction}</p>
            {canManage(item) ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  aria-pressed={item.active}
                  disabled={write.isPending}
                  onClick={() =>
                    write.mutate({
                      run: () => updateLibraryMemory(item.id, { active: !item.active }),
                    })
                  }
                >
                  {item.active ? "Desativar" : "Ativar"}
                </Button>
                <DropdownMenu
                  label={`Mais ações da memória ${item.title}`}
                  align="start"
                  trigger={<Ellipsis size={19} aria-hidden="true" />}
                  triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                >
                  <DropdownMenuItem onClick={() => setRemove(item)}>Remover</DropdownMenuItem>
                </DropdownMenu>
              </div>
            ) : null}
          </LibraryCard>
        ))}
      </div>
      {canWrite && (createOpen || editor) ? (
        <MemoryEditor
          item={editor?.item}
          onClose={() => {
            setEditor(undefined);
            closeCreate();
          }}
        />
      ) : null}
      {remove ? (
        <LibraryRemoveDialog
          name={remove.title}
          action="Remover memória"
          onClose={() => setRemove(undefined)}
          onConfirm={() => deleteLibraryMemory(remove.id)}
        />
      ) : null}
    </section>
  );
}

function MemoryEditor({
  item,
  onClose,
}: {
  item: AssistantMemory | undefined;
  onClose: () => void;
}) {
  const write = useLibraryWrite();
  const [title, setTitle] = useState(item?.title ?? "");
  const [instruction, setInstruction] = useState(item?.instruction ?? "");
  const [scope, setScope] = useState<LibraryScope>(item?.scope ?? "personal");
  const [active, setActive] = useState(item?.active ?? true);
  return (
    <LibraryDialog
      title={item ? "Editar memória" : "Nova memória"}
      onClose={onClose}
      busy={write.isPending}
      dirty={
        title !== (item?.title ?? "") ||
        instruction !== (item?.instruction ?? "") ||
        scope !== (item?.scope ?? "personal") ||
        active !== (item?.active ?? true)
      }
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const data = { title: title.trim(), instruction: instruction.trim(), scope, active };
          write.mutate({
            run: () => (item ? updateLibraryMemory(item.id, data) : createLibraryMemory(data)),
            complete: onClose,
          });
        }}
      >
        <Field label="Título">
          <Input
            required
            maxLength={160}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
        </Field>
        <Field label="Instrução">
          <Textarea
            required
            maxLength={4000}
            placeholder="Ex.: Escrever evolução em tópicos objetivos"
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
          />
        </Field>
        <ScopeField value={scope} onChange={setScope} />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
          />
          Ativar instrução
        </label>
        <LibraryError error={write.error} />
        <Button
          className="justify-self-end"
          disabled={!title.trim() || !instruction.trim() || write.isPending}
        >
          Salvar memória
        </Button>
      </form>
    </LibraryDialog>
  );
}
