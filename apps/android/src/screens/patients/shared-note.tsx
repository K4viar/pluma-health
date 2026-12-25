import { Schema } from "effect";
import { useQuery } from "@tanstack/react-query";
import {
  documentTemplateSchema,
  type DocumentTemplate,
  type ClinicalVisitType,
} from "@pluma/contracts/clinical/library";
import {
  buildClinicalVariableMap,
  resolveTemplateVariables,
  type ClinicalVariableContext,
} from "@pluma/client-runtime/template-sections";
import type { Hub } from "../../hub";
import {
  richTextToPlainText,
  plainTextRun,
  readClinicalTemplateField,
} from "@pluma/shared/rich-text";
import { useClinicalAlert } from "../../clinical-alert";
import { useLayoutEffect, useRef, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { XmlFragment } from "yjs";
import type { EncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import {
  Action,
  ActionRow,
  Banner,
  Dialog,
  EmptyState,
  Field,
  Message,
  Section,
  SelectField,
  SwitchRow,
} from "../../ui";
import { useTheme } from "../../theme";
import {
  appendReviewedTemplate,
  appendNoteBlock,
  appendNoteTable,
  correctNoteRun,
  convertNoteAiFieldsToText,
  createNoteHistory,
  createNoteViewStore,
  fillEmptyNoteBlock,
  listNoteBlocks,
  reviewNoteBlock,
  removeNoteBlock,
  resizeNoteList,
  resizeNoteTable,
  setNoteAlignment,
  setNoteBlockFormat,
  toggleNoteTask,
  toggleNoteTaskItem,
  type NoteAlignment,
  type NoteBlock,
  type NoteFormat,
  type NoteRun,
  type NoteView,
} from "./note-edit";

const formats: ReadonlyArray<readonly [NoteFormat, string]> = [
  ["paragraph", "Texto normal"],
  ["heading1", "Título 1"],
  ["heading2", "Título 2"],
  ["heading3", "Título 3"],
  ["blockquote", "Citação"],
  ["bulletList", "Lista com marcadores"],
  ["orderedList", "Lista numerada"],
];
const alignments: ReadonlyArray<readonly [NoteAlignment, string]> = [
  ["left", "À esquerda"],
  ["center", "Centralizado"],
  ["right", "À direita"],
];
const marks = [
  ["bold", "Negrito"],
  ["italic", "Itálico"],
  ["underline", "Sublinhado"],
] as const;

function formatOf(node: NoteView): NoteFormat {
  if (node.type === "heading") {
    const level = Number(node.attributes.level);
    return level === 2 ? "heading2" : level === 3 ? "heading3" : "heading1";
  }
  if (node.type === "blockquote" || node.type === "bulletList" || node.type === "orderedList")
    return node.type;
  return "paragraph";
}

function linkHref(attributes?: Record<string, unknown>) {
  const link = attributes?.link;
  return link && typeof link === "object" && "href" in link && typeof link.href === "string"
    ? link.href
    : "";
}

function validLink(value: string) {
  if (!value.trim()) return "";
  try {
    const url = new URL(value.trim());
    if (["https:", "http:", "mailto:"].includes(url.protocol)) return url.href;
  } catch {
    throw new Error("Informe um link completo iniciado por https://, http:// ou mailto:.");
  }
  throw new Error("Use um link iniciado por https://, http:// ou mailto:.");
}

type RichNodeProps = {
  node: NoteView;
  tableHeader?: boolean;
  completedTask?: boolean;
  onToggleTask?: (id: string) => void;
};

function RichChildren({ node, ...props }: RichNodeProps) {
  return node.content.map((child) => <RichNode key={child.id} node={child} {...props} />);
}

function RichNode({ node, ...props }: RichNodeProps) {
  const { colors } = useTheme();
  const { completedTask, onToggleTask, tableHeader } = props;
  if (node.type === "text") {
    return (
      <Text>
        {node.runs.map((run) => {
          const strike = completedTask || run.attributes.strike;
          const underline = run.attributes.underline || run.attributes.link;
          return (
            <Text
              key={run.id}
              style={{
                fontWeight: run.attributes.bold ? "700" : undefined,
                fontStyle: run.attributes.italic ? "italic" : undefined,
                fontFamily: run.attributes.code ? "monospace" : undefined,
                backgroundColor: run.attributes.code ? colors.surfaceSubtle : undefined,
                textDecorationLine: strike
                  ? underline
                    ? "underline line-through"
                    : "line-through"
                  : underline
                    ? "underline"
                    : undefined,
                color: run.attributes.link && !completedTask ? colors.primary : undefined,
              }}
            >
              {run.text}
            </Text>
          );
        })}
      </Text>
    );
  }
  if (node.type === "hardBreak") return <Text>{"\n"}</Text>;
  if (node.type === "horizontalRule")
    return <View style={{ height: 1, backgroundColor: colors.border, marginVertical: 8 }} />;
  if (["paragraph", "heading", "codeBlock"].includes(node.type)) {
    const align = node.attributes.textAlign;
    const level =
      typeof node.attributes.level === "number" && [1, 2, 3].includes(node.attributes.level)
        ? node.attributes.level
        : 1;
    return (
      <Text
        selectable
        style={{
          color: completedTask ? colors.muted : colors.text,
          lineHeight: 24,
          minHeight: 24,
          fontSize: node.type === "heading" ? 24 - 2 * level : 15,
          fontWeight: node.type === "heading" ? "700" : tableHeader ? "600" : "400",
          fontFamily: node.type === "codeBlock" ? "monospace" : undefined,
          textAlign: align === "center" || align === "right" ? align : "left",
        }}
      >
        <RichChildren node={node} {...props} />
      </Text>
    );
  }
  if (node.type === "table")
    return (
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        accessibilityLabel="Tabela da evolução"
      >
        <View style={{ borderWidth: 1, borderColor: colors.border }}>
          <RichChildren node={node} {...props} />
        </View>
      </ScrollView>
    );
  if (node.type === "tableRow")
    return (
      <View style={{ flexDirection: "row" }}>
        <RichChildren node={node} {...props} />
      </View>
    );
  if (node.type === "tableCell" || node.type === "tableHeader")
    return (
      <View
        style={{
          width: 160,
          padding: 8,
          borderWidth: 0.5,
          borderColor: colors.border,
          gap: 4,
          backgroundColor: node.type === "tableHeader" ? colors.surfaceSubtle : undefined,
        }}
      >
        <RichChildren node={node} {...props} tableHeader={node.type === "tableHeader"} />
      </View>
    );
  if (node.type === "taskList")
    return (
      <View style={{ gap: 6 }}>
        <RichChildren node={node} {...props} />
      </View>
    );
  if (node.type === "taskItem") {
    const checked = node.attributes.checked === true;
    const indicator = (
      <Text style={{ color: checked ? colors.muted : colors.primary, minWidth: 24, fontSize: 18 }}>
        {checked ? "☑" : "☐"}
      </Text>
    );
    return (
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        {onToggleTask ? (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityLabel={checked ? "Reabrir tarefa" : "Marcar tarefa como concluída"}
            accessibilityState={{ checked }}
            hitSlop={10}
            onPress={() => onToggleTask(node.id)}
          >
            {indicator}
          </Pressable>
        ) : (
          indicator
        )}
        <View style={{ flex: 1, gap: 4 }}>
          <RichChildren node={node} {...props} completedTask={checked} />
        </View>
      </View>
    );
  }
  if (node.type === "bulletList" || node.type === "orderedList")
    return (
      <View style={{ gap: 6 }}>
        {node.content.map((child, index) => (
          <View key={child.id} style={{ flexDirection: "row", gap: 8 }}>
            <Text style={{ color: colors.text, minWidth: 24 }}>
              {node.type === "orderedList" ? `${index + Number(node.attributes.start || 1)}.` : "•"}
            </Text>
            <View style={{ flex: 1, gap: 4 }}>
              <RichChildren node={child} {...props} />
            </View>
          </View>
        ))}
      </View>
    );
  return (
    <View
      style={{
        gap: 6,
        ...(node.type === "blockquote"
          ? {
              paddingLeft: 12,
              borderLeftWidth: 3,
              borderLeftColor: colors.primary,
              backgroundColor: colors.surfaceSubtle,
            }
          : {}),
      }}
    >
      <RichChildren node={node} {...props} />
    </View>
  );
}

function RunEditor({
  fragment,
  block,
  run,
  apply,
  back,
}: {
  fragment: XmlFragment;
  block: NoteBlock;
  run?: NoteRun | undefined;
  apply: (change: () => void) => void;
  back: () => void;
}) {
  const [text, setText] = useState(run?.text ?? "");
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [patch, setPatch] = useState<Record<string, unknown>>({});
  const [href, setHref] = useState(linkHref(run?.attributes));
  const [linkChanged, setLinkChanged] = useState(false);
  const supportsMarks = block.view.type !== "codeBlock";
  return (
    <Section title="Texto e formatação">
      <Field
        label={run?.attributes?.strike ? "Trecho tachado da evolução" : "Trecho da evolução"}
        multiline
        value={text}
        maxLength={50_000}
        onChangeText={setText}
        onSelectionChange={(event) => setSelection(event.nativeEvent.selection)}
      />
      {supportsMarks && (
        <>
          <Message muted>
            {selection.end > selection.start
              ? `Formatação nos ${selection.end - selection.start} caracteres selecionados.`
              : "Sem seleção, a formatação vale para todo este trecho."}
          </Message>
          {marks.map(([key, label]) => (
            <SwitchRow
              key={key}
              label={label}
              value={Boolean(Object.hasOwn(patch, key) ? patch[key] : run?.attributes?.[key])}
              onValueChange={(enabled) => setPatch({ ...patch, [key]: enabled ? {} : null })}
            />
          ))}
          <Field
            label="Link (opcional)"
            value={href}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(value) => {
              setHref(value);
              setLinkChanged(true);
            }}
          />
          <Message muted>
            Use https://, http:// ou mailto:. Apague o endereço para remover o link.
          </Message>
        </>
      )}
      <Action
        label="Aplicar texto e formatação"
        disabled={text === (run?.text ?? "") && !Object.keys(patch).length && !linkChanged}
        onPress={() =>
          apply(() => {
            const url = linkChanged ? validLink(href) : "";
            const changes = {
              ...patch,
              ...(linkChanged
                ? {
                    link: url
                      ? { href: url, target: "_blank", rel: "noopener noreferrer nofollow" }
                      : null,
                  }
                : {}),
            };
            if (run) correctNoteRun(fragment, run, text, supportsMarks ? changes : {}, selection);
            else fillEmptyNoteBlock(fragment, block, text, supportsMarks ? changes : {});
          })
        }
      />
      <Action secondary label="Voltar ao bloco" onPress={back} />
    </Section>
  );
}

function BlockEditor({
  client,
  initial,
  currentVersion,
  close,
}: {
  client: EncounterRealtimeClient;
  initial: NoteBlock;
  currentVersion: string;
  close: () => void;
}) {
  const showAlert = useClinicalAlert();
  const fragment = client.doc.getXmlFragment("default");
  const [review, setReview] = useState(() => reviewNoteBlock(initial));
  const block = review.block;
  const [paragraphId, setParagraphId] = useState("");
  const [editing, setEditing] = useState<{ block: NoteBlock; run?: NoteRun }>();
  const [error, setError] = useState("");
  const paragraphs = review.paragraphs;
  const selectedParagraph =
    paragraphs.find((item) => item.block.id === paragraphId) ?? paragraphs[0];
  const selected = selectedParagraph?.block;
  const apply = (change: () => void) => {
    if (client.getConnectionState() !== "connected") {
      setError("Aguarde a conexão com o atendimento.");
      return;
    }
    try {
      change();
      setError("");
      setEditing(undefined);
      const current = listNoteBlocks(fragment).find((item) => item.node === block.node);
      if (current) setReview(reviewNoteBlock(current));
      else close();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível alterar a evolução.");
    }
  };
  const confirm = (label: string, change: () => void) =>
    showAlert(
      label,
      "O conteúdo removido sairá da evolução compartilhada. Confira o bloco antes de confirmar. Você poderá desfazer esta alteração nesta sessão.",
      [
        { text: "Cancelar", style: "cancel" },
        { text: label.replace(/\?$/u, ""), style: "destructive", onPress: () => apply(change) },
      ],
    );
  return (
    <Dialog
      title={block.view.type === "table" ? "Editar tabela" : "Editar bloco da evolução"}
      onClose={close}
    >
      {editing ? (
        <RunEditor
          key={`${editing.run?.id ?? editing.block.id}:${editing.run?.version ?? editing.block.version}`}
          fragment={fragment}
          block={editing.block}
          run={editing.run}
          apply={apply}
          back={() => setEditing(undefined)}
        />
      ) : (
        <>
          <RichNode
            node={block.view}
            onToggleTask={(id) => {
              const task = review.taskItems.find((item) => item.id === id);
              if (task) apply(() => toggleNoteTaskItem(fragment, task));
            }}
          />
          {currentVersion !== block.version && (
            <Banner tone="warning">
              O bloco mudou em outra sessão. Feche e reabra para conferir a versão atual.
            </Banner>
          )}
          {!["table", "taskList", "taskItem", "horizontalRule"].includes(block.view.type) && (
            <SelectField
              label="Formato do bloco"
              options={formats}
              value={formatOf(block.view)}
              onChange={(format) => apply(() => setNoteBlockFormat(fragment, block, format))}
            />
          )}
          {block.view.type === "table" && (
            <>
              <Message muted>
                Edite cada célula selecionando seu parágrafo abaixo. A tabela mantém sua estrutura
                nas outras sessões.
              </Message>
              <ActionRow>
                <Action
                  secondary
                  size="sm"
                  label="Adicionar linha"
                  onPress={() => apply(() => resizeNoteTable(fragment, block, "addRow"))}
                />
                <Action
                  secondary
                  size="sm"
                  label="Adicionar coluna"
                  onPress={() => apply(() => resizeNoteTable(fragment, block, "addColumn"))}
                />
                <Action
                  secondary
                  size="sm"
                  label="Remover última linha"
                  onPress={() =>
                    confirm("Remover última linha?", () =>
                      resizeNoteTable(fragment, block, "removeRow"),
                    )
                  }
                />
                <Action
                  secondary
                  size="sm"
                  label="Remover última coluna"
                  onPress={() =>
                    confirm("Remover última coluna?", () =>
                      resizeNoteTable(fragment, block, "removeColumn"),
                    )
                  }
                />
              </ActionRow>
            </>
          )}
          {(block.view.type === "bulletList" || block.view.type === "orderedList") && (
            <ActionRow>
              <Action
                secondary
                label="Adicionar item à lista"
                onPress={() => apply(() => resizeNoteList(fragment, block, false))}
              />
              <Action
                secondary
                label="Remover último item"
                onPress={() =>
                  confirm("Remover último item?", () => resizeNoteList(fragment, block, true))
                }
              />
            </ActionRow>
          )}
          {paragraphs.length > 1 && (
            <SelectField
              label={block.view.type === "table" ? "Célula / parágrafo" : "Parágrafo"}
              value={selected?.id ?? ""}
              options={paragraphs.map(({ block: item }, index) => [
                item.id,
                `${index + 1}. ${item.text.slice(0, 70) || "Vazio"}`,
              ])}
              onChange={setParagraphId}
            />
          )}
          {selected && (
            <>
              {selected.view.type !== "codeBlock" && (
                <>
                  <SelectField
                    label="Alinhamento do parágrafo"
                    options={alignments}
                    value={
                      selected.view.attributes.textAlign === "center"
                        ? "center"
                        : selected.view.attributes.textAlign === "right"
                          ? "right"
                          : "left"
                    }
                    onChange={(alignment) =>
                      apply(() => setNoteAlignment(fragment, selected, alignment))
                    }
                  />
                  {!selectedParagraph.inTaskItem && (
                    <Action
                      secondary
                      label="Alternar tarefa: aberta, concluída, sem marca"
                      onPress={() => apply(() => toggleNoteTask(fragment, selected))}
                    />
                  )}
                </>
              )}
              <Message strong>Escolha o trecho para editar ou formatar</Message>
              {selectedParagraph?.runs.map((run) => (
                <Action
                  key={run.id}
                  secondary
                  label={plainTextRun(run.text, Boolean(run.attributes?.strike))}
                  onPress={() => {
                    setError("");
                    setEditing({ block: selected, run });
                  }}
                />
              ))}
              {!selected.text && (
                <Action
                  secondary
                  label="Preencher parágrafo vazio"
                  onPress={() => setEditing({ block: selected })}
                />
              )}
            </>
          )}
          <Action
            variant="danger"
            label="Remover este bloco"
            onPress={() => confirm("Remover este bloco?", () => removeNoteBlock(fragment, block))}
          />
          <Action secondary label="Concluir edição" onPress={close} />
        </>
      )}
      {error && <Message error>{error}</Message>}
    </Dialog>
  );
}

function hasClinicalTemplateField(view: NoteView): boolean {
  return (
    readClinicalTemplateField({ type: view.type, attrs: view.attributes }) !== undefined ||
    view.content.some((child) => hasClinicalTemplateField(child))
  );
}

export function SharedNote({
  client,
  editable,
  manual = false,
  hub,
  visitType,
  variableContext,
}: {
  variableContext?: ClinicalVariableContext;
  hub?: Hub;
  visitType?: ClinicalVisitType | null;
  client: EncounterRealtimeClient;
  editable: boolean;
  manual?: boolean;
}) {
  const { colors } = useTheme();
  const fragment = client.doc.getXmlFragment("default");
  const epoch = hub?.http.accessEpoch();
  const [choosing, setChoosing] = useState(false);
  const [preview, setPreview] = useState<DocumentTemplate | null>(null);
  const [specialty, setSpecialty] = useState("");
  const library = useQuery({
    queryKey: ["library", "note-templates", epoch],
    enabled: !!hub && editable && choosing,
    queryFn: () => {
      if (!hub) throw new Error("Sessão indisponível.");
      return hub.request(
        "/api/library/templates",
        Schema.Struct({ templates: Schema.Array(documentTemplateSchema) }),
      );
    },
  });
  const safety = useQuery({
    queryKey: ["chart", variableContext?.patient.id, "safety", epoch],
    enabled: !!hub && !!variableContext && editable && choosing,
    queryFn: () => {
      if (!hub || !variableContext) throw new Error("Contexto indisponível.");
      return hub.records.listPatientSafetyEntries(variableContext.patient.id);
    },
  });
  const values = variableContext
    ? buildClinicalVariableMap({
        ...variableContext,
        ...(safety.isSuccess && { safetyEntries: safety.data.entries }),
      })
    : {};
  const valueStamp = JSON.stringify(values);
  const currentValues = useRef(valueStamp);
  useLayoutEffect(() => {
    currentValues.current = valueStamp;
  }, [currentValues, valueStamp]);
  const previewContent = preview ? resolveTemplateVariables(preview.contentJson, values) : null;
  const alive = useRef<EncounterRealtimeClient | null>(null);
  useLayoutEffect(() => {
    alive.current = editable ? client : null;
    return () => {
      alive.current = null;
    };
  }, [client, editable]);
  const templates = library.data?.templates.filter(
    (t) =>
      !t.purposeTemplate &&
      (!t.workflow || t.workflow.kind !== "exam_request") &&
      (!t.workflow ||
        !("visitTypes" in t.workflow) ||
        !t.workflow.visitTypes.length ||
        (!!visitType && t.workflow.visitTypes.includes(visitType))),
  );
  const [applying, setApplying] = useState(false);
  const choiceEpoch = useRef(0);
  const store = useMemo(() => createNoteViewStore(fragment), [fragment]);
  const blocks = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const hasAiFields = useMemo(
    () => editable && manual && blocks.some((block) => hasClinicalTemplateField(block.view)),
    [blocks, editable, manual],
  );
  const history = useMemo(() => createNoteHistory(fragment), [fragment]);
  const historyState = useSyncExternalStore(history.subscribe, history.getSnapshot);
  const [undoCount, redoCount] = historyState.split(":").map(Number);
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<NoteBlock>();
  const [text, setText] = useState("");
  const [format, setFormat] = useState<NoteFormat>("paragraph");
  const [error, setError] = useState("");
  const apply = (change: () => void) => {
    if (!editable || client.getConnectionState() !== "connected") {
      setError("Aguarde a conexão com permissão de edição do atendimento.");
      return;
    }
    try {
      change();
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível alterar a evolução.");
    }
  };
  return (
    <Section title="Evolução compartilhada">
      {hub && editable && (
        <Action
          label="Modelos e atalhos"
          secondary
          onPress={() => {
            setError("");
            setChoosing(true);
          }}
        />
      )}
      {hub && editable && choosing && (
        <Dialog
          title="Modelos e atalhos"
          onClose={() => {
            choiceEpoch.current++;
            setApplying(false);
            setChoosing(false);
            setPreview(null);
          }}
        >
          {library.error && <Message error>{library.error.message}</Message>}
          <SelectField
            label="Especialidade"
            disabled={applying}
            value={specialty}
            options={[
              ["", "Todas"],
              ...Array.from(new Set(templates?.map((t) => t.specialty).filter(Boolean))).map(
                (s) => [s, s] as const,
              ),
            ]}
            onChange={(s) => {
              setSpecialty(s);
              setPreview(null);
            }}
          />
          {!preview &&
            templates
              ?.filter((t) => !specialty || t.specialty === specialty)
              .map((t) => (
                <Action
                  key={t.id}
                  secondary
                  label={
                    (t.workflow && "shortcut" in t.workflow && t.workflow.shortcut
                      ? t.workflow.shortcut + " · "
                      : "") + t.title
                  }
                  onPress={() => setPreview(t)}
                />
              ))}
          {preview && (
            <>
              <Message strong>{preview.title}</Message>
              <Message>{richTextToPlainText(previewContent) || "Estrutura sem texto."}</Message>
              <Action
                disabled={applying}
                label="Acrescentar à evolução"
                onPress={async () => {
                  if (applying || !preview.contentRevision || !previewContent) return;
                  const ticket = ++choiceEpoch.current;
                  setApplying(true);
                  const result = await hub
                    .request(
                      "/api/library/templates/" + preview.id,
                      Schema.Struct({ template: documentTemplateSchema }),
                    )
                    .then((current) => {
                      if (
                        ticket !== choiceEpoch.current ||
                        currentValues.current !== valueStamp ||
                        alive.current !== client ||
                        client.doc.isDestroyed ||
                        hub.http.accessEpoch() !== epoch ||
                        client.getConnectionState() !== "connected" ||
                        current.template.contentRevision !== preview.contentRevision
                      )
                        return "O modelo ou o contexto mudou. Confira novamente.";
                      appendReviewedTemplate(fragment, previewContent.content ?? []);
                      return null;
                    })
                    .catch((e: unknown) =>
                      e instanceof Error ? e.message : "Não foi possível aplicar o modelo.",
                    );
                  if (ticket !== choiceEpoch.current) return;
                  setApplying(false);
                  if (result) {
                    setError(result);
                    return;
                  }
                  setPreview(null);
                  setChoosing(false);
                }}
              />
              <Action
                secondary
                label="Escolher outro"
                disabled={applying}
                onPress={() => setPreview(null)}
              />
            </>
          )}
          {error && <Message error>{error}</Message>}
        </Dialog>
      )}
      {editable && (
        <ActionRow>
          <Action size="sm" secondary label="Adicionar bloco" onPress={() => setAdding(true)} />
          <Action
            size="sm"
            secondary
            label="Inserir tabela"
            onPress={() => apply(() => appendNoteTable(fragment))}
          />
          <Action
            size="sm"
            secondary
            label="Desfazer"
            disabled={!undoCount}
            onPress={() => apply(history.undo)}
          />
          <Action
            size="sm"
            secondary
            label="Refazer"
            disabled={!redoCount}
            onPress={() => apply(history.redo)}
          />
        </ActionRow>
      )}
      {hasAiFields && (
        <Action
          label="Converter campos IA em texto"
          secondary
          onPress={() => apply(() => convertNoteAiFieldsToText(fragment))}
        />
      )}
      {!blocks.length && (
        <EmptyState icon="file-text" title="A evolução está vazia">
          {editable
            ? "Adicione texto ou uma tabela para começar."
            : "O conteúdo compartilhado aparecerá aqui."}
        </EmptyState>
      )}
      {blocks.map((block, index) => (
        <View
          key={block.id}
          style={{
            gap: 8,
            paddingBottom: 10,
            borderBottomWidth: 1,
            borderBottomColor: colors.border,
          }}
        >
          <RichNode node={block.view} />
          {editable && (
            <Action
              size="sm"
              variant="ghost"
              label={`Editar bloco ${index + 1}${block.view.type === "table" ? " · Tabela" : ""}`}
              onPress={() => setSelected(block)}
            />
          )}
        </View>
      ))}
      {error && <Message error>{error}</Message>}
      {editable && adding && (
        <Dialog title="Adicionar à evolução" onClose={() => setAdding(false)}>
          <SelectField label="Formato" options={formats} value={format} onChange={setFormat} />
          <Field
            label="Texto do novo bloco"
            multiline
            value={text}
            maxLength={8000}
            onChangeText={setText}
          />
          <Action
            label="Inserir na evolução compartilhada"
            disabled={!text.trim()}
            onPress={() =>
              apply(() => {
                appendNoteBlock(fragment, text, format);
                setText("");
                setAdding(false);
              })
            }
          />
          <Action secondary label="Cancelar" onPress={() => setAdding(false)} />
          {error && <Message error>{error}</Message>}
        </Dialog>
      )}
      {editable && selected && (
        <BlockEditor
          key={selected.id}
          client={client}
          initial={selected}
          currentVersion={blocks.find((block) => block.node === selected.node)?.version ?? ""}
          close={() => setSelected(undefined)}
        />
      )}
    </Section>
  );
}
