import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DropdownMenu, DropdownMenuItem, runOptimistic, useToast } from "@pluma/ui";
import { ArrowDown, ArrowUp, Ellipsis, Star } from "lucide-react";
import { useCallback, useDeferredValue, useId, useRef, useState } from "react";
import { clinicalVisitTypes, type DocumentTemplate } from "@pluma/contracts/clinical/library";
import type { RichTextContent } from "@pluma/contracts/consultation";
import { newId } from "@pluma/shared/ids";
import {
  clinicalTemplateFields,
  clinicalTemplateFieldKinds,
  type ClinicalTemplateFieldKind,
  countClinicalTemplateFields,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import type { Editor } from "@tiptap/react";
import {
  workflowChoices,
  workflowEditor,
  encodeWorkflow,
  createTemplateSection,
  createTemplateSections,
  readTemplateSections,
  writeTemplateDocument,
  protectClinicalTemplate,
  moveTemplateSection,
  updateTemplateSection,
  type TemplateSection as Block,
} from "@pluma/client-runtime/template-sections";
import { snapshotIsDirty } from "../../components/modal-discard";
import { getAccessEpoch } from "../../lib/access-scope";
import {
  ClinicalEditor,
  flushClinicalEditor,
  type ClinicalEditorVariable,
} from "../../components/clinical-editor";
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
  createLibraryTemplate,
  listLibraryTemplates,
  restoreLibraryTemplate,
  trashLibraryTemplate,
  updateLibraryTemplate,
} from "../../lib/api/library";
import { CLINICAL_TEMPLATE_VARIABLES } from "@pluma/client-runtime/template-sections";
import {
  LibraryCard,
  LibraryDialog,
  LibraryError,
  LibraryRemoveDialog,
  type LibrarySectionProps,
  useLibraryAccess,
  useLibraryKey,
  useLibraryWrite,
} from "./library-controls";
import { CardsSkeleton } from "../ui-feedback";

const templateVariableLabels: Partial<
  Record<(typeof CLINICAL_TEMPLATE_VARIABLES)[number]["key"], string>
> = {
  "paciente.idade": "Idade",
  "paciente.nascimento": "Nascimento",
  "paciente.cpf": "CPF",
  alergias: "Alergias",
};

const templateVariables: readonly ClinicalEditorVariable[] = CLINICAL_TEMPLATE_VARIABLES.map(
  ({ key, label }) => ({ key, label: templateVariableLabels[key] ?? label }),
);

export function TemplatesSection({ createOpen, closeCreate }: LibrarySectionProps) {
  const { canWrite, canManage } = useLibraryAccess();
  const key = useLibraryKey();
  const write = useLibraryWrite();
  const client = useQueryClient();
  const { toast } = useToast();
  const [pendingFavorites, setPendingFavorites] = useState<ReadonlySet<string>>(new Set());
  // Optimistic favorite (details #23): the star flips at once, persistence
  // runs in the background, and a failure rolls the star back with a visible
  // error. Reversible and non-clinical; signing/issuing never work this way.
  const toggleFavorite = (item: DocumentTemplate) => {
    if (pendingFavorites.has(item.id)) return;
    const epoch = getAccessEpoch();
    setPendingFavorites((current) => new Set(current).add(item.id));
    void runOptimistic({
      apply: () => {
        const snapshot = client.getQueriesData<DocumentTemplate[]>({
          queryKey: [...key, "templates"],
        });
        client.setQueriesData<DocumentTemplate[]>({ queryKey: [...key, "templates"] }, (current) =>
          current?.map((row) =>
            row.id === item.id ? { ...row, isFavorite: !item.isFavorite } : row,
          ),
        );
        return snapshot;
      },
      rollback: (snapshot) => {
        // Never re-populate cleared private cache after vault lock or sign-out.
        if (getAccessEpoch() !== epoch) return;
        for (const [queryKey, data] of snapshot) client.setQueryData(queryKey, data);
      },
      persist: async () => {
        await updateLibraryTemplate(item.id, { isFavorite: !item.isFavorite });
        if (getAccessEpoch() === epoch) {
          await client.invalidateQueries({ queryKey: key });
        }
      },
      onError: () => {
        if (getAccessEpoch() !== epoch) return;
        toast({
          title: "Não foi possível atualizar o favorito. A alteração foi desfeita.",
          tone: "danger",
        });
      },
    }).finally(() =>
      setPendingFavorites((current) => {
        const next = new Set(current);
        next.delete(item.id);
        return next;
      }),
    );
  };
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [specialty, setSpecialty] = useState("");
  const [favorites, setFavorites] = useState(false);
  const [sort, setSort] = useState<"recent" | "most-used">("recent");
  const [trashed, setTrashed] = useState(false);
  const [editor, setEditor] = useState<{ item?: DocumentTemplate; preview?: boolean }>();
  const [remove, setRemove] = useState<DocumentTemplate>();
  const deferred = useDeferredValue(search);
  const filters = {
    search: deferred,
    category,
    specialty,
    favorites: favorites && !trashed,
    sort,
    trashed,
  };
  const base = useQuery({ queryKey: [...key, "templates"], queryFn: () => listLibraryTemplates() });
  const filtered = useQuery({
    queryKey: [...key, "templates", filters],
    queryFn: () => listLibraryTemplates(filters),
    // Keep the previous cards while filtering instead of blanking the list;
    // never across an access-scope (epoch) or trash-view change.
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
    enabled: Boolean(
      deferred || category || specialty || favorites || trashed || sort !== "recent",
    ),
  });
  const rows = filtered.isEnabled ? filtered : base;
  const categories = [...new Set(base.data?.map((item) => item.category))].toSorted((a, b) =>
    a.localeCompare(b, "pt-BR"),
  );
  const specialties = [
    ...new Set(base.data?.map((item) => item.specialty).filter(Boolean)),
  ].toSorted((a, b) => a.localeCompare(b, "pt-BR"));
  return (
    <section className="grid gap-4">
      <SectionHeader
        title="Modelos de documento"
        action={canWrite ? <Button onClick={() => setEditor({})}>Novo modelo</Button> : undefined}
      />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Field label="Buscar modelos">
          <Input
            type="search"
            value={search}
            maxLength={200}
            onChange={(event) => setSearch(event.target.value)}
          />
        </Field>
        <Field label="Categoria">
          <Select value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">Todas</option>
            {categories.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </Select>
        </Field>
        <Field label="Especialidade">
          <Select value={specialty} onChange={(event) => setSpecialty(event.target.value)}>
            <option value="">Todas</option>
            {specialties.map((value) => (
              <option key={value}>{value}</option>
            ))}
          </Select>
        </Field>
        <Field label="Ordenar por">
          <Select
            value={sort}
            onChange={(event) =>
              setSort(event.target.value === "most-used" ? "most-used" : "recent")
            }
          >
            <option value="recent">Recentes</option>
            <option value="most-used">Mais usados</option>
          </Select>
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          aria-pressed={favorites && !trashed}
          onClick={() => {
            setTrashed(false);
            setFavorites(!favorites || trashed);
          }}
        >
          Favoritos
        </Button>
        <Button
          variant="secondary"
          aria-pressed={trashed}
          onClick={() => {
            setTrashed(!trashed);
            setCategory("");
            setSpecialty("");
          }}
        >
          Lixeira
        </Button>
      </div>
      <LibraryError
        error={rows.error ?? write.error}
        message={
          rows.error
            ? "Não foi possível carregar os modelos."
            : "Não foi possível salvar a alteração no modelo."
        }
        onRetry={rows.error ? () => void rows.refetch() : undefined}
      />
      {rows.isPending && !rows.data ? (
        <CardsSkeleton
          label="Carregando modelos"
          className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3"
        />
      ) : null}
      {rows.isFetching && rows.data ? (
        <output className="text-xs text-clinical-muted">Atualizando modelos…</output>
      ) : null}
      {!rows.isPending && rows.data?.length === 0 ? (
        <EmptyState>
          <p>Nenhum modelo encontrado.</p>
          {deferred || category || specialty || favorites || trashed || sort !== "recent" ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSearch("");
                setCategory("");
                setSpecialty("");
                setFavorites(false);
                setTrashed(false);
                setSort("recent");
              }}
            >
              Limpar filtros
            </Button>
          ) : canWrite ? (
            <Button variant="secondary" onClick={() => setEditor({})}>
              Criar primeiro modelo
            </Button>
          ) : null}
        </EmptyState>
      ) : null}
      {rows.data?.some((item) => item.purposeTemplate || item.category === "Documento") ? (
        <p className="text-xs text-clinical-muted">
          Modelos de finalidade fixa devem ser usados pelo formulário específico do atendimento.
          Modelos de texto da categoria Documento são para registro interno e não estabelecem
          finalidade de emissão.
        </p>
      ) : null}
      <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
        {rows.data?.map((item) => {
          const manage = canWrite && (item.isBuiltin || canManage(item));
          return (
            <LibraryCard
              key={item.id}
              onOpen={trashed ? undefined : () => setEditor({ item, preview: true })}
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs text-clinical-muted">
                    {[item.category, item.specialty].filter(Boolean).join(" · ")}
                  </p>
                  <h3 className="mt-1 font-semibold">
                    {trashed ? (
                      item.title
                    ) : (
                      <button
                        type="button"
                        className="inline-flex min-h-10 items-center rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-clinical-primary"
                        onClick={() => setEditor({ item, preview: true })}
                      >
                        {item.title}
                      </button>
                    )}
                  </h3>
                </div>
                {canWrite && !trashed ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={
                      item.isFavorite ? "Remover dos favoritos" : "Adicionar aos favoritos"
                    }
                    aria-pressed={item.isFavorite}
                    aria-busy={pendingFavorites.has(item.id)}
                    disabled={pendingFavorites.has(item.id)}
                    onClick={() => toggleFavorite(item)}
                  >
                    <Star
                      size={18}
                      className={
                        item.isFavorite ? "fill-clinical-warning text-clinical-warning" : ""
                      }
                    />
                  </Button>
                ) : null}
              </div>
              {item.description ? (
                <p className="text-sm text-clinical-muted">{item.description}</p>
              ) : null}
              {item.purposeTemplate && (
                <p className="text-xs text-clinical-info-ink">
                  Modelo de finalidade fixa · v{item.purposeTemplate.version}
                </p>
              )}
              {item.isDefault && !trashed ? (
                <p className="text-xs font-semibold text-clinical-primary">Modelo padrão</p>
              ) : null}
              <div className="flex flex-wrap gap-1">
                {trashed ? (
                  manage ? (
                    <Button
                      variant="secondary"
                      disabled={write.isPending}
                      onClick={() =>
                        write.mutate({
                          run: () => restoreLibraryTemplate(item.id),
                          success: "Modelo restaurado para a biblioteca.",
                        })
                      }
                    >
                      Restaurar
                    </Button>
                  ) : null
                ) : manage || (canWrite && !item.purposeTemplate) ? (
                  <DropdownMenu
                    label={`Mais ações do modelo ${item.title}`}
                    align="start"
                    trigger={<Ellipsis size={19} aria-hidden="true" />}
                    triggerClassName="grid size-10 place-items-center border border-clinical-border-strong bg-clinical-surface hover:bg-clinical-surface-subtle lg:size-8"
                  >
                    {manage && !item.purposeTemplate ? (
                      <DropdownMenuItem onClick={() => setEditor({ item })}>
                        Editar
                      </DropdownMenuItem>
                    ) : null}
                    {canWrite && !item.purposeTemplate ? (
                      <DropdownMenuItem
                        disabled={write.isPending}
                        onClick={() =>
                          write.mutate({
                            run: () =>
                              updateLibraryTemplate(item.id, { isDefault: !item.isDefault }),
                          })
                        }
                      >
                        {item.isDefault ? "Remover padrão" : "Definir como padrão"}
                      </DropdownMenuItem>
                    ) : null}
                    {manage && item.scope === "personal" ? (
                      <DropdownMenuItem
                        disabled={write.isPending}
                        onClick={() =>
                          write.mutate({
                            run: () => updateLibraryTemplate(item.id, { scope: "organization" }),
                          })
                        }
                      >
                        Tornar da clínica
                      </DropdownMenuItem>
                    ) : null}
                    {manage ? (
                      <DropdownMenuItem onClick={() => setRemove(item)}>
                        Enviar para lixeira
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenu>
                ) : null}
              </div>
            </LibraryCard>
          );
        })}
      </div>
      {editor?.preview && editor.item ? (
        <LibraryDialog title={editor.item.title} onClose={() => setEditor(undefined)}>
          <TemplatePreview value={editor.item.contentJson} label={editor.item.title} />
        </LibraryDialog>
      ) : null}
      {canWrite && (createOpen || (editor && !editor.preview)) ? (
        <TemplateEditor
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
          action="Enviar para lixeira"
          onClose={() => setRemove(undefined)}
          onConfirm={() => trashLibraryTemplate(remove.id)}
        />
      ) : null}
    </section>
  );
}

function TemplatePreview({ value, label }: { value: RichTextContent; label: string }) {
  return (
    <ClinicalEditor
      value={value}
      onChange={() => undefined}
      editable={false}
      compact
      ariaLabel={label}
    />
  );
}

type TemplateDraft =
  | { mode: "rich"; document: RichTextContent }
  | { mode: "sections"; document: RichTextContent; blocks: Block[] };

function appendSectionVariable(blocks: Block[], variable: string): Block[] {
  const index = blocks.length - 1;
  const block = blocks[index];
  if (!block) return [{ ...createTemplateSection(newId()), body: variable }];
  const body = block.body ? block.body + "\n" + variable : variable;
  if (block.body !== block.originalBody) return blocks.with(index, { ...block, body });
  return blocks.with(index, {
    ...block,
    body,
    originalBody: body,
    nodes: [...block.nodes, { type: "paragraph", content: [{ type: "text", text: variable }] }],
  });
}

function TemplateEditor({
  item,
  onClose,
}: {
  item: DocumentTemplate | undefined;
  onClose: () => void;
}) {
  const write = useLibraryWrite();
  const [title, setTitle] = useState(item?.title ?? "");
  const [category, setCategory] = useState(item?.category ?? "Anamnese");
  const [specialty, setSpecialty] = useState(item?.specialty ?? "Geral");
  const [workflow, setWorkflowValue] = useState(() => workflowEditor(item?.workflow));
  const [workflowChanged, setWorkflowChanged] = useState(false);
  const setWorkflow = (next: typeof workflow) => {
    setWorkflowValue(next);
    setWorkflowChanged(true);
  };
  const [description, setDescription] = useState(item?.description ?? "");
  const [draft, setDraft] = useState<TemplateDraft>(() => ({
    mode: "rich",
    document: item?.contentJson ?? writeTemplateDocument(createTemplateSections(newId)),
  }));
  const [fieldLabel, setFieldLabel] = useState("");
  const [fieldKind, setFieldKind] = useState<ClinicalTemplateFieldKind>("narrative");
  const [fieldInstruction, setFieldInstruction] = useState("");
  const [editorEdited, setEditorEdited] = useState(false);
  const formId = useId();
  const editorRef = useRef<Editor | null>(null);
  const captureEditor = useCallback((editor: Editor | null) => {
    editorRef.current = editor;
  }, []);
  const contentJson =
    draft.mode === "sections"
      ? writeTemplateDocument(draft.blocks, draft.document)
      : draft.document;
  const fields = clinicalTemplateFields(contentJson);
  const hasContent =
    fields.length > 0 ||
    richTextToPlainText(contentJson).trim() ||
    contentJson.content?.some(
      (node) => node && typeof node === "object" && !Array.isArray(node) && node.type === "table",
    );
  const validFields =
    fields.length === countClinicalTemplateFields(contentJson) &&
    new Set(fields.map(({ id }) => id)).size === fields.length;
  const [initialSnapshot] = useState(() => ({
    title,
    category,
    specialty,
    description,
    workflow,
    contentJson,
  }));
  const dirty =
    editorEdited ||
    fieldLabel !== "" ||
    fieldInstruction !== "" ||
    snapshotIsDirty(initialSnapshot, {
      title,
      category,
      specialty,
      description,
      workflow,
      contentJson,
    });
  const canSave = Boolean(
    !write.isPending && title.trim() && category.trim() && hasContent && validFields,
  );

  function switchMode(mode: TemplateDraft["mode"]) {
    if (mode === draft.mode) return;
    const flushed = draft.mode === "rich" ? flushClinicalEditor(editorRef.current) : null;
    const currentContent = flushed ?? contentJson;
    if (mode === "sections" && clinicalTemplateFields(currentContent).length) return;
    if (mode === "rich") {
      setDraft({ mode, document: currentContent });
    } else {
      const blocks = readTemplateSections(currentContent.content, newId);
      setDraft({
        mode,
        document: currentContent,
        blocks: blocks.length ? blocks : [createTemplateSection(newId())],
      });
    }
  }

  const setBlocks = (update: (blocks: Block[]) => Block[]) =>
    setDraft((current) =>
      current.mode === "sections" ? { ...current, blocks: update(current.blocks) } : current,
    );
  const change = (key: string, patch: Pick<Block, "title"> | Pick<Block, "body">) =>
    setBlocks((current) => updateTemplateSection(current, key, patch));
  const reorder = (key: string, offset: number) =>
    setBlocks((current) => moveTemplateSection(current, key, offset));
  return (
    <LibraryDialog
      title={item ? "Editar modelo" : "Novo modelo"}
      onClose={onClose}
      busy={write.isPending}
      dirty={dirty}
    >
      <div className="grid gap-4">
        <form
          id={formId}
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const flushed = draft.mode === "rich" ? flushClinicalEditor(editorRef.current) : null;
            const latestContent = flushed ?? contentJson;
            const latestFields = clinicalTemplateFields(latestContent);
            const latestHasContent =
              latestFields.length > 0 ||
              richTextToPlainText(latestContent).trim() ||
              latestContent.content?.some(
                (node) =>
                  node && typeof node === "object" && !Array.isArray(node) && node.type === "table",
              );
            const latestValidFields =
              latestFields.length === countClinicalTemplateFields(latestContent) &&
              new Set(latestFields.map(({ id }) => id)).size === latestFields.length;
            if (
              write.isPending ||
              !title.trim() ||
              !category.trim() ||
              !latestHasContent ||
              !latestValidFields
            )
              return;
            const data = {
              title: title.trim(),
              ...((!item || workflowChanged) && { workflow: encodeWorkflow(workflow) }),
              category: category.trim(),
              specialty: specialty.trim(),
              description: description.trim(),
              contentJson: protectClinicalTemplate(latestContent),
            };
            write.mutate({
              run: () =>
                item
                  ? updateLibraryTemplate(item.id, {
                      ...data,
                      ...(item.contentRevision && {
                        expectedContentRevision: item.contentRevision,
                      }),
                    })
                  : createLibraryTemplate({
                      ...data,
                      isDefault: false,
                      isFavorite: false,
                      scope: "personal",
                    }),
              complete: onClose,
            });
          }}
        >
          <Field label="Uso do modelo">
            <Select
              value={workflow.kind}
              onChange={(e) =>
                setWorkflow({
                  ...workflow,
                  kind: workflowChoices.find(([id]) => id === e.target.value)?.[0] ?? "evolution",
                })
              }
            >
              {workflowChoices.map(([id, text]) => (
                <option key={id} value={id}>
                  {text}
                </option>
              ))}
            </Select>
          </Field>
          {(workflow.kind === "evolution" || workflow.kind === "plan") && (
            <fieldset>
              <legend>Tipos de consulta (nenhum = todos)</legend>
              {clinicalVisitTypes.map(([id, text]) => (
                <label className="mr-3 inline-flex gap-1" key={id}>
                  <input
                    type="checkbox"
                    checked={workflow.visits.includes(id)}
                    onChange={(e) =>
                      setWorkflow({
                        ...workflow,
                        visits: e.target.checked
                          ? [...workflow.visits, id]
                          : workflow.visits.filter((v) => v !== id),
                      })
                    }
                  />
                  {text}
                </label>
              ))}
            </fieldset>
          )}
          {workflow.kind === "phrase" && (
            <Field label="Campo da frase">
              <Select
                value={workflow.target}
                onChange={(e) => {
                  const target = e.target.value;
                  if (target === "evolution" || target === "assessment" || target === "plan")
                    setWorkflow({ ...workflow, target });
                }}
              >
                <option value="evolution">Evolução</option>
                <option value="assessment">Avaliação</option>
                <option value="plan">Conduta</option>
              </Select>
            </Field>
          )}
          {(workflow.kind === "phrase" || workflow.kind === "plan") && (
            <Field label="Atalho da biblioteca">
              <Input
                placeholder=";conduta_geral"
                value={workflow.shortcut}
                required={workflow.kind === "phrase"}
                pattern=";[a-z0-9_\-]{1,40}"
                onChange={(e) => setWorkflow({ ...workflow, shortcut: e.target.value })}
              />
            </Field>
          )}
          {workflow.kind === "exam_request" && (
            <Field label="Exames do modelo (um por linha)">
              <Textarea
                required
                value={workflow.exams}
                onChange={(e) => setWorkflow({ ...workflow, exams: e.target.value })}
              />
            </Field>
          )}
          <Field label="Título">
            <Input
              required
              maxLength={200}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Categoria">
              <Input
                required
                maxLength={120}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              />
            </Field>
            <Field label="Especialidade">
              <Input
                maxLength={120}
                value={specialty}
                onChange={(event) => setSpecialty(event.target.value)}
              />
            </Field>
          </div>
          <Field label="Descrição">
            <Textarea
              maxLength={500}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </Field>
        </form>
        <fieldset className="flex flex-wrap gap-1" aria-label="Modo de edição">
          <Button
            type="button"
            size="sm"
            variant={draft.mode === "rich" ? "primary" : "secondary"}
            aria-pressed={draft.mode === "rich"}
            onClick={() => switchMode("rich")}
          >
            Editor completo
          </Button>
          <Button
            type="button"
            size="sm"
            variant={draft.mode === "sections" ? "primary" : "secondary"}
            disabled={fields.length > 0}
            aria-pressed={draft.mode === "sections"}
            onClick={() => switchMode("sections")}
          >
            Por seções
          </Button>
        </fieldset>
        <fieldset className="flex flex-wrap gap-1">
          <legend className="mb-1 text-xs font-medium text-clinical-text">
            Variáveis do modelo
          </legend>
          {templateVariables.map(({ key, label }) => (
            <Button
              key={key}
              type="button"
              variant="secondary"
              size="sm"
              title={`{{${key}}}`}
              onClick={() => {
                const variable = `{{${key}}}`;
                if (draft.mode === "rich")
                  editorRef.current?.chain().focus().insertContent(variable).run();
                else setBlocks((blocks) => appendSectionVariable(blocks, variable));
              }}
            >
              {label}
            </Button>
          ))}
        </fieldset>
        {draft.mode === "rich" && (
          <fieldset className="grid gap-2 rounded-lg border border-clinical-border p-3">
            <legend className="px-1 text-sm font-medium">Campos preenchidos pela IA</legend>
            <p className="text-sm text-clinical-muted">
              O texto normal é fixo para a geração. Variáveis são preenchidas pelos dados do
              prontuário; somente campos IA recebem texto gerado. Posicione o cursor onde deseja
              inserir um campo.
            </p>
            <Field label="Nome do campo">
              <Input
                value={fieldLabel}
                maxLength={120}
                onChange={(event) => setFieldLabel(event.target.value)}
                placeholder="Ex.: História da doença atual"
              />
            </Field>
            <Field label="Tipo de conteúdo">
              <Select
                value={fieldKind}
                onChange={(event) => {
                  const value = clinicalTemplateFieldKinds.find(
                    (kind) => kind === event.target.value,
                  );
                  if (value) setFieldKind(value);
                }}
              >
                <option value="narrative">Narrativa clínica</option>
                <option value="observation">Achado clínico</option>
                <option value="measurement">Medida ou valor</option>
                <option value="result">Resultado de exame</option>
                <option value="status">Estado ou presença/ausência</option>
              </Select>
            </Field>
            <Field label="Como a IA deve preencher">
              <Textarea
                value={fieldInstruction}
                maxLength={2000}
                onChange={(event) => setFieldInstruction(event.target.value)}
                placeholder="Ex.: Descreva início, duração e evolução dos sintomas relatados, sem presumir dados ausentes."
              />
            </Field>
            <Button
              type="button"
              variant="secondary"
              disabled={!fieldLabel.trim() || !fieldInstruction.trim()}
              onClick={() => {
                if (
                  editorRef.current
                    ?.chain()
                    .focus()
                    .insertContent({
                      type: "clinicalTemplateField",
                      attrs: {
                        id: newId(),
                        label: fieldLabel.trim(),
                        instruction: fieldInstruction.trim(),
                        kind: fieldKind,
                      },
                    })
                    .run()
                ) {
                  setFieldLabel("");
                  setFieldInstruction("");
                }
              }}
            >
              Inserir campo IA
            </Button>
            {!validFields && (
              <p role="alert" className="text-sm text-clinical-danger-ink">
                Remova e reinsira campos IA duplicados ou inválidos.
              </p>
            )}
            {fields.length > 0 && (
              <p className="text-xs text-clinical-muted">
                {fields.length} campo(s) IA. Para alterar as instruções de um campo, remova-o e
                insira novamente.
              </p>
            )}
          </fieldset>
        )}
        {draft.mode === "rich" ? (
          <ClinicalEditor
            value={draft.document}
            onChange={(document) => setDraft({ mode: "rich", document })}
            onEdit={() => {
              // Synchronous dirty flag: onChange is debounced, so Esc right
              // after typing must still ask before discarding.
              setEditorEdited(true);
              if (!hasContent) flushClinicalEditor(editorRef.current);
            }}
            onReady={captureEditor}
            variables={templateVariables}
            placeholder="Monte a estrutura do modelo com títulos, listas, tabelas e variáveis {{...}}."
            ariaLabel="Conteúdo do modelo"
            compact
          />
        ) : (
          <>
            <fieldset className="grid gap-3">
              <legend className="mb-2 font-semibold">Seções do documento</legend>
              {draft.blocks.map((block, index) => (
                <div
                  key={block.key}
                  className="grid gap-2 rounded-lg border border-clinical-border p-3"
                >
                  <Field label={`Título da seção ${index + 1}`}>
                    <Input
                      maxLength={200}
                      value={block.title}
                      onChange={(event) => change(block.key, { title: event.target.value })}
                    />
                  </Field>
                  <Field label="Texto da seção">
                    <Textarea
                      maxLength={12000}
                      value={block.body}
                      onChange={(event) => change(block.key, { body: event.target.value })}
                    />
                  </Field>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Subir seção ${index + 1}`}
                      disabled={index === 0}
                      onClick={() => reorder(block.key, -1)}
                    >
                      <ArrowUp size={16} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Descer seção ${index + 1}`}
                      disabled={index === draft.blocks.length - 1}
                      onClick={() => reorder(block.key, 1)}
                    >
                      <ArrowDown size={16} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={draft.blocks.length === 1}
                      onClick={() =>
                        setBlocks((current) => current.filter((entry) => entry.key !== block.key))
                      }
                    >
                      Remover seção
                    </Button>
                  </div>
                </div>
              ))}
              <Button
                className="justify-self-start"
                type="button"
                variant="secondary"
                onClick={() => setBlocks((current) => [...current, createTemplateSection(newId())])}
              >
                Adicionar seção
              </Button>
            </fieldset>
            <h3 className="font-semibold">Prévia</h3>
            <TemplatePreview value={contentJson} label="Prévia do modelo" />
          </>
        )}
        <LibraryError error={write.error} />
        <Button type="submit" form={formId} className="justify-self-end" disabled={!canSave}>
          Salvar modelo
        </Button>
      </div>
    </LibraryDialog>
  );
}
