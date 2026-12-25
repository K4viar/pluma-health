import { useClinicalAlert } from "../clinical-alert";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { Schema } from "effect";
import { roleHasPermission } from "@pluma/contracts/permissions";
import {
  clinicalVisitTypes,
  documentTemplateSchema,
  savedPromptSchema,
  assistantMemorySchema,
  knowledgeDocumentSchema,
  knowledgeSearchHitSchema,
  type LibraryScope,
} from "@pluma/contracts/clinical/library";
import { letterheadSchema } from "@pluma/contracts/clinical/encounter-documents";
import { clinicalTemplateFields, richTextToPlainText } from "@pluma/shared/rich-text";
import {
  workflowChoices,
  workflowEditor,
  encodeWorkflow,
  createTemplateSections,
  protectClinicalTemplate,
  readTemplateSections,
  writeTemplateDocument,
} from "@pluma/client-runtime/template-sections";
import type { ScreenProps } from "../navigation";
import type { Hub } from "../hub";
import { useLibraryFileImport } from "./library-file-import";
import { type IconName } from "../icons";
import {
  Action,
  ActionRow,
  Badge,
  EmptyState,
  Dialog,
  Field,
  FilterChip,
  Message,
  Screen,
  SearchField,
  Section,
  SwitchRow,
  TabBar,
  StatCard,
} from "../ui";
import { Choices, Load, Save, Row, useSubmittedSearch } from "./controls";
import { TemplateSections } from "./library-template-sections";

const sections: ReadonlyArray<{ id: Kind; label: string; icon: IconName }> = [
  { id: "templates", label: "Modelos", icon: "file-text" },
  { id: "letterheads", label: "Timbrados", icon: "scroll-text" },
  { id: "prompts", label: "Prompts", icon: "sparkles" },
  { id: "knowledge", label: "Bases de conhecimento", icon: "book-open" },
  { id: "memories", label: "Memórias", icon: "activity" },
];
type Kind = "templates" | "letterheads" | "prompts" | "memories" | "knowledge";

const scopes: ReadonlyArray<readonly [LibraryScope, string]> = [
  ["personal", "Pessoal"],
  ["organization", "Da clínica"],
];
const librarySummary = Schema.Struct({
  templates: Schema.Number,
  defaultTemplate: Schema.NullOr(Schema.String),
  letterheads: Schema.Number,
  defaultLetterhead: Schema.NullOr(Schema.String),
  prompts: Schema.Number,
  knowledge: Schema.Number,
  memories: Schema.Number,
});
const creationLabels: Record<Kind, string> = {
  templates: "Criar modelo de documento",
  letterheads: "Criar timbrado",
  prompts: "Criar prompt",
  knowledge: "Adicionar base de conhecimento",
  memories: "Nova memória",
};
const overviewLabels: Record<Kind, string> = {
  templates: "Modelos de documento",
  letterheads: "Timbrados",
  prompts: "Prompts salvos",
  knowledge: "Bases de conhecimento",
  memories: "Memórias do assistente",
};
const ok = Schema.Struct({ ok: Schema.Literal(true) });
const hits = Schema.Struct({ hits: Schema.Array(knowledgeSearchHitSchema) });
const path = (kind: Kind) => (kind === "letterheads" ? "/api/letterheads" : "/api/library/" + kind);
const single = {
  templates: Schema.Struct({ template: documentTemplateSchema }),
  letterheads: Schema.Struct({ letterhead: letterheadSchema }),
  prompts: Schema.Struct({ prompt: savedPromptSchema }),
  memories: Schema.Struct({ memory: assistantMemorySchema }),
  knowledge: Schema.Struct({ document: knowledgeDocumentSchema }),
};

type Entry = {
  id: string;
  title: string;
  text: string;
  scope: LibraryScope;
  owner: string | null;
  description?: string;
  category?: string;
  specialty?: string;
  builtin?: boolean;
  favorite?: boolean;
  default?: boolean;
  active?: boolean;
  reference?: string;
  physicianName?: string;
  crmUf?: string;
  clinicAddress?: string;
  clinicPhone?: string;
  headerSubtitle?: string;
  footerText?: string;
  accentColor?: string;
  marginMm?: number;
  template?: typeof documentTemplateSchema.Type;
};

async function list(hub: Hub, kind: Kind, trashed: boolean): Promise<Entry[]> {
  const url = path(kind) + (trashed ? "?trashed=true" : "");
  switch (kind) {
    case "templates":
      return (
        await hub.request(url, Schema.Struct({ templates: Schema.Array(documentTemplateSchema) }))
      ).templates.map((t) => ({
        id: t.id,
        title: t.title,
        text: richTextToPlainText(t.contentJson),
        scope: t.scope,
        owner: t.ownerUserId,
        description: t.description,
        category: t.category,
        specialty: t.specialty,
        builtin: t.isBuiltin,
        favorite: t.isFavorite,
        default: t.isDefault,
        template: t,
      }));
    case "prompts":
      return (
        await hub.request(url, Schema.Struct({ prompts: Schema.Array(savedPromptSchema) }))
      ).prompts.map((p) => ({
        id: p.id,
        title: p.name,
        text: p.body,
        scope: p.scope,
        owner: p.ownerUserId,
        description: p.description,
      }));
    case "memories":
      return (
        await hub.request(url, Schema.Struct({ memories: Schema.Array(assistantMemorySchema) }))
      ).memories.map((m) => ({
        id: m.id,
        title: m.title,
        text: m.instruction,
        scope: m.scope,
        owner: m.ownerUserId,
        active: m.active,
      }));
    case "knowledge":
      return (
        await hub.request(
          url,
          Schema.Struct({
            documents: Schema.Array(
              knowledgeDocumentSchema.mapFields(({ contentText, ...rest }) => rest),
            ),
          }),
        )
      ).documents.map((d) => ({
        id: d.id,
        title: d.title,
        text: d.fileName,
        scope: d.scope,
        owner: d.ownerUserId,
        category: d.category,
        reference: d.sourceReference,
      }));
    case "letterheads":
      return (
        await hub.request(url, Schema.Struct({ letterheads: Schema.Array(letterheadSchema) }))
      ).letterheads.map((l) => ({
        ...l,
        title: l.name,
        text: l.clinicName,
        scope: l.sharedWithClinic ? "organization" : "personal",
        owner: l.ownerUserId,
        default: l.isDefault,
      }));
  }
  throw new Error("Categoria da biblioteca indisponível.");
}

function Editor({
  hub,
  kind,
  entry,
  close,
}: {
  hub: Hub;
  kind: Kind;
  entry?: Entry | undefined;
  close: () => void;
}) {
  const showAlert = useClinicalAlert();
  const [title, setTitle] = useState(entry?.title ?? "");
  const [body, setBody] = useState(entry?.text ?? "");
  const [templateSections, setTemplateSections] = useState(() =>
    kind === "templates"
      ? entry
        ? readTemplateSections(entry.template?.contentJson.content, () => hub.newRequestId())
        : createTemplateSections(() => hub.newRequestId())
      : [],
  );
  const [attachment, setAttachment] = useState<{ fileName: string; mimeType: string }>();
  const fileImport = useLibraryFileImport(hub, (file) => {
    setAttachment({ fileName: file.fileName, mimeType: file.mimeType });
    setBody(file.contentText);
    setTitle((current) =>
      current.trim() ? current : file.fileName.replace(/\.[^.]+$/u, "").slice(0, 200),
    );
  });
  const [scope, setScope] = useState<LibraryScope>(
    entry?.scope ?? (kind === "knowledge" ? "organization" : "personal"),
  );
  const [workflow, setWorkflowValue] = useState(() => workflowEditor(entry?.template?.workflow));
  const [workflowChanged, setWorkflowChanged] = useState(false);
  const setWorkflow = (next: typeof workflow) => {
    setWorkflowValue(next);
    setWorkflowChanged(true);
  };
  const [description, setDescription] = useState(entry?.description ?? "");
  const [category, setCategory] = useState(
    entry?.category ?? (kind === "knowledge" ? "Protocolo" : "Geral"),
  );
  const [specialty, setSpecialty] = useState(entry?.specialty ?? "Clínica Médica");
  const [reference, setReference] = useState(entry?.reference ?? "");
  const [active, setActive] = useState(entry?.active ?? true);
  const [favorite, setFavorite] = useState(entry?.favorite ?? false);
  const [isDefault, setDefault] = useState(entry?.default ?? false);
  const [head, setHead] = useState({
    physicianName: entry?.physicianName ?? "",
    crmUf: entry?.crmUf ?? "",
    clinicAddress: entry?.clinicAddress ?? "",
    clinicPhone: entry?.clinicPhone ?? "",
    headerSubtitle: entry?.headerSubtitle ?? "",
    footerText: entry?.footerText ?? "",
    accentColor: entry?.accentColor ?? "#0f4c45",
    marginMm: String(entry?.marginMm ?? 16),
  });
  const update = (data: unknown) => {
    const request = { method: entry ? ("PATCH" as const) : ("POST" as const), body: data };
    const url = path(kind) + (entry ? "/" + encodeURIComponent(entry.id) : "");
    switch (kind) {
      case "templates":
        return hub.request(url, single.templates, request);
      case "letterheads":
        return hub.request(url, single.letterheads, request);
      case "prompts":
        return hub.request(url, single.prompts, request);
      case "memories":
        return hub.request(url, single.memories, request);
      case "knowledge":
        return hub.request(url, single.knowledge, request);
    }
    throw new Error("Categoria da biblioteca indisponível.");
  };
  const save = async () => {
    switch (kind) {
      case "templates":
        return update({
          title,
          scope,
          description,
          category,
          specialty,
          ...((!entry || workflowChanged) && { workflow: encodeWorkflow(workflow) }),
          ...(entry?.template?.contentRevision && {
            expectedContentRevision: entry.template.contentRevision,
          }),
          isDefault,
          isFavorite: favorite,
          contentJson: protectClinicalTemplate(
            writeTemplateDocument(templateSections, entry?.template?.contentJson),
          ),
        });
      case "prompts":
        return update({ name: title, body, description, scope });
      case "memories":
        return update({ title, instruction: body, active, scope });
      case "knowledge":
        return update({
          title,
          ...(attachment ?? { fileName: title.trim() + ".txt", mimeType: "text/plain" }),
          contentText: body,
          sourceReference: reference,
          category,
          scope,
        });
      case "letterheads":
        return update({
          name: title,
          clinicName: body,
          ...head,
          ...(!entry && !head.footerText ? { footerText: undefined } : {}),
          marginMm: Number(head.marginMm),
          isDefault,
          sharedWithClinic: scope === "organization",
        });
    }
    throw new Error("Categoria da biblioteca indisponível.");
  };
  return (
    <Dialog
      title={entry ? `Editar ${entry.title}` : creationLabels[kind]}
      onClose={() => {
        if (!fileImport.busy) close();
      }}
    >
      <Field label="Nome" value={title} editable={!fileImport.busy} onChangeText={setTitle} />
      {kind === "knowledge" && (
        <>
          <Action
            secondary
            icon="file-text"
            label={
              fileImport.busy
                ? fileImport.busy === "ocr"
                  ? "Reconhecendo o texto no computador da clínica…"
                  : "Lendo o arquivo…"
                : "Importar PDF ou arquivo de texto"
            }
            loading={Boolean(fileImport.busy)}
            activity="read"
            disabled={Boolean(fileImport.busy)}
            onPress={() => {
              if (body.trim())
                showAlert(
                  "Substituir o texto da fonte?",
                  "O conteúdo atual será substituído pelo texto do arquivo escolhido. Confira a extração antes de salvar.",
                  [
                    { text: "Cancelar", style: "cancel" },
                    { text: "Escolher arquivo", onPress: () => void fileImport.read() },
                  ],
                );
              else void fileImport.read();
            }}
          />
          <Message muted>
            PDF, TXT, MD ou CSV de até 2 MB. PDFs com texto podem ter até 200 páginas. O OCR local
            reconhece até 10 páginas digitalizadas.
          </Message>
          {attachment && (
            <Message>{`${attachment.fileName} · ${body.length.toLocaleString("pt-BR")} caracteres`}</Message>
          )}
          {fileImport.scan && !fileImport.busy && (
            <Action label="Usar OCR local" secondary onPress={() => void fileImport.read(true)} />
          )}
          {fileImport.busy && (
            <Action label="Cancelar leitura" secondary onPress={fileImport.cancel} />
          )}
          {fileImport.error && <Message error>{fileImport.error}</Message>}
          {fileImport.message && <Message muted>{fileImport.message}</Message>}
        </>
      )}
      {kind === "templates" ? (
        <TemplateSections
          sections={templateSections}
          change={setTemplateSections}
          newKey={() => hub.newRequestId()}
        />
      ) : (
        <Field
          label={kind === "letterheads" ? "Nome da clínica" : "Conteúdo"}
          multiline
          value={body}
          editable={!fileImport.busy}
          maxLength={kind === "knowledge" ? 500_000 : undefined}
          onChangeText={setBody}
        />
      )}
      <View style={styles.choiceGroup}>
        <Message strong>Visibilidade</Message>
        <Choices
          label="Visibilidade"
          variant="segmented"
          values={scopes}
          value={scope}
          change={setScope}
        />
      </View>
      {kind === "templates" || kind === "prompts" ? (
        <Field label="Descrição" value={description} onChangeText={setDescription} />
      ) : null}
      {kind === "templates" || kind === "knowledge" ? (
        <Field label="Categoria" value={category} onChangeText={setCategory} />
      ) : null}
      {kind === "templates" ? (
        <>
          <Choices
            label="Uso do modelo"
            values={workflowChoices}
            value={workflow.kind}
            change={(selectedKind) => setWorkflow({ ...workflow, kind: selectedKind })}
          />
          {(workflow.kind === "evolution" || workflow.kind === "plan") && (
            <View>
              <Message>Tipos de consulta (nenhum = todos)</Message>
              {clinicalVisitTypes.map(([id, label]) => (
                <SwitchRow
                  key={id}
                  label={label}
                  value={workflow.visits.includes(id)}
                  onValueChange={(on) =>
                    setWorkflow({
                      ...workflow,
                      visits: on
                        ? [...workflow.visits, id]
                        : workflow.visits.filter((v) => v !== id),
                    })
                  }
                />
              ))}
            </View>
          )}
          {workflow.kind === "phrase" && (
            <Choices
              label="Campo da frase"
              values={
                [
                  ["evolution", "Evolução"],
                  ["assessment", "Avaliação"],
                  ["plan", "Conduta"],
                ] as const
              }
              value={workflow.target}
              change={(target) => setWorkflow({ ...workflow, target })}
            />
          )}
          {(workflow.kind === "phrase" || workflow.kind === "plan") && (
            <Field
              label="Atalho, por exemplo ;retorno"
              value={workflow.shortcut}
              onChangeText={(shortcut) => setWorkflow({ ...workflow, shortcut })}
            />
          )}
          {workflow.kind === "exam_request" && (
            <Field
              label="Exames do modelo (um por linha)"
              multiline
              value={workflow.exams}
              onChangeText={(exams) => setWorkflow({ ...workflow, exams })}
            />
          )}
          <Field label="Especialidade" value={specialty} onChangeText={setSpecialty} />
          <SwitchRow label="Marcar como favorito" value={favorite} onValueChange={setFavorite} />
        </>
      ) : null}
      {kind === "templates" || kind === "letterheads" ? (
        <SwitchRow label="Usar como padrão" value={isDefault} onValueChange={setDefault} />
      ) : null}
      {kind === "memories" ? (
        <SwitchRow label="Memória ativa" value={active} onValueChange={setActive} />
      ) : null}
      {kind === "knowledge" ? (
        <Field label="Referência" value={reference} onChangeText={setReference} />
      ) : null}
      {kind === "letterheads" &&
        (
          [
            ["physicianName", "Profissional"],
            ["crmUf", "CRM/UF"],
            ["clinicAddress", "Endereço"],
            ["clinicPhone", "Telefone"],
            ["headerSubtitle", "Subtítulo"],
            ["footerText", "Rodapé"],
            ["accentColor", "Cor em hexadecimal"],
            ["marginMm", "Margem (mm)"],
          ] as const
        ).map(([key, label]) => (
          <Field
            key={key}
            label={label}
            value={head[key]}
            onChangeText={(v) => setHead({ ...head, [key]: v })}
          />
        ))}
      <ActionRow>
        <Save
          icon="check"
          label="Salvar"
          disabled={
            Boolean(fileImport.busy) ||
            !title.trim() ||
            (kind === "templates"
              ? !category.trim() ||
                (!entry &&
                  !templateSections.some(
                    (section) =>
                      section.title.trim() ||
                      section.body.trim() ||
                      clinicalTemplateFields({ content: section.nodes }).length > 0,
                  ))
              : !body.trim())
          }
          run={save}
          done={close}
        />
        <Action
          variant="secondary"
          label="Cancelar"
          disabled={Boolean(fileImport.busy)}
          onPress={close}
        />
      </ActionRow>
    </Dialog>
  );
}

function Collection({
  kind,
  hub,
  user,
  open,
  createOpen,
  closeCreate,
}: ScreenProps & { kind: Kind; createOpen: boolean; closeCreate: () => void }) {
  const [trashed, setTrashed] = useState(false);
  const [edit, setEdit] = useState<Entry | "new" | null>(null);
  const [viewingKnowledgeId, setViewingKnowledgeId] = useState<string | null>(null);
  const search = useSubmittedSearch();
  const items = useQuery({
    queryKey: ["library", kind, trashed],
    queryFn: () => list(hub, kind, trashed),
  });
  const viewingKnowledge = useQuery({
    queryKey: ["library", "knowledge", viewingKnowledgeId],
    queryFn: () =>
      hub.request(
        "/api/library/knowledge/" + encodeURIComponent(viewingKnowledgeId ?? ""),
        single.knowledge,
      ),
    enabled: kind === "knowledge" && viewingKnowledgeId !== null,
  });
  const results = useQuery({
    queryKey: ["knowledge-search", search.search],
    queryFn: () =>
      hub.request("/api/library/knowledge/search", hits, {
        method: "POST",
        body: { query: search.search, limit: 20 },
      }),
    enabled: kind === "knowledge" && !!search.search,
  });
  const write = roleHasPermission(user.role, "clinical:write");
  return (
    <View style={styles.collection}>
      <Section>
        <View style={styles.searchRow}>
          <View style={styles.searchFlex}>
            <SearchField
              label="Buscar na biblioteca"
              placeholder="Buscar…"
              value={search.text}
              onChangeText={search.setText}
              onSubmitEditing={search.submit}
            />
          </View>
          <Action size="sm" variant="secondary" label="Buscar" onPress={search.submit} />
        </View>
        <ActionRow spread>
          <ActionRow>
            {kind === "templates" || kind === "prompts" ? (
              <>
                <FilterChip
                  label="Ativos"
                  active={!trashed}
                  onPress={() => {
                    setTrashed(false);
                    setEdit(null);
                  }}
                />
                <FilterChip
                  label="Lixeira"
                  icon="trash-2"
                  active={trashed}
                  onPress={() => {
                    setTrashed(true);
                    setEdit(null);
                  }}
                />
              </>
            ) : null}
          </ActionRow>
          {write && !trashed && !edit ? (
            <Action
              size="sm"
              icon="plus"
              label={creationLabels[kind]}
              onPress={() => setEdit("new")}
            />
          ) : null}
        </ActionRow>
      </Section>

      {write && (edit || createOpen) ? (
        <Editor
          key={edit && edit !== "new" ? edit.id : "new"}
          {...{ hub, kind }}
          entry={edit && edit !== "new" ? edit : undefined}
          close={() => {
            setEdit(null);
            closeCreate();
          }}
        />
      ) : null}

      {kind === "knowledge" && viewingKnowledgeId ? (
        <Dialog
          title={viewingKnowledge.data?.document.title ?? "Documento da base"}
          onClose={() => setViewingKnowledgeId(null)}
        >
          <Load query={viewingKnowledge}>
            {({ document: doc }) => (
              <View style={styles.collection}>
                <Message muted>
                  {[doc.category, doc.fileName, doc.sourceReference].filter(Boolean).join(" · ")}
                </Message>
                <Message>{doc.contentText}</Message>
              </View>
            )}
          </Load>
          <ActionRow>
            <Action
              variant="secondary"
              label="Fechar"
              onPress={() => setViewingKnowledgeId(null)}
            />
          </ActionRow>
        </Dialog>
      ) : null}

      {kind === "knowledge" && !!search.search ? (
        <Section title="Trechos encontrados (BM25)" icon="search">
          <Load query={results}>
            {(r) =>
              r.hits.length ? (
                r.hits.map((h, index) => (
                  <Row
                    key={h.documentId}
                    icon="book-open"
                    title={h.title}
                    detail={h.excerpt}
                    last={index === r.hits.length - 1}
                    accessibilityLabel={"Abrir documento " + h.title}
                    onPress={() => setViewingKnowledgeId(h.documentId)}
                  />
                ))
              ) : (
                <Message muted>Nenhum trecho encontrado.</Message>
              )
            }
          </Load>
        </Section>
      ) : null}

      <Load query={items}>
        {(rows) => {
          const visible = rows.filter((r) =>
            (r.title + " " + r.text + " " + (r.category ?? ""))
              .toLocaleLowerCase("pt-BR")
              .includes(search.search.toLocaleLowerCase("pt-BR")),
          );
          return visible.length ? (
            visible.map((row) => {
              const manage =
                write &&
                !row.builtin &&
                (row.owner === user.id || (user.role === "admin" && row.scope === "organization"));
              const url = path(kind) + "/" + encodeURIComponent(row.id);
              return (
                <Section key={row.id} title={row.title}>
                  <View style={styles.badgeRow}>
                    <Badge tone={row.scope === "organization" ? "blue" : "slate"}>
                      {row.scope === "organization" ? "Clínica" : "Pessoal"}
                    </Badge>
                    {row.builtin ? <Badge tone="sage">Integrado</Badge> : null}
                    {row.default ? <Badge tone="primary">Padrão</Badge> : null}
                    {row.favorite ? (
                      <Badge tone="amber" icon="star">
                        Favorito
                      </Badge>
                    ) : null}
                    {row.category ? <Badge tone="slate">{row.category}</Badge> : null}
                    {row.active !== undefined ? (
                      <Badge tone={row.active ? "green" : "slate"}>
                        {row.active ? "Ativa" : "Inativa"}
                      </Badge>
                    ) : null}
                  </View>
                  <Message muted>{row.text}</Message>
                  {row.template?.purposeTemplate && (
                    <Message muted>
                      Modelo de finalidade fixa · v{row.template.purposeTemplate.version}. Use o
                      formulário específico do atendimento.
                    </Message>
                  )}
                  {row.template &&
                    !row.template.purposeTemplate &&
                    row.category === "Documento" && (
                      <Message muted>Modelo de texto para registro interno.</Message>
                    )}
                  {row.description ? <Message muted>{row.description}</Message> : null}
                  {row.reference ? <Message muted>{row.reference}</Message> : null}
                  <ActionRow>
                    {!trashed && kind === "prompts" && write ? (
                      <Action
                        size="sm"
                        icon="sparkles"
                        label="Usar no assistente"
                        onPress={() => open({ name: "assistant", promptId: row.id })}
                      />
                    ) : null}
                    {manage && !trashed && kind !== "knowledge" ? (
                      <Action
                        size="sm"
                        variant="secondary"
                        label="Editar"
                        onPress={() => setEdit(row)}
                      />
                    ) : null}
                    {manage &&
                      (trashed ? (
                        <Save
                          size="sm"
                          variant="soft"
                          icon="rotate-ccw"
                          label="Restaurar"
                          run={async () =>
                            kind === "prompts"
                              ? hub.request(url + "/restore", single.prompts, { method: "POST" })
                              : hub.request(url + "/restore", single.templates, { method: "POST" })
                          }
                        />
                      ) : (
                        <Save
                          size="sm"
                          variant="danger"
                          icon="trash-2"
                          label="Excluir"
                          confirm={"Excluir “" + row.title + "”?"}
                          run={() => hub.request(url, ok, { method: "DELETE", body: {} })}
                        />
                      ))}
                  </ActionRow>
                </Section>
              );
            })
          ) : (
            <EmptyState icon="book-open" title="Nenhum item encontrado">
              Crie um novo item ou limpe o filtro de busca.
            </EmptyState>
          );
        }}
      </Load>
    </View>
  );
}

export function Library(props: ScreenProps) {
  const [kind, setKind] = useState<Kind | "overview">("overview");
  const [create, setCreate] = useState<Kind>();
  const [menu, setMenu] = useState(false);
  const canWrite = roleHasPermission(props.user.role, "clinical:write");
  const summary = useQuery({
    queryKey: ["library", "summary"],
    queryFn: () => props.hub.request("/api/library/summary", librarySummary),
  });
  const select = (next: Kind | "overview") => {
    setKind(next);
    setCreate(undefined);
  };
  return (
    <Screen
      title="Biblioteca clínica"
      subtitle="Modelos, timbrados e referências para o trabalho da clínica."
      action={
        canWrite ? <Action icon="plus" label="Criar" onPress={() => setMenu(true)} /> : undefined
      }
    >
      <TabBar
        label="Seções da biblioteca"
        tabs={[{ id: "overview", label: "Visão geral" }, ...sections] as const}
        value={kind}
        onChange={select}
      />
      {kind === "overview" ? (
        <Load query={summary}>
          {(data) => (
            <View style={styles.collection}>
              {sections.map((section) => (
                <StatCard
                  key={section.id}
                  icon={section.icon}
                  label={
                    overviewLabels[section.id] +
                    (section.id === "templates" && data.defaultTemplate
                      ? ` · ${data.defaultTemplate} (padrão)`
                      : section.id === "letterheads" && data.defaultLetterhead
                        ? ` · ${data.defaultLetterhead} (padrão)`
                        : "")
                  }
                  value={`${data[section.id]} ${data[section.id] === 1 ? "item" : "itens"}`}
                  onPress={() => select(section.id)}
                />
              ))}
            </View>
          )}
        </Load>
      ) : (
        <Collection
          key={kind}
          {...props}
          kind={kind}
          createOpen={create === kind}
          closeCreate={() => setCreate(undefined)}
        />
      )}
      {menu && (
        <Dialog title="Criar na biblioteca" onClose={() => setMenu(false)}>
          {sections.map((section) => (
            <Row
              key={section.id}
              icon={section.icon}
              title={creationLabels[section.id]}
              onPress={() => {
                setKind(section.id);
                setCreate(section.id);
                setMenu(false);
              }}
            />
          ))}
        </Dialog>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  collection: { gap: 12 },
  searchRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  searchFlex: { flex: 1 },
  choiceGroup: { gap: 6 },
  badgeRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
