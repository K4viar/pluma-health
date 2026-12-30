import { yjsChildren } from "@pluma/client-runtime/realtime";
import { plainTextRun, readClinicalTemplateField } from "@pluma/shared/rich-text";
import {
  createRelativePositionFromTypeIndex,
  relativePositionToJSON,
  UndoManager,
  XmlElement,
  XmlText,
  type XmlFragment,
} from "yjs";
import type { JsonValue } from "@pluma/contracts/shared";

const editorOrigin = Object.freeze({ editor: "android-clinical-note" });

export type NoteFormat =
  "paragraph" | "heading1" | "heading2" | "heading3" | "blockquote" | "bulletList" | "orderedList";
export type NoteAlignment = "left" | "center" | "right";

export interface NoteBlock {
  id: string;
  node: XmlElement;
  version: string;
  text: string;
  view: NoteView;
}

export interface NoteView {
  id: string;
  type: string;
  attributes: Record<string, unknown>;
  content: NoteView[];
  runs: { id: string; text: string; attributes: Record<string, unknown> }[];
}

function noteView(node: XmlElement | XmlText): NoteView {
  const id = noteNodeId(node);
  if (node instanceof XmlText) {
    let offset = 0;
    const delta: { insert: unknown; attributes?: Record<string, unknown> }[] = node.toDelta();
    return {
      id,
      type: "text",
      attributes: {},
      content: [],
      runs: delta.flatMap((part) => {
        const key = `${id}:${offset}`;
        offset += typeof part.insert === "string" ? part.insert.length : 1;
        return typeof part.insert === "string"
          ? [{ id: key, text: part.insert, attributes: { ...part.attributes } }]
          : [];
      }),
    };
  }
  return {
    id,
    type: node.nodeName,
    attributes: { ...node.getAttributes() },
    runs: [],
    content: node
      .toArray()
      .flatMap((child) =>
        child instanceof XmlElement || child instanceof XmlText ? [noteView(child)] : [],
      ),
  };
}

function element(name: string, attributes: Record<string, JsonValue> = {}) {
  const node = new XmlElement<Record<string, JsonValue>>(name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Yjs serializes validated JSON attributes, but XmlFragment.insert fixes the attribute type to string.
  return node as unknown as XmlElement;
}

function textNode(text: string, attributes: Record<string, unknown> = {}) {
  const node = new XmlText();
  if (text) node.insert(0, text, attributes);
  return node;
}

function replaceAiFields(parent: XmlFragment) {
  parent.toArray().forEach((node, index) => {
    if (!(node instanceof XmlElement)) return;
    if (node.nodeName !== "clinicalTemplateField") {
      replaceAiFields(node);
      return;
    }
    const field = readClinicalTemplateField({ type: node.nodeName, attrs: node.getAttributes() });
    parent.delete(index, 1);
    parent.insert(index, [textNode((field?.label || "Campo") + ": ")]);
  });
}

export function convertNoteAiFieldsToText(fragment: XmlFragment) {
  fragment.doc?.transact(() => replaceAiFields(fragment), editorOrigin);
}

export function noteText(node: XmlFragment | XmlText): string {
  if (node instanceof XmlText) {
    const delta: { insert: unknown; attributes?: Record<string, unknown> }[] = node.toDelta();
    return delta
      .map((part) =>
        typeof part.insert === "string"
          ? plainTextRun(part.insert, Boolean(part.attributes?.strike))
          : "",
      )
      .join("");
  }
  if (node instanceof XmlElement && node.nodeName === "hardBreak") return "\n";
  if (node instanceof XmlElement && node.nodeName === "horizontalRule") return "---";
  const inline =
    node instanceof XmlElement && ["paragraph", "heading", "codeBlock"].includes(node.nodeName);
  const text = node
    .toArray()
    .map((child) =>
      child instanceof XmlElement || child instanceof XmlText ? noteText(child) : "",
    )
    .join(inline ? "" : "\n");
  if (node instanceof XmlElement && node.nodeName === "taskItem") {
    const task: XmlElement<Record<string, JsonValue>> = node;
    return `${task.getAttribute("checked") === true ? "[x]" : "[ ]"} ${text}`;
  }
  return text;
}

function nodeSnapshot(node: XmlFragment | XmlText): unknown {
  if (node instanceof XmlText) return node.toDelta();
  return {
    type: node instanceof XmlElement ? node.nodeName : "doc",
    attributes: node instanceof XmlElement ? node.getAttributes() : {},
    content: node
      .toArray()
      .map((child) =>
        child instanceof XmlElement || child instanceof XmlText ? nodeSnapshot(child) : null,
      ),
  };
}

export function noteVersion(fragment: XmlFragment) {
  return JSON.stringify(nodeSnapshot(fragment));
}

function describeBlock(node: XmlElement): NoteBlock {
  return {
    id: JSON.stringify(relativePositionToJSON(createRelativePositionFromTypeIndex(node, 0))),
    node,
    version: noteVersion(node),
    text: noteText(node),
    view: noteView(node),
  };
}

function noteNodeId(node: XmlElement | XmlText) {
  return JSON.stringify(relativePositionToJSON(createRelativePositionFromTypeIndex(node, 0)));
}

export function listNoteBlocks(fragment: XmlFragment): NoteBlock[] {
  return fragment
    .toArray()
    .flatMap((node) => (node instanceof XmlElement ? [describeBlock(node)] : []));
}

export function listTextBlocks(fragment: XmlFragment): NoteBlock[] {
  if (
    fragment instanceof XmlElement &&
    ["paragraph", "heading", "codeBlock"].includes(fragment.nodeName)
  )
    return [describeBlock(fragment)];
  return fragment
    .toArray()
    .flatMap((node) => (node instanceof XmlElement ? listTextBlocks(node) : []));
}

function listTaskItems(fragment: XmlFragment): NoteBlock[] {
  const children = fragment
    .toArray()
    .flatMap((node) => (node instanceof XmlElement ? listTaskItems(node) : []));
  return fragment instanceof XmlElement && fragment.nodeName === "taskItem"
    ? [describeBlock(fragment), ...children]
    : children;
}

function isWithinTaskItem(node: XmlElement): boolean {
  for (let parent = node.parent; parent instanceof XmlElement; parent = parent.parent) {
    if (parent.nodeName === "taskItem") return true;
  }
  return false;
}

export function reviewNoteBlock(block: NoteBlock) {
  return {
    block,
    taskItems: listTaskItems(block.node),
    paragraphs: listTextBlocks(block.node).map((textBlock) => ({
      block: textBlock,
      runs: listNoteRuns(textBlock.node),
      inTaskItem: isWithinTaskItem(textBlock.node),
    })),
  };
}

export function createNoteViewStore(fragment: XmlFragment) {
  let version = noteVersion(fragment);
  let snapshot = listNoteBlocks(fragment);
  const listeners = new Set<() => void>();
  const refresh = () => {
    const next = noteVersion(fragment);
    if (next === version) return false;
    version = next;
    snapshot = listNoteBlocks(fragment);
    return true;
  };
  const notify = () => {
    if (!refresh()) return;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => {
      refresh();
      return snapshot;
    },
    subscribe: (listener: () => void) => {
      if (!listeners.size) fragment.observeDeep(notify);
      listeners.add(listener);
      refresh();
      return () => {
        listeners.delete(listener);
        if (!listeners.size) fragment.unobserveDeep(notify);
      };
    },
  };
}

function edit(fragment: XmlFragment, change: () => void) {
  const doc = fragment.doc;
  if (!doc) throw new Error("A evolução compartilhada não está mais disponível.");
  doc.transact(change, editorOrigin);
}

function currentBlock(fragment: XmlFragment, reviewed: NoteBlock) {
  const candidates =
    reviewed.node.nodeName === "taskItem"
      ? listTaskItems(fragment)
      : [...listNoteBlocks(fragment), ...listTextBlocks(fragment)];
  const current = candidates.find((block) => block.node === reviewed.node);
  if (!current || current.version !== reviewed.version)
    throw new Error("Este bloco mudou em outra sessão. Reabra a versão atual antes de editar.");
  return current.node;
}

function cloneChildren(node: XmlFragment) {
  return node
    .toArray()
    .flatMap((child) =>
      child instanceof XmlElement || child instanceof XmlText ? [child.clone()] : [],
    );
}

function paragraph(text = "") {
  const node = element("paragraph");
  node.insert(0, [textNode(text)]);
  return node;
}

function formattedBlock(text: string, format: NoteFormat) {
  if (format.startsWith("heading")) {
    const node = element("heading", { level: Number(format.at(-1)) });
    node.insert(0, [textNode(text)]);
    return node;
  }
  const node = paragraph(text);
  if (format === "paragraph") return node;
  const wrapper = element(format);
  if (format === "blockquote") wrapper.insert(0, [node]);
  else {
    const item = element("listItem");
    item.insert(0, [node]);
    wrapper.insert(0, [item]);
  }
  return wrapper;
}

export function appendReviewedTemplate(fragment: XmlFragment, nodes: readonly JsonValue[]) {
  const blocks = yjsChildren(nodes);
  if (!blocks.length || blocks.some((n) => n instanceof XmlText))
    throw new Error("Modelo sem blocos válidos.");
  edit(fragment, () => fragment.push(blocks));
}

export function appendNoteBlock(fragment: XmlFragment, text: string, format: NoteFormat) {
  edit(fragment, () => fragment.push([formattedBlock(text.trim(), format)]));
}

export function setNoteBlockFormat(fragment: XmlFragment, reviewed: NoteBlock, format: NoteFormat) {
  const current = currentBlock(fragment, reviewed);
  const index = fragment.toArray().indexOf(current);
  if (index < 0 || current.nodeName === "table")
    throw new Error("Escolha um bloco de texto fora da tabela.");
  const isList = current.nodeName === "bulletList" || current.nodeName === "orderedList";
  const isText = ["paragraph", "heading", "codeBlock"].includes(current.nodeName);
  if (!isText && !isList && current.nodeName !== "blockquote")
    throw new Error(
      "Este tipo de bloco deve ser editado na outra sessão; seu conteúdo será preservado.",
    );
  let replacement: XmlElement[];
  if (format === "paragraph" && !isText) {
    replacement = isList
      ? current
          .toArray()
          .flatMap((item) =>
            item instanceof XmlElement
              ? cloneChildren(item).filter(
                  (child): child is XmlElement => child instanceof XmlElement,
                )
              : [],
          )
      : cloneChildren(current).filter((child): child is XmlElement => child instanceof XmlElement);
  } else if ((format === "paragraph" || format.startsWith("heading")) && isText) {
    const block = element(format === "paragraph" ? "paragraph" : "heading", {
      ...Object.fromEntries(
        Object.entries(current.getAttributes()).filter(([key]) => key !== "level"),
      ),
      ...(format !== "paragraph" ? { level: Number(format.at(-1)) } : {}),
    });
    block.insert(0, cloneChildren(current));
    replacement = [block];
  } else if (format === "bulletList" || format === "orderedList") {
    const list = element(format);
    if (isList) list.insert(0, cloneChildren(current));
    else {
      const item = element("listItem");
      if (current.nodeName === "heading") {
        const content = element("paragraph");
        content.insert(0, cloneChildren(current));
        item.insert(0, [content]);
      } else
        item.insert(
          0,
          current.nodeName === "paragraph" ? [current.clone()] : [paragraph(), current.clone()],
        );
      list.insert(0, [item]);
    }
    replacement = [list];
  } else if (format === "blockquote") {
    if (current.nodeName === "blockquote") return;
    const quote = element("blockquote");
    quote.insert(0, [current.clone()]);
    replacement = [quote];
  } else throw new Error("Remova a lista ou citação antes de transformar o bloco em título.");
  if (!replacement.length) replacement = [paragraph()];
  edit(fragment, () => {
    fragment.delete(index, 1);
    fragment.insert(index, replacement);
  });
}

export function setNoteAlignment(
  fragment: XmlFragment,
  reviewed: NoteBlock,
  alignment: NoteAlignment,
) {
  const current = currentBlock(fragment, reviewed);
  if (!["paragraph", "heading"].includes(current.nodeName))
    throw new Error("Escolha um parágrafo ou título para alinhar.");
  edit(fragment, () => current.setAttribute("textAlign", alignment));
}

export function resizeNoteList(fragment: XmlFragment, reviewed: NoteBlock, remove: boolean) {
  const list = currentBlock(fragment, reviewed);
  if (list.nodeName !== "bulletList" && list.nodeName !== "orderedList")
    throw new Error("Selecione uma lista.");
  if (remove && list.length <= 1)
    throw new Error("Mantenha ao menos um item ou transforme a lista em texto normal.");
  edit(fragment, () => {
    if (remove) list.delete(list.length - 1, 1);
    else {
      const item = element("listItem");
      item.insert(0, [paragraph()]);
      list.push([item]);
    }
  });
}

export function fillEmptyNoteBlock(
  fragment: XmlFragment,
  reviewed: NoteBlock,
  text: string,
  marks: Record<string, unknown> = {},
) {
  const current = currentBlock(fragment, reviewed);
  if (current.length > 0 && noteText(current))
    throw new Error("Escolha o trecho existente para corrigir.");
  edit(fragment, () => {
    if (current.length) current.delete(0, current.length);
    current.push([
      textNode(
        text,
        Object.fromEntries(Object.entries(marks).filter(([, value]) => value !== null)),
      ),
    ]);
  });
}

export function toggleNoteTaskItem(fragment: XmlFragment, reviewed: NoteBlock) {
  const current: XmlElement<Record<string, JsonValue>> = currentBlock(fragment, reviewed);
  if (current.nodeName !== "taskItem") throw new Error("Selecione um item da lista de tarefas.");
  edit(fragment, () => current.setAttribute("checked", current.getAttribute("checked") !== true));
}

export function toggleNoteTask(fragment: XmlFragment, reviewed: NoteBlock) {
  const current = currentBlock(fragment, reviewed);
  if (!["paragraph", "heading"].includes(current.nodeName))
    throw new Error("Escolha um parágrafo ou título.");
  const first = current.toArray()[0];
  const prefix = /^\[[ xX]\] /u.exec(noteText(current))?.[0];
  let remaining = prefix?.length ?? 0;
  const removals: { node: XmlText; length: number }[] = [];
  for (const node of current.toArray()) {
    if (!remaining) break;
    if (!(node instanceof XmlText))
      throw new Error("Reabra o parágrafo antes de alterar a tarefa.");
    let length = 0;
    const delta: { insert: unknown }[] = node.toDelta();
    for (const part of delta) {
      if (!remaining) break;
      if (typeof part.insert !== "string")
        throw new Error(
          "A marca da tarefa contém um elemento não textual. Revise o parágrafo antes de editar.",
        );
      const count = Math.min(remaining, part.insert.length);
      remaining -= count;
      length += count;
    }
    removals.push({ node, length });
  }
  if (remaining) throw new Error("A marca da tarefa mudou. Reabra o parágrafo.");
  edit(fragment, () => {
    for (const { node, length } of removals) node.delete(0, length);
    if (first instanceof XmlText) {
      first.insert(0, prefix === "[ ] " ? "[x] " : prefix ? "" : "[ ] ", {});
    } else current.insert(0, [textNode("[ ] ")]);
  });
}

function tableRow(columns: number) {
  const row = element("tableRow");
  row.insert(
    0,
    Array.from({ length: columns }, () => {
      const cell = element("tableCell");
      cell.insert(0, [paragraph()]);
      return cell;
    }),
  );
  return row;
}

export function appendNoteTable(fragment: XmlFragment) {
  const table = element("table");
  table.insert(
    0,
    Array.from({ length: 3 }, () => tableRow(2)),
  );
  edit(fragment, () => fragment.push([table]));
}

export function resizeNoteTable(
  fragment: XmlFragment,
  reviewed: NoteBlock,
  action: "addRow" | "addColumn" | "removeRow" | "removeColumn",
) {
  const table = currentBlock(fragment, reviewed);
  if (table.nodeName !== "table") throw new Error("Selecione uma tabela.");
  const rows = table
    .toArray()
    .filter(
      (node): node is XmlElement => node instanceof XmlElement && node.nodeName === "tableRow",
    );
  const columns = rows[0]?.length ?? 0;
  if (!rows.length || !columns || rows.some((row) => row.length !== columns))
    throw new Error("A estrutura desta tabela precisa ser revisada na outra sessão.");
  if ((action === "addRow" && rows.length >= 30) || (action === "addColumn" && columns >= 8))
    throw new Error("Use até 30 linhas e 8 colunas por tabela neste editor.");
  if ((action === "removeRow" && rows.length <= 1) || (action === "removeColumn" && columns <= 1))
    throw new Error("Mantenha ao menos uma linha e uma coluna na tabela.");
  edit(fragment, () => {
    if (action === "addRow") table.push([tableRow(columns)]);
    else if (action === "removeRow") table.delete(table.length - 1, 1);
    else
      for (const row of rows) {
        if (action === "removeColumn") row.delete(row.length - 1, 1);
        else {
          const cell = element("tableCell");
          cell.insert(0, [paragraph()]);
          row.push([cell]);
        }
      }
  });
}

export function removeNoteBlock(fragment: XmlFragment, reviewed: NoteBlock) {
  const current = currentBlock(fragment, reviewed);
  const index = fragment.toArray().indexOf(current);
  if (index < 0) throw new Error("Escolha o bloco inteiro para remover.");
  edit(fragment, () => fragment.delete(index, 1));
}

export function createNoteHistory(fragment: XmlFragment) {
  let manager: UndoManager | undefined;
  let snapshot = "0:0";
  const listeners = new Set<() => void>();
  const publish = () => {
    snapshot = `${manager?.undoStack.length ?? 0}:${manager?.redoStack.length ?? 0}`;
    for (const listener of listeners) listener();
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!manager) {
        manager = new UndoManager(fragment, {
          trackedOrigins: new Set([editorOrigin]),
          captureTimeout: 0,
        });
        manager.on("stack-item-added", publish);
        manager.on("stack-item-popped", publish);
        manager.on("stack-cleared", publish);
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          manager?.destroy();
          manager = undefined;
          snapshot = "0:0";
        }
      };
    },
    undo: () => {
      manager?.undo();
    },
    redo: () => {
      manager?.redo();
    },
  };
}

export interface NoteRun {
  id: string;
  node: XmlText;
  version: string;
  offset: number;
  text: string;
  attributes: Record<string, unknown> | undefined;
}

export function listNoteRuns(fragment: XmlFragment): NoteRun[] {
  return fragment.toArray().flatMap((node): NoteRun[] => {
    if (node instanceof XmlElement) return listNoteRuns(node);
    if (!(node instanceof XmlText)) return [];
    const parts: { insert: unknown; attributes?: Record<string, unknown> }[] = node.toDelta();
    let offset = 0;
    const version = JSON.stringify(parts);
    return parts.flatMap(({ insert, attributes }) => {
      if (typeof insert !== "string") {
        offset++;
        return [];
      }
      const id = JSON.stringify(
        relativePositionToJSON(createRelativePositionFromTypeIndex(node, offset)),
      );
      const part = { id, node, version, offset, text: insert, attributes };
      offset += insert.length;
      return insert.length ? [part] : [];
    });
  });
}

export function correctNoteRun(
  fragment: XmlFragment,
  reviewed: NoteRun,
  replacement: string,
  marks: Record<string, unknown> = {},
  range?: { start: number; end: number },
) {
  const current = listNoteRuns(fragment).find(
    ({ node, offset }) => node === reviewed.node && offset === reviewed.offset,
  );
  if (!current || current.version !== reviewed.version) {
    throw new Error("Este trecho mudou em outra sessão. Reabra a versão atual antes de corrigir.");
  }
  const selection =
    range && range.end > range.start ? range : { start: 0, end: replacement.length };
  if (selection.start < 0 || selection.end > replacement.length)
    throw new Error("Selecione novamente o trecho a formatar.");
  edit(fragment, () => {
    if (replacement !== current.text) current.node.delete(current.offset, current.text.length);
    if (replacement.length) {
      if (replacement !== current.text)
        current.node.insert(current.offset, replacement, current.attributes ?? {});
      if (Object.keys(marks).length && selection.end > selection.start)
        current.node.format(
          current.offset + selection.start,
          selection.end - selection.start,
          marks,
        );
    }
  });
}
