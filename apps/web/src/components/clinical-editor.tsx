import { useClinicalMacros } from "../lib/use-clinical-macros";
import type { RichTextContent } from "@pluma/contracts/consultation";
import {
  clinicalFontSizes,
  clinicalFontFamilies,
  clinicalTextColors,
  clinicalHighlights,
  clinicalTypographyStyle,
  clinicalTemplatePolicyBlocks,
  readClinicalTemplateField,
  richTextToPlainText,
} from "@pluma/shared/rich-text";
import { Collaboration, isChangeOrigin } from "@tiptap/extension-collaboration";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import {
  EditorContent,
  Extension,
  Mark,
  Node,
  inputRulesPlugin,
  useEditor,
  useEditorState,
} from "@tiptap/react";
import type { Editor } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Quote,
  Redo2,
  Settings2,
  Strikethrough,
  Table2,
  Underline,
  Undo2,
  WandSparkles,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FormEvent, ReactNode } from "react";
import type { Doc } from "yjs";
import { structureClinicalNote } from "../lib/clinical-note-structuring";
import { useEditorPreferences } from "../lib/editor-preferences";
import type { ClinicalMacro, EditorPreferences } from "../lib/editor-preferences";
import { readRichText, toEditorContent } from "../lib/rich-text";
import { useLocalDictation } from "../lib/use-local-dictation";
import { ClinicalMacrosDialog, ClinicalMacrosPanel } from "./clinical-editor-macros-dialog";
import { Tooltip } from "@pluma/ui";
import { Button, Field, Input, LoadingNotice, Select } from "./ui/primitives";

const alignments = [
  { value: "left", label: "Alinhar à esquerda", Icon: AlignLeft },
  { value: "center", label: "Centralizar", Icon: AlignCenter },
  { value: "right", label: "Alinhar à direita", Icon: AlignRight },
] as const;

const ClinicalAlignment = Extension.create({
  name: "clinicalAlignment",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element: HTMLElement) =>
              alignments.find(({ value }) => value === element.style.textAlign)?.value ?? null,
            renderHTML: ({ textAlign }) =>
              alignments.some(({ value }) => value === textAlign)
                ? { style: "text-align: " + textAlign }
                : {},
          },
        },
      },
    ];
  },
});

const ClinicalTypography = Mark.create({
  name: "clinicalTypography",
  addAttributes() {
    return {
      fontSize: { default: null },
      fontFamily: { default: null },
      color: { default: null },
      highlight: { default: null },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-clinical-typography]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          const values = {
            fontSize: Number(element.getAttribute("data-font-size")),
            fontFamily: element.getAttribute("data-font-family"),
            color: element.getAttribute("data-color"),
            highlight: element.getAttribute("data-highlight"),
          };
          return clinicalTypographyStyle(values) ? values : false;
        },
      },
    ];
  },
  renderHTML({ mark }) {
    const attrs = mark.attrs;
    const style = clinicalTypographyStyle(attrs);
    return [
      "span",
      {
        "data-clinical-typography": "",
        ...(style && { style }),
        ...(clinicalFontSizes.some((value) => value === attrs.fontSize) && {
          "data-font-size": String(attrs.fontSize),
        }),
        ...(clinicalFontFamilies.some((value) => value === attrs.fontFamily) && {
          "data-font-family": attrs.fontFamily,
        }),
        ...(clinicalTextColors.some((value) => value === attrs.color) && {
          "data-color": attrs.color,
        }),
        ...(clinicalHighlights.some((value) => value === attrs.highlight) && {
          "data-highlight": attrs.highlight,
        }),
      },
      0,
    ];
  },
});

type EditorPlugin = ReturnType<typeof inputRulesPlugin>;
type AppendTransaction = NonNullable<EditorPlugin["spec"]["appendTransaction"]>;

const stripEditedReceiptAttributes: AppendTransaction = (transactions, oldState, newState) => {
  const localMaps = transactions.flatMap((transaction) =>
    transaction.docChanged && !isChangeOrigin(transaction) ? transaction.mapping.maps : [],
  );
  if (!localMaps.length) return null;
  const tr = newState.tr;
  const stripped = new Set<number>();
  oldState.doc.descendants((oldNode, oldPos) => {
    if (
      oldNode.type.name !== "paragraph" ||
      (oldNode.attrs.scribeDecisionId === null && oldNode.attrs.scribeClaimId === null)
    )
      return;
    let mappedPos = oldPos + 1;
    for (const map of localMaps) mappedPos = map.map(mappedPos, -1);
    const clamped = Math.max(0, Math.min(mappedPos, newState.doc.content.size));
    const resolved = newState.doc.resolve(clamped);
    if (resolved.depth < 1) return;
    const candidatePos = resolved.before(resolved.depth);
    const candidate = resolved.parent;
    if (
      stripped.has(candidatePos) ||
      candidate.type.name !== "paragraph" ||
      candidate.attrs.scribeDecisionId !== oldNode.attrs.scribeDecisionId ||
      candidate.attrs.scribeClaimId !== oldNode.attrs.scribeClaimId ||
      candidate.content.eq(oldNode.content)
    )
      return;
    stripped.add(candidatePos);
    tr.setNodeMarkup(candidatePos, undefined, {
      ...candidate.attrs,
      scribeDecisionId: null,
      scribeClaimId: null,
    });
  });
  return tr.docChanged ? tr : null;
};

const ReceiptParagraph = Extension.create({
  name: "receiptParagraph",
  addGlobalAttributes() {
    const privateAttribute = {
      default: null,
      rendered: false,
      keepOnSplit: false,
      parseHTML: () => null,
    };
    return [
      {
        types: ["paragraph"],
        attributes: { scribeDecisionId: privateAttribute, scribeClaimId: privateAttribute },
      },
    ];
  },
  addProseMirrorPlugins() {
    const basePlugin = inputRulesPlugin({ editor: this.editor, rules: [] });
    // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- @tiptap/react exposes Plugin instances via inputRulesPlugin without re-exporting the Plugin constructor.
    const plugin = Reflect.construct(basePlugin.constructor, [
      { appendTransaction: stripEditedReceiptAttributes },
    ]) as EditorPlugin;
    return [plugin];
  },
});

const ClinicalTemplatePolicy = Extension.create({
  name: "clinicalTemplatePolicy",
  addGlobalAttributes() {
    return [
      {
        types: [...clinicalTemplatePolicyBlocks],
        attributes: {
          clinicalTemplatePolicy: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) =>
              element.getAttribute("data-template-policy") === "fields-only" ? "fields-only" : null,
            renderHTML: (attributes) =>
              attributes.clinicalTemplatePolicy === "fields-only"
                ? { "data-template-policy": "fields-only" }
                : {},
          },
        },
      },
    ];
  },
});

const ClinicalTemplateFieldNode = Node.create({
  name: "clinicalTemplateField",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: null },
      label: { default: "" },
      instruction: { default: "" },
      kind: { default: null },
    };
  },
  parseHTML() {
    return [
      {
        tag: "span[data-clinical-template-field]",
        getAttrs: (element) => {
          if (typeof element === "string") return false;
          return (
            readClinicalTemplateField({
              type: "clinicalTemplateField",
              attrs: {
                id: element.getAttribute("data-field-id"),
                label: element.getAttribute("data-field-label"),
                instruction: element.getAttribute("data-field-instruction"),
                kind: element.getAttribute("data-field-kind"),
              },
            }) ?? false
          );
        },
      },
    ];
  },
  renderHTML({ node }) {
    const field = readClinicalTemplateField({ type: "clinicalTemplateField", attrs: node.attrs });
    if (!field) return ["span", { "data-clinical-template-field": "" }, "Campo IA inválido"];
    return [
      "span",
      {
        "data-clinical-template-field": "",
        "data-field-id": field.id,
        "data-field-label": field.label,
        "data-field-instruction": field.instruction,
        ...(field.kind && { "data-field-kind": field.kind }),
        title: field.instruction,
      },
      `IA: ${field.label}`,
    ];
  },
});

const emptyDoc: RichTextContent = { type: "doc", content: [{ type: "paragraph" }] };
const clinicalYjsField = "default";

export interface ClinicalEditorVariable {
  key: string;
  label: string;
  value?: string;
  source?: string;
}

export function createClinicalEditorExtensions(
  yjsDoc?: Doc,
  yjsField = clinicalYjsField,
  options?: { placeholder?: string },
) {
  return [
    StarterKit.configure({
      link: { openOnClick: false, isAllowedUri: (url) => /^(?:https?:|mailto:)/iu.test(url) },
      ...(yjsDoc && { undoRedo: false }),
    }),
    ClinicalAlignment,
    ReceiptParagraph,
    ClinicalTypography,
    ClinicalTemplateFieldNode,
    ClinicalTemplatePolicy,
    TableKit.configure({
      table: { resizable: false, HTMLAttributes: { class: "w-full border-collapse" } },
    }),
    TaskList,
    TaskItem.configure({
      nested: true,
      a11y: { checkboxLabel: (node) => "Tarefa: " + (node.textContent || "item vazio") },
    }),
    Placeholder.configure({
      placeholder:
        options?.placeholder ??
        "Registre a evolução clínica... Digite / para comandos ou ; para macros.",
    }),
    CharacterCount,
    ...(yjsDoc ? [Collaboration.configure({ document: yjsDoc, field: yjsField })] : []),
  ];
}

type EditorChain = ReturnType<Editor["chain"]>;
type EditorCommand = (chain: EditorChain) => EditorChain;
type EditorChoice = {
  id: string;
  label: string;
  detail?: string;
  revision?: string;
  run: EditorCommand | "soap";
};

const insertTable: EditorCommand = (chain) =>
  chain.insertTable({ rows: 3, cols: 2, withHeaderRow: true });

type FormatTool = { name: string; label: string; Icon: typeof Bold; run: EditorCommand };
const inlineTools: readonly FormatTool[] = [
  { name: "bold", label: "Negrito (Ctrl+B)", Icon: Bold, run: (chain) => chain.toggleBold() },
  { name: "italic", label: "Itálico (Ctrl+I)", Icon: Italic, run: (chain) => chain.toggleItalic() },
  {
    name: "underline",
    label: "Sublinhado (Ctrl+U)",
    Icon: Underline,
    run: (chain) => chain.toggleUnderline(),
  },
  {
    name: "strike",
    label: "Tachado (Ctrl+Shift+S)",
    Icon: Strikethrough,
    run: (chain) => chain.toggleStrike(),
  },
  { name: "code", label: "Código (Ctrl+E)", Icon: Code, run: (chain) => chain.toggleCode() },
];
const blockTools: readonly FormatTool[] = [
  { name: "bulletList", label: "Lista", Icon: List, run: (chain) => chain.toggleBulletList() },
  {
    name: "orderedList",
    label: "Lista numerada",
    Icon: ListOrdered,
    run: (chain) => chain.toggleOrderedList(),
  },
  {
    name: "taskList",
    label: "Lista de tarefas",
    Icon: ListChecks,
    run: (chain) => chain.toggleTaskList(),
  },
  { name: "blockquote", label: "Citação", Icon: Quote, run: (chain) => chain.toggleBlockquote() },
];
const formatTools = [...inlineTools, ...blockTools];
const levels = [1, 2, 3] as const;
const slashChoices: readonly EditorChoice[] = [
  ...levels.map((level): EditorChoice => ({
    id: "heading-" + level,
    label: "Título " + level,
    run: (chain) => chain.setHeading({ level }),
  })),
  ...blockTools.map(({ name: id, label, run }) => ({ id, label, run })),
  { id: "table", label: "Tabela 3×2", run: insertTable },
  { id: "rule", label: "Linha divisória", run: (chain) => chain.setHorizontalRule() },
  { id: "soap", label: "Estruturar SOAP", run: "soap" },
];

const tableCommands = [
  { label: "+ Linha", run: (chain) => chain.addRowAfter() },
  { label: "− Linha", run: (chain) => chain.deleteRow() },
  { label: "+ Coluna", run: (chain) => chain.addColumnAfter() },
  { label: "− Coluna", run: (chain) => chain.deleteColumn() },
  { label: "Cabeçalho", run: (chain) => chain.toggleHeaderRow() },
  { label: "Excluir tabela", run: (chain) => chain.deleteTable() },
] satisfies readonly { label: string; run: EditorCommand }[];

type EditorTrigger = { marker: "/" | ";"; query: string; from: number; to: number };

function readTrigger(state: Editor["state"], to = state.selection.from): EditorTrigger | null {
  if (!state.selection.empty) return null;
  const cursor = state.doc.resolve(to);
  const block = cursor.parent;
  if (!block.isTextblock || block.type.spec.code) return null;

  const text = block.textBetween(0, cursor.parentOffset, "", (node) =>
    node.type.name === "hardBreak" ? "\n" : "\ufffc",
  );
  const match = /((?<!\S)\/|;)([\p{L}\p{M}\p{N}_-]*)$/u.exec(text);
  const marker = match?.[1];
  const query = match?.[2];
  if ((marker !== "/" && marker !== ";") || query === undefined) return null;
  return { marker, query, from: to - query.length - 1, to };
}

function triggerKey(trigger: EditorTrigger) {
  return [trigger.from, trigger.marker, trigger.query].join(":");
}

function searchable(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
}

function choicesFor(
  trigger: EditorTrigger,
  macros: readonly ClinicalMacro[],
  variables: readonly ClinicalEditorVariable[] | undefined,
): readonly EditorChoice[] {
  const query = searchable(trigger.query);
  if (trigger.marker === ";") {
    return macros
      .filter(
        ({ trigger: shortcut, label }) =>
          shortcut.slice(1).startsWith(query) || searchable(label).includes(query),
      )
      .map((macro) => ({
        id: macro.id,
        ...(macro.revision && { revision: macro.revision }),
        label: macro.trigger + " · " + macro.label,
        detail: macro.text,
        run: (chain) => chain.insertContent({ type: "text", text: macro.text + " " }),
      }));
  }

  const variableChoices = (variables ?? []).map(({ key, label, value, source }): EditorChoice => ({
    id: "variable-" + key,
    label,
    detail: source
      ? value
        ? source + ": " + value
        : "Não informado · " + source
      : "{{" + key + "}}",
    run: (chain) => chain.insertContent({ type: "text", text: value || "{{" + key + "}}" }),
  }));
  return [...slashChoices, ...variableChoices].filter(({ label, detail }) =>
    searchable(label + " " + (detail ?? "")).includes(query),
  );
}

type EditorPanel = "link" | "soap" | "preferences";

function useCollaborativeHistory(editor: Editor | null, doc: Doc | undefined) {
  const subscribe = useCallback(
    (notify: () => void) => {
      doc?.on("afterAllTransactions", notify);
      return () => doc?.off("afterAllTransactions", notify);
    },
    [doc],
  );
  const canUndo = useSyncExternalStore(subscribe, () =>
    Boolean(doc && editor && !editor.isDestroyed && editor.can().undo()),
  );
  const canRedo = useSyncExternalStore(subscribe, () =>
    Boolean(doc && editor && !editor.isDestroyed && editor.can().redo()),
  );
  return { canUndo, canRedo };
}

function convertAiFieldsToText(editor: Editor) {
  const fields: { position: number; size: number; label: string }[] = [];
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== "clinicalTemplateField") return;
    const field = readClinicalTemplateField({ type: node.type.name, attrs: node.attrs });
    fields.push({ position, size: node.nodeSize, label: field?.label || "Campo" });
  });
  const transaction = editor.state.tr;
  for (const { position, size, label } of fields.toReversed())
    transaction.insertText(label + ": ", position, position + size);
  if (transaction.docChanged) editor.view.dispatch(transaction);
}

// Serializing the whole document on every keystroke is O(document) per key.
// Updates therefore signal dirtiness immediately through onEdit and coalesce
// the serialized onChange; blur, unmount, pagehide and an explicit
// flushClinicalEditor call (save/draft paths) emit synchronously, so no
// revision is ever read from a stale snapshot.
const pendingEditorFlushes = new WeakMap<Editor, () => RichTextContent | null>();

export function flushClinicalEditor(editor: Editor | null | undefined): RichTextContent | null {
  return editor ? (pendingEditorFlushes.get(editor)?.() ?? null) : null;
}

const templateFieldCounts = new WeakMap<object, number>();

function countTemplateFields(editor: Editor): number {
  const doc = editor.state.doc;
  const cached = templateFieldCounts.get(doc);
  if (cached !== undefined) return cached;
  let count = 0;
  doc.descendants((node) => {
    if (node.type.name === "clinicalTemplateField") count += 1;
  });
  templateFieldCounts.set(doc, count);
  return count;
}

export function ClinicalEditor({
  value,
  onChange,
  onEdit,
  yjsDoc,
  yjsField = clinicalYjsField,
  onReady,
  editable = true,
  allowDictation = true,
  clinicalShortcuts = false,
  placeholder,
  variables,
  ariaLabel = "Evolução detalhada",
  compact = false,
}: {
  value?: RichTextContent;
  onChange: (value: RichTextContent, remote?: boolean) => void;
  /** Fires synchronously on every document update, before serialization. */
  onEdit?: (remote?: boolean) => void;
  yjsDoc?: Doc;
  yjsField?: string;
  onReady?: (editor: Editor | null) => void;
  editable?: boolean;
  allowDictation?: boolean;
  clinicalShortcuts?: boolean;
  placeholder?: string;
  variables?: readonly ClinicalEditorVariable[];
  ariaLabel?: string;
  compact?: boolean;
}) {
  const { state: dictationState, toggle } = useLocalDictation(editable && allowDictation);
  const { preferences, updatePreferences, resetPreferences } = useEditorPreferences();
  const { macros, verifyMacro } = useClinicalMacros(clinicalShortcuts);
  const [copyFeedback, setCopyFeedback] = useState("");
  const [panel, setPanel] = useState<EditorPanel | null>(null);
  const [macrosOpen, setMacrosOpen] = useState(false);
  const [macrosInline, setMacrosInline] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [showTypography, setShowTypography] = useState(false);
  const [dismissedTrigger, setDismissedTrigger] = useState("");
  const [highlight, setHighlight] = useState({ trigger: "", index: 0 });
  const mountedRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const onEditRef = useRef(onEdit);
  const editorRef = useRef<Editor | null>(null);
  const pendingContentRef = useRef(false);
  const pendingRemoteRef = useRef<boolean | undefined>(undefined);
  const pendingTimerRef = useRef<number | undefined>(undefined);
  const lastEmittedRef = useRef<RichTextContent | undefined>(undefined);
  const lastSyncedValueRef = useRef<RichTextContent | undefined>(value);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    onEditRef.current = onEdit;
  }, [onChange, onEdit]);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const menuId = useId();

  const flushPendingContent = useCallback((): RichTextContent | null => {
    window.clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = undefined;
    if (!pendingContentRef.current) return null;
    const current = editorRef.current;
    if (!current || current.isDestroyed) return null;
    // Serialize before clearing pending state so an unexpected error never
    // silently discards the pending revision.
    const content = readRichText(current.getJSON());
    const remote = pendingRemoteRef.current;
    pendingContentRef.current = false;
    pendingRemoteRef.current = undefined;
    lastEmittedRef.current = content;
    onChangeRef.current(content, remote);
    return content;
  }, []);

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const editor = useEditor(
    {
      extensions: createClinicalEditorExtensions(
        yjsDoc,
        yjsField,
        placeholder !== undefined
          ? { placeholder }
          : clinicalShortcuts
            ? undefined
            : { placeholder: "Registre a evolução clínica... Digite / para comandos." },
      ),
      ...(!yjsDoc && { content: toEditorContent(value ?? emptyDoc) }),
      editable,
      immediatelyRender: false,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: {
          class: "clinical-content min-w-0 border px-3 py-2 text-clinical-text md:px-4",
          role: "textbox",
          "aria-label": ariaLabel,
          "aria-multiline": "true",
        },
      },
      onUpdate: ({ transaction }) => {
        if (!mountedRef.current) return;
        setCopyFeedback("");
        setDismissedTrigger("");
        const remote = yjsDoc ? isChangeOrigin(transaction) : undefined;
        pendingContentRef.current = true;
        pendingRemoteRef.current =
          pendingRemoteRef.current === undefined ? remote : pendingRemoteRef.current && remote;
        window.clearTimeout(pendingTimerRef.current);
        pendingTimerRef.current = window.setTimeout(flushPendingContent, 250);
        onEditRef.current?.(remote);
      },
    },
    [yjsDoc, yjsField, placeholder, clinicalShortcuts],
  );

  useLayoutEffect(() => {
    editorRef.current = editor;
    if (!editor) return undefined;
    pendingEditorFlushes.set(editor, flushPendingContent);
    const flush = () => {
      try {
        flushPendingContent();
      } catch {
        // Never allow lifecycle/pagehide cleanup to throw out of React unmount.
      }
    };
    editor.on("blur", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      editor.off("blur", flush);
      // Layout cleanups run before the editor is destroyed on unmount, so a
      // pending revision still reaches the parent instead of being dropped.
      flush();
      pendingEditorFlushes.delete(editor);
      if (editorRef.current === editor) editorRef.current = null;
    };
  }, [editor, flushPendingContent]);

  const collaborativeHistory = useCollaborativeHistory(editor, yjsDoc);
  const formatting = useEditorState({
    editor,
    selector: () => {
      const current = editor;
      if (!current) return null;
      const listItem = current.isActive("taskItem") ? "taskItem" : "listItem";
      const can = current.can();
      return {
        typography: current.getAttributes("clinicalTypography"),
        level: levels.find((level) => current.isActive("heading", { level })) ?? 0,
        align:
          alignments.find(({ value: alignment }) => current.isActive({ textAlign: alignment }))
            ?.value ?? "left",
        marks: formatTools.filter(({ name }) => current.isActive(name)).map(({ name }) => name),
        listItem,
        canLift: can.liftListItem(listItem),
        canSink: can.sinkListItem(listItem),
        canUndo: !yjsDoc && can.undo(),
        canRedo: !yjsDoc && can.redo(),
        isLink: current.isActive("link"),
        isTable: current.isActive("table"),
        aiFields: allowDictation ? 0 : countTemplateFields(current),
        trigger: current.isFocused ? readTrigger(current.state) : null,
        words: preferences.showWordCount ? current.storage.characterCount.words() : 0,
        characters: preferences.showWordCount ? current.storage.characterCount.characters() : 0,
      };
    },
  });

  const trigger = formatting?.trigger;
  const menuKey = trigger ? triggerKey(trigger) : "";
  const choices =
    editable && !macrosOpen && !panel && trigger && menuKey !== dismissedTrigger
      ? choicesFor(trigger, macros, variables)
      : [];
  const selectedIndex =
    highlight.trigger === menuKey ? Math.min(highlight.index, choices.length - 1) : 0;
  const menuOpen = choices.length > 0;
  const activeOptionId = menuOpen ? menuId + "-" + selectedIndex : null;

  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editor, editable]);

  useEffect(() => {
    onReady?.(editor);
    return () => onReady?.(null);
  }, [editor, onReady]);

  useEffect(() => {
    if (!editor || yjsDoc) return;
    // Our own coalesced emission comes back as the same object: record it as
    // synced and skip reconciliation.
    if (value !== undefined && value === lastEmittedRef.current) {
      lastSyncedValueRef.current = value;
      return;
    }
    // Parent re-renders with the previously synced value prop must not cancel
    // un-flushed local keystrokes still in the debounce window.
    if (value === lastSyncedValueRef.current) return;
    lastSyncedValueRef.current = value;
    const nextContent = toEditorContent(value ?? emptyDoc);
    let unchanged: boolean;
    try {
      unchanged = editor.schema.nodeFromJSON(nextContent).eq(editor.state.doc);
    } catch {
      unchanged = false;
    }
    if (!unchanged) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = undefined;
      pendingContentRef.current = false;
      pendingRemoteRef.current = undefined;
      lastEmittedRef.current = undefined;
      editor.commands.setContent(nextContent, { emitUpdate: false });
    }
  }, [editor, value, yjsDoc]);

  function applySoap(current: Editor) {
    const structured = structureClinicalNote(readRichText(current.getJSON()));
    current.chain().focus().setContent(toEditorContent(structured)).run();
    setPanel(null);
  }

  function requestSoap(current: Editor) {
    if (current.isEmpty) applySoap(current);
    else setPanel("soap");
  }

  async function executeChoice(current: Editor, choice: EditorChoice) {
    const currentTrigger = readTrigger(current.state);
    if (!currentTrigger || triggerKey(currentTrigger) !== menuKey) return;
    if (choice.revision) {
      const checked = current.state.doc;
      try {
        await verifyMacro(choice.id, choice.revision);
      } catch (e) {
        setCopyFeedback(e instanceof Error ? e.message : "Não foi possível conferir a frase.");
        return;
      }
      if (current.isDestroyed || !current.isEditable || checked !== current.state.doc) return;
      const active = readTrigger(current.state);
      if (!active || triggerKey(active) !== menuKey) return;
    }
    const chain = current.chain().focus().deleteRange(currentTrigger);
    if (choice.run === "soap") {
      chain.run();
      requestSoap(current);
    } else {
      choice.run(chain).run();
    }
  }

  const closeOverlay = useEffectEvent(() => {
    if (macrosOpen) return false;
    if (panel) setPanel(null);
    else if (focusMode) setFocusMode(false);
    else return false;
    editor?.commands.focus();
    return true;
  });

  const handleEditorKey = useEffectEvent((event: KeyboardEvent) => {
    if (!editor || event.isComposing) return false;
    const currentTrigger = readTrigger(editor.state);
    if (!choices.length || !currentTrigger || triggerKey(currentTrigger) !== menuKey) {
      if (event.key !== "Escape" || !closeOverlay()) return false;
      event.stopPropagation();
      return true;
    }
    switch (event.key) {
      case "Escape":
        setDismissedTrigger(menuKey);
        setHighlight({ trigger: "", index: 0 });
        event.stopPropagation();
        return true;
      case "ArrowDown":
      case "ArrowUp": {
        const change = event.key === "ArrowDown" ? 1 : -1;
        setHighlight(({ trigger: prior, index }) => ({
          trigger: menuKey,
          index: ((prior === menuKey ? index : 0) + change + choices.length) % choices.length,
        }));
        return true;
      }
      case "Tab":
        if (event.shiftKey) return false;
        break;
      case "Enter":
        if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
        break;
      default:
        return false;
    }

    const choice = choices[selectedIndex];
    if (!choice) return false;
    void executeChoice(editor, choice);
    return true;
  });

  useEffect(() => {
    if (!editor) return;
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        handleKeyDown: (_view, event) => handleEditorKey(event),
      },
    });
  }, [editor]);

  useLayoutEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    dom.setAttribute("aria-label", ariaLabel);
    if (activeOptionId) {
      dom.setAttribute("aria-controls", menuId);
      dom.setAttribute("aria-activedescendant", activeOptionId);
      dom.setAttribute("aria-autocomplete", "list");
    } else {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
      dom.removeAttribute("aria-autocomplete");
    }
  }, [editor, ariaLabel, menuId, activeOptionId]);

  const anchorPosition = trigger?.to;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const toolbar = menu?.offsetParent;
    if (
      !menuOpen ||
      !editor ||
      !menu ||
      !(toolbar instanceof HTMLElement) ||
      anchorPosition === undefined
    )
      return undefined;

    const viewport = window.visualViewport;
    const placeMenu = () => {
      const caret = editor.view.coordsAtPos(anchorPosition);
      const bounds = toolbar.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
      const below = Math.max(bounds.bottom, caret.bottom);
      const above = caret.top - Math.max(bounds.bottom, viewportTop);
      const roomBelow = viewportBottom - below;
      const placeAbove = roomBelow < 144 && above > roomBelow;

      menu.style.left =
        Math.max(4, Math.min(caret.left - bounds.left, bounds.width - menu.offsetWidth - 4)) + "px";
      menu.style.top = (placeAbove ? caret.top - 4 : below + 4) - bounds.top + "px";
      menu.style.maxHeight =
        Math.max(64, Math.min(256, (placeAbove ? above : roomBelow) - 8)) + "px";
      menu.style.transform = placeAbove ? "translateY(-100%)" : "";
    };

    placeMenu();
    window.addEventListener("scroll", placeMenu, true);
    window.addEventListener("resize", placeMenu);
    viewport?.addEventListener("resize", placeMenu);
    return () => {
      window.removeEventListener("scroll", placeMenu, true);
      window.removeEventListener("resize", placeMenu);
      viewport?.removeEventListener("resize", placeMenu);
    };
  }, [editor, anchorPosition, menuOpen]);

  useLayoutEffect(() => {
    if (!activeOptionId) return;
    const menu = menuRef.current;
    const item = document.getElementById(activeOptionId);
    if (!menu || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = bottom - menu.clientHeight;
  }, [activeOptionId]);
  useEffect(() => {
    if (!panel && !focusMode) return undefined;
    const macrosDialogOpen = macrosOpen && !macrosInline;
    function handleOverlayKey(event: KeyboardEvent) {
      if (event.defaultPrevented || macrosDialogOpen) return;
      if (event.key === "Escape" && !macrosOpen && closeOverlay()) {
        event.preventDefault();
      } else if (event.key === "Tab" && focusMode) {
        const selector =
          'button:enabled, select:enabled, input:enabled, textarea:enabled, [contenteditable="true"]';
        const controls = [
          ...(wrapperRef.current?.querySelectorAll<HTMLElement>(selector) ?? []),
        ].filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first && last) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last && first) {
          event.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", handleOverlayKey);
    return () => document.removeEventListener("keydown", handleOverlayKey);
  }, [focusMode, macrosInline, macrosOpen, panel]);

  if (!editor || !formatting) {
    return (
      <div className="rounded-md border border-clinical-border p-4 text-sm text-clinical-muted">
        <LoadingNotice kind="edit" size={20}>
          Carregando editor...
        </LoadingNotice>
      </div>
    );
  }

  function closePanel() {
    setPanel(null);
    editor?.commands.focus();
  }

  const href: unknown = panel === "link" ? editor.getAttributes("link").href : undefined;
  const run = (command: EditorCommand) => command(editor.chain().focus()).run();

  return (
    <div
      ref={wrapperRef}
      className={
        focusMode
          ? "fixed inset-0 z-[100] overflow-y-auto overscroll-contain bg-clinical-bg px-2 pb-2 pt-[calc(0.5rem+var(--desktop-titlebar-height))] md:px-4 md:pb-4 md:pt-[calc(1rem+var(--desktop-titlebar-height))]"
          : "min-w-0"
      }
      data-clinical-focus={focusMode ? "" : undefined}
      data-testid={yjsDoc ? "clinical-editor-yjs" : undefined}
      role={focusMode ? "dialog" : undefined}
      aria-modal={focusMode || undefined}
      aria-label={focusMode ? "Modo foco da evolução" : undefined}
    >
      <div className={focusMode ? "mx-auto flex min-h-full max-w-7xl flex-col" : undefined}>
        <div
          className={(compact || yjsDoc) && !focusMode ? "relative z-[1]" : "sticky top-0 z-[5]"}
        >
          <fieldset
            disabled={!editable}
            aria-label="Formatação da evolução"
            className="flex min-w-0 flex-wrap items-center gap-0.5 rounded-t-md border border-b-0 border-clinical-border bg-clinical-surface-subtle/80 px-1.5 py-1 backdrop-blur-sm"
          >
            <Button
              type="button"
              size="sm"
              variant={showTypography ? "secondary" : "ghost"}
              aria-expanded={showTypography}
              onClick={() => setShowTypography(!showTypography)}
            >
              Mais formatação
            </Button>
            <>
              <Select
                aria-label="Título"
                className="w-auto min-w-28 text-xs!"
                value={formatting.level}
                onChange={(event) => {
                  const level = levels.find((item) => String(item) === event.target.value);
                  run((chain) => (level ? chain.setHeading({ level }) : chain.setParagraph()));
                }}
              >
                <option value="0">Texto normal</option>
                {levels.map((level) => (
                  <option key={level} value={level}>
                    Título {level}
                  </option>
                ))}
              </Select>
              {showTypography && (
                <div className="flex flex-wrap items-center gap-1">
                  <Select
                    aria-label="Fonte"
                    className="w-auto text-xs!"
                    value={formatting.typography.fontFamily ?? ""}
                    onChange={(event) =>
                      run((chain) =>
                        chain.setMark("clinicalTypography", {
                          fontFamily: event.target.value || null,
                        }),
                      )
                    }
                  >
                    <option value="">Fonte padrão</option>
                    {clinicalFontFamilies.map((font) => (
                      <option key={font} value={font}>
                        {font}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Tamanho da fonte"
                    className="w-auto text-xs!"
                    value={formatting.typography.fontSize ?? ""}
                    onChange={(event) =>
                      run((chain) =>
                        chain.setMark("clinicalTypography", {
                          fontSize: Number(event.target.value) || null,
                        }),
                      )
                    }
                  >
                    <option value="">Tamanho</option>
                    {clinicalFontSizes.map((size) => (
                      <option key={size} value={size}>
                        {size} px
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Cor do texto"
                    className="w-auto text-xs!"
                    value={formatting.typography.color ?? ""}
                    onChange={(event) =>
                      run((chain) =>
                        chain.setMark("clinicalTypography", { color: event.target.value || null }),
                      )
                    }
                  >
                    <option value="">Cor padrão</option>
                    {clinicalTextColors.map((color, index) => (
                      <option key={color} value={color}>
                        {["Vermelho", "Azul", "Verde", "Marrom", "Roxo"][index]}
                      </option>
                    ))}
                  </Select>
                  <Select
                    aria-label="Realce do texto"
                    className="w-auto text-xs!"
                    value={formatting.typography.highlight ?? ""}
                    onChange={(event) =>
                      run((chain) =>
                        chain.setMark("clinicalTypography", {
                          highlight: event.target.value || null,
                        }),
                      )
                    }
                  >
                    <option value="">Sem realce</option>
                    {clinicalHighlights.map((color, index) => (
                      <option key={color} value={color}>
                        {["Amarelo", "Verde", "Azul", "Rosa"][index]}
                      </option>
                    ))}
                  </Select>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => run((chain) => chain.unsetMark("clinicalTypography"))}
                  >
                    Limpar estilo
                  </Button>
                </div>
              )}
            </>
            {[
              showTypography ? inlineTools : inlineTools.filter(({ name }) => name === "bold"),
              showTypography ? blockTools : blockTools.filter(({ name }) => name === "bulletList"),
            ].map((group, index) => (
              <div key={index === 0 ? "inline" : "block"} className="flex items-center gap-0.5">
                <ToolbarDivider />
                {group.map(({ name, label, Icon, run: command }) => (
                  <ToolbarButton
                    key={name}
                    label={label}
                    active={formatting.marks.includes(name)}
                    onClick={() => run(command)}
                  >
                    <Icon size={15} />
                  </ToolbarButton>
                ))}
                {index === 1 && showTypography ? (
                  <>
                    <ToolbarButton
                      label="Subir hierarquia"
                      disabled={!formatting.canLift}
                      onClick={() => run((chain) => chain.liftListItem(formatting.listItem))}
                    >
                      <IndentDecrease size={15} />
                    </ToolbarButton>
                    <ToolbarButton
                      label="Descer hierarquia"
                      disabled={!formatting.canSink}
                      onClick={() => run((chain) => chain.sinkListItem(formatting.listItem))}
                    >
                      <IndentIncrease size={15} />
                    </ToolbarButton>
                  </>
                ) : null}
              </div>
            ))}
            {showTypography && (
              <div className="flex items-center gap-0.5">
                <ToolbarDivider />
                {alignments.map(({ value: align, label, Icon }) => (
                  <ToolbarButton
                    key={align}
                    label={label}
                    active={formatting.align === align}
                    onClick={() =>
                      run((chain) =>
                        chain.updateAttributes(formatting.level ? "heading" : "paragraph", {
                          textAlign: align,
                        }),
                      )
                    }
                  >
                    <Icon size={15} />
                  </ToolbarButton>
                ))}
              </div>
            )}
            <div className="flex items-center gap-0.5">
              <ToolbarDivider />
              <ToolbarButton label="Inserir tabela" onClick={() => run(insertTable)}>
                <Table2 size={15} />
              </ToolbarButton>
              {showTypography && (
                <>
                  <ToolbarButton
                    label="Inserir link"
                    active={formatting.isLink}
                    expanded={panel === "link"}
                    controls={panel === "link" ? panelId : undefined}
                    onClick={() => {
                      if (panel === "link") closePanel();
                      else setPanel("link");
                    }}
                  >
                    <Link2 size={15} />
                  </ToolbarButton>
                  <ToolbarButton
                    label="Linha divisória"
                    onClick={() => run((chain) => chain.setHorizontalRule())}
                  >
                    <Minus size={15} />
                  </ToolbarButton>
                </>
              )}
            </div>
            {showTypography && (
              <div className="flex items-center gap-0.5">
                <ToolbarDivider />
                <ToolbarButton
                  label="Desfazer (Ctrl+Z)"
                  disabled={!(yjsDoc ? collaborativeHistory.canUndo : formatting.canUndo)}
                  onClick={() => run((chain) => chain.undo())}
                >
                  <Undo2 size={15} />
                </ToolbarButton>
                <ToolbarButton
                  label="Refazer (Ctrl+Y)"
                  disabled={!(yjsDoc ? collaborativeHistory.canRedo : formatting.canRedo)}
                  onClick={() => run((chain) => chain.redo())}
                >
                  <Redo2 size={15} />
                </ToolbarButton>
              </div>
            )}
            <div className="flex items-center gap-0.5">
              <ToolbarDivider />
              {allowDictation && (
                <ToolbarButton
                  active={dictationState === "listening"}
                  disabled={dictationState === "checking"}
                  onClick={() =>
                    void toggle((text) => {
                      if (editor.isEditable)
                        run((chain) =>
                          chain.insertContent({
                            type: "paragraph",
                            content: [{ type: "text", text }],
                          }),
                        );
                    })
                  }
                  label={
                    dictationState === "unsupported"
                      ? "Ditado indisponível neste navegador"
                      : "Ditado por voz"
                  }
                >
                  {dictationState === "listening" ? <MicOff size={15} /> : <Mic size={15} />}
                </ToolbarButton>
              )}
              <ToolbarButton label="Estruturar SOAP" onClick={() => requestSoap(editor)}>
                <WandSparkles size={15} />
              </ToolbarButton>
              <ToolbarButton
                label="Preferências do editor"
                active={panel === "preferences"}
                expanded={panel === "preferences"}
                controls={panel === "preferences" ? panelId : undefined}
                onClick={() => {
                  if (panel === "preferences") closePanel();
                  else setPanel("preferences");
                }}
              >
                <Settings2 size={15} />
              </ToolbarButton>
              <ToolbarButton
                label={focusMode ? "Sair do modo foco" : "Modo foco"}
                active={focusMode}
                onClick={() => {
                  setFocusMode(!focusMode);
                  closePanel();
                }}
              >
                {focusMode ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </ToolbarButton>
            </div>
          </fieldset>

          {editable && formatting.isTable ? (
            <fieldset
              aria-label="Editar tabela"
              className="flex flex-wrap items-center gap-0.5 border-x border-t border-clinical-border bg-clinical-surface px-1.5 py-0.5"
            >
              {tableCommands.map(({ label, run: command }) => (
                <Button
                  key={label}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => run(command)}
                >
                  {label}
                </Button>
              ))}
            </fieldset>
          ) : null}

          {editable && panel === "soap" ? (
            <fieldset
              aria-label="Confirmar estruturação em SOAP"
              className="grid gap-1.5 border-x border-t border-clinical-border bg-clinical-surface-subtle px-2 py-1.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-auto font-medium text-clinical-text">
                  Prévia da organização em SOAP (preserva formatação)
                </span>
                <Button
                  type="button"
                  size="sm"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => applySoap(editor)}
                >
                  Aplicar SOAP
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={closePanel}
                >
                  Cancelar
                </Button>
              </div>
              <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded border border-clinical-border bg-clinical-surface p-2 font-sans text-xs text-clinical-muted">
                {richTextToPlainText(structureClinicalNote(readRichText(editor.getJSON())))}
              </pre>
            </fieldset>
          ) : null}

          {editable && panel === "link" ? (
            <EditorLinkForm
              id={panelId}
              editor={editor}
              initialHref={typeof href === "string" ? href : "https://"}
              editing={formatting.isLink}
              onClose={closePanel}
            />
          ) : null}
          {editable && panel === "preferences" ? (
            <EditorPreferencesForm
              id={panelId}
              preferences={preferences}
              onChange={updatePreferences}
              onReset={resetPreferences}
              onClose={closePanel}
            />
          ) : null}

          {activeOptionId && trigger ? (
            <>
              {/* eslint-disable jsx-a11y/prefer-tag-over-role -- Rich suggestions must use the editor caret and expose their active descendant without moving focus to a native select. */}
              <div
                ref={menuRef}
                id={menuId}
                role="listbox"
                aria-label={trigger.marker === "/" ? "Comandos do editor" : "Macros de texto"}
                className="absolute top-full z-10 max-h-64 w-[calc(100%-0.5rem)] max-w-xs overflow-y-auto rounded-md border border-clinical-border bg-clinical-surface p-1 shadow-lg"
              >
                {choices.map((choice, index) => (
                  <button
                    key={choice.id}
                    id={menuId + "-" + index}
                    type="button"
                    role="option"
                    aria-selected={index === selectedIndex}
                    tabIndex={-1}
                    className="block w-full rounded px-2 py-1.5 text-left text-sm text-clinical-text hover:bg-clinical-surface-subtle aria-selected:bg-clinical-primary/15"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => executeChoice(editor, choice)}
                  >
                    <span className="block truncate font-medium">{choice.label}</span>
                    {choice.detail ? (
                      <span className="block truncate text-xs text-clinical-muted">
                        {choice.detail}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
              {/* eslint-enable jsx-a11y/prefer-tag-over-role */}
            </>
          ) : null}
        </div>

        <EditorContent
          editor={editor}
          className={
            "clinical-editor-content min-w-0 bg-clinical-surface" +
            (focusMode ? " flex flex-1 flex-col [&>.ProseMirror]:flex-1" : "") +
            (compact && !focusMode ? " [&>.ProseMirror]:min-h-32!" : "")
          }
          data-font-size={preferences.fontSize}
          data-line-height={preferences.lineHeight}
          data-reading-width={preferences.readingWidth}
        />

        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded-b-md border border-t-0 border-clinical-border bg-clinical-surface-subtle px-1.5 py-0.5 text-xs text-clinical-muted">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(richTextToPlainText(editor.getJSON()));
                setCopyFeedback("Copiado");
              } catch {
                setCopyFeedback("Não foi possível copiar o texto.");
              }
            }}
          >
            Copiar
          </Button>
          {copyFeedback ? <output>{copyFeedback}</output> : null}
          {editable && clinicalShortcuts ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-expanded={macrosOpen}
              onClick={() => {
                // Inside a modal or focus mode, macros are a panel of that
                // same modal, never a second dialog stacked on top of it.
                setMacrosInline(
                  Boolean(
                    focusMode ||
                    wrapperRef.current?.closest('dialog[open], [role="dialog"][aria-modal="true"]'),
                  ),
                );
                setMacrosOpen((open) => !open);
              }}
            >
              Macros (;)
            </Button>
          ) : null}
          {preferences.showWordCount ? (
            <span className="tabular-nums">
              {formatting.words} {formatting.words === 1 ? "palavra" : "palavras"} ·{" "}
              {formatting.characters} {formatting.characters === 1 ? "caractere" : "caracteres"}
            </span>
          ) : null}
          {editable ? (
            <span className="ml-auto">
              {clinicalShortcuts ? "/ comandos · ; macros" : "/ comandos"}
            </span>
          ) : null}
        </div>

        {!allowDictation && editable && formatting.aiFields > 0 && (
          <Button type="button" variant="secondary" onClick={() => convertAiFieldsToText(editor)}>
            Converter campos IA em texto
          </Button>
        )}
        {allowDictation && dictationState === "unsupported" ? (
          <output className="mt-1 block text-xs text-clinical-warning-ink">
            Ditado local em português indisponível neste navegador.
          </output>
        ) : null}
        {allowDictation && dictationState === "error" ? (
          <p className="mt-1 text-xs text-clinical-danger-ink" role="alert">
            O ditado foi interrompido. O texto já inserido foi mantido. Confira a permissão do
            microfone e tente novamente.
          </p>
        ) : null}
      </div>
      {editable && clinicalShortcuts ? (
        macrosInline ? (
          macrosOpen ? (
            <ClinicalMacrosPanel onClose={() => setMacrosOpen(false)} />
          ) : null
        ) : (
          <ClinicalMacrosDialog open={macrosOpen} onClose={() => setMacrosOpen(false)} />
        )
      ) : null}
    </div>
  );
}

function ToolbarDivider() {
  return <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-clinical-border" />;
}

function ToolbarButton({
  active,
  controls,
  expanded,
  onClick,
  children,
  disabled = false,
  label,
}: {
  active?: boolean;
  controls?: string | undefined;
  expanded?: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  label: string;
}) {
  return (
    <Tooltip label={label}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={
          "min-h-9 min-w-9 md:min-h-8 md:min-w-8 " +
          (active
            ? "bg-clinical-primary/15 text-clinical-primary! hover:bg-clinical-primary/20!"
            : "")
        }
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
        aria-label={label}
        aria-controls={controls}
        aria-expanded={expanded}
        aria-pressed={active}
      >
        {children}
      </Button>
    </Tooltip>
  );
}

const editorPopover =
  "absolute inset-x-0 top-full z-20 grid w-full max-w-md gap-2 rounded-md border border-clinical-border bg-clinical-surface p-3 text-sm shadow-lg";

function EditorLinkForm({
  editor,
  id,
  initialHref,
  editing,
  onClose,
}: {
  editor: Editor;
  id: string;
  initialHref: string;
  editing: boolean;
  onClose: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [href, setHref] = useState(initialHref);
  const [error, setError] = useState("");

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  function applyLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = href.trim();
    if (!/^(?:https?:\/\/|mailto:)\S+$/iu.test(address) || !URL.canParse(address)) {
      setError("Informe um endereço válido que comece com https://, http:// ou mailto:.");
      return;
    }

    const chain = editor.chain().focus();
    if (!editing && editor.state.selection.empty) {
      chain
        .insertContent([
          {
            type: "text",
            text: address,
            marks: [{ type: "link", attrs: { href: address } }],
          },
          { type: "text", text: " " },
        ])
        .unsetMark("link")
        .run();
    } else {
      chain.extendMarkRange("link").setLink({ href: address }).run();
    }
    onClose();
    editor.view.focus();
  }

  return (
    <form id={id} className={editorPopover} aria-label="Inserir link" onSubmit={applyLink}>
      <Field label="Endereço do link">
        <Input
          ref={inputRef}
          value={href}
          onChange={(event) => {
            setHref(event.target.value);
            setError("");
          }}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? id + "-erro" : undefined}
          autoComplete="off"
          inputMode="url"
          spellCheck={false}
        />
      </Field>
      {error ? (
        <p id={id + "-erro"} role="alert" className="text-xs text-clinical-danger-ink">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-1">
        <Button type="submit" size="sm">
          Aplicar
        </Button>
        {editing ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              editor.chain().focus().extendMarkRange("link").unsetLink().run();
              onClose();
            }}
          >
            Remover link
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

const preferencesFields = [
  {
    key: "fontSize",
    label: "Tamanho do texto",
    options: { compact: "Pequeno", normal: "Normal", comfortable: "Grande" },
  },
  {
    key: "lineHeight",
    label: "Espaçamento entre linhas",
    options: { compact: "Compacto", normal: "Normal", relaxed: "Amplo" },
  },
  {
    key: "readingWidth",
    label: "Largura de leitura",
    options: { comfortable: "Confortável", full: "Completa" },
  },
] as const;

function EditorPreferencesForm({
  id,
  preferences,
  onChange,
  onReset,
  onClose,
}: {
  id: string;
  preferences: EditorPreferences;
  onChange: (patch: Partial<EditorPreferences>) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const firstField = useRef<HTMLSelectElement>(null);

  useLayoutEffect(() => {
    firstField.current?.focus();
  }, []);

  return (
    <fieldset id={id} aria-label="Preferências do editor" className={editorPopover}>
      <div className="grid gap-2 sm:grid-cols-3">
        {preferencesFields.map(({ key, label, options }, index) => (
          <Field key={key} label={label}>
            <Select
              ref={index === 0 ? firstField : null}
              value={preferences[key]}
              onChange={(event) => onChange({ [key]: event.target.value })}
            >
              {Object.entries(options).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          className="accent-clinical-primary"
          checked={preferences.showWordCount}
          onChange={(event) => onChange({ showWordCount: event.target.checked })}
        />
        Mostrar contagem de palavras e caracteres
      </label>
      <div className="flex flex-wrap justify-between gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={onReset}>
          Restaurar padrão
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>
          Fechar
        </Button>
      </div>
    </fieldset>
  );
}
