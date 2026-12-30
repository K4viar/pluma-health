import { clinicalNoteEvidence, richTextToPlainText } from "@pluma/shared/rich-text";
import { expect, test } from "bun:test";
import { Editor, getSchema } from "@tiptap/react";
import { prosemirrorJSONToYDoc, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import { applyUpdate, Doc, encodeStateAsUpdate, encodeStateVector, XmlElement, XmlText } from "yjs";
import { createClinicalEditorExtensions } from "../src/components/clinical-editor";
import {
  appendReviewedTemplate,
  appendNoteBlock,
  appendNoteTable,
  correctNoteRun,
  createNoteHistory,
  createNoteViewStore,
  fillEmptyNoteBlock,
  listNoteBlocks,
  listNoteRuns,
  listTextBlocks,
  noteText,
  noteVersion,
  reviewNoteBlock,
  resizeNoteTable,
  setNoteAlignment,
  setNoteBlockFormat,
  toggleNoteTask,
  toggleNoteTaskItem,
} from "../../android/src/screens/patients/note-edit";

const schema = getSchema(createClinicalEditorExtensions());
const sample = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 2, textAlign: "center" },
      content: [{ type: "text", text: "Evolução", marks: [{ type: "bold" }] }],
    },
    {
      type: "paragraph",
      attrs: { textAlign: "right" },
      content: [
        { type: "text", text: "Ação clínica", marks: [{ type: "italic" }, { type: "underline" }] },
        { type: "hardBreak" },
        {
          type: "text",
          text: "Fonte",
          marks: [
            { type: "link", attrs: { href: "https://example.org/guia" } },
            { type: "strike" },
          ],
        },
      ],
    },
    {
      type: "blockquote",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Relato preservado" }] }],
    },
    {
      type: "bulletList",
      content: [
        {
          type: "listItem",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Primeiro" }] },
            {
              type: "orderedList",
              attrs: { start: 3 },
              content: [
                {
                  type: "listItem",
                  content: [{ type: "paragraph", content: [{ type: "text", text: "Subitem" }] }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            {
              type: "tableCell",
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Dose", marks: [{ type: "bold" }] }],
                },
              ],
            },
            {
              type: "tableCell",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Horário" }] }],
            },
          ],
        },
      ],
    },
  ],
};

function current(doc: Doc) {
  const root = yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment("default"), schema);
  root.check();
  return root;
}

function block(doc: Doc, index: number) {
  const result = listNoteBlocks(doc.getXmlFragment("default"))[index];
  if (!result) throw new Error("Missing test block");
  return result;
}

function firstRun(doc: Doc, index: number) {
  const result = listNoteRuns(block(doc, index).node)[0];
  if (!result) throw new Error("Missing test text");
  return result;
}

test("Web schema and Android commands roundtrip rich structures through Yjs", () => {
  const web = prosemirrorJSONToYDoc(schema, sample, "default");
  const native = new Doc();
  applyUpdate(native, encodeStateAsUpdate(web));
  const original = schema.nodeFromJSON(sample);
  expect(current(native).toJSON()).toEqual(original.toJSON());
  const fragment = native.getXmlFragment("default");
  expect(noteText(fragment)).toContain("Ação clínica\n[Tachado: Fonte]");
  expect(noteText(fragment)).toBe(richTextToPlainText(sample));
  const untouched = current(native).child(4).toJSON();
  const run = firstRun(native, 1);
  correctNoteRun(
    fragment,
    run,
    "Ação revisada",
    { bold: {}, underline: null },
    { start: 5, end: 13 },
  );
  setNoteAlignment(fragment, block(native, 1), "left");
  const heading = block(native, 0);
  setNoteBlockFormat(fragment, heading, "heading3");
  expect(current(native).child(0).attrs.level).toBe(3);
  expect(current(native).child(1).attrs.textAlign).toBe("left");
  expect(current(native).child(1).textContent).toBe("Ação revisadaFonte");
  expect(
    current(native)
      .child(1)
      .child(1)
      .marks.map((mark) => mark.type.name),
  ).toContain("bold");
  expect(current(native).child(4).toJSON()).toEqual(untouched);
  applyUpdate(web, encodeStateAsUpdate(native, encodeStateVector(web)));
  expect(current(web).toJSON()).toEqual(current(native).toJSON());
  const restored = new Doc();
  applyUpdate(restored, encodeStateAsUpdate(web));
  expect(current(restored).toJSON()).toEqual(current(native).toJSON());
  restored.destroy();
  native.destroy();
  web.destroy();
});

function paragraphJson(text: string) {
  return {
    type: "paragraph",
    content: [{ type: "text", text }],
  };
}

test("task checkboxes, rules and table headers roundtrip between Tiptap and Android", () => {
  const content = {
    type: "doc",
    content: [
      {
        type: "taskList",
        content: [
          { type: "taskItem", attrs: { checked: false }, content: [paragraphJson("Conferir")] },
          { type: "taskItem", attrs: { checked: true }, content: [paragraphJson("Registrar")] },
        ],
      },
      { type: "horizontalRule" },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [{ type: "tableHeader", content: [paragraphJson("Resultado")] }],
          },
        ],
      },
    ],
  };
  const web = prosemirrorJSONToYDoc(schema, content, "default");
  const native = new Doc();
  try {
    applyUpdate(native, encodeStateAsUpdate(web));
    const fragment = native.getXmlFragment("default");
    const original = current(native).toJSON();
    const initialText = "[ ] Conferir\n[x] Registrar\n---\nResultado";
    expect(noteText(fragment)).toBe(initialText);
    expect(richTextToPlainText(original)).toBe(initialText);

    const task = reviewNoteBlock(block(native, 0)).taskItems[0];
    if (!task) throw new Error("Missing task item");
    toggleNoteTaskItem(fragment, task);
    expect(() => toggleNoteTaskItem(fragment, task)).toThrow("outra sessão");
    applyUpdate(web, encodeStateAsUpdate(native, encodeStateVector(web)));

    const result = current(web);
    expect(result.child(0).child(0).attrs.checked).toBe(true);
    expect(result.child(2).child(0).child(0).type.name).toBe("tableHeader");
    const updatedText = "[x] Conferir\n[x] Registrar\n---\nResultado";
    expect(noteText(fragment)).toBe(updatedText);
    expect(richTextToPlainText(result.toJSON())).toBe(updatedText);
  } finally {
    native.destroy();
    web.destroy();
  }
});

test("native block formatting converts lists and quotes in both directions without flattening marks", () => {
  const doc = new Doc();
  const fragment = doc.getXmlFragment("default");
  appendNoteBlock(fragment, "Conteúdo preservado", "heading2");
  correctNoteRun(fragment, firstRun(doc, 0), "Conteúdo preservado", { bold: {} });
  for (const format of [
    "bulletList",
    "orderedList",
    "paragraph",
    "blockquote",
    "paragraph",
    "heading1",
  ] as const) {
    setNoteBlockFormat(fragment, block(doc, 0), format);
    expect(current(doc).textContent).toBe("Conteúdo preservado");
    expect(listNoteRuns(fragment)[0]?.attributes?.bold).toEqual({});
  }
  expect(current(doc).child(0).attrs.level).toBe(1);
  doc.destroy();
});

test("a non-text node inside a task prefix rejects before any Yjs mutation", () => {
  const doc = new Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new XmlElement("paragraph");
  const first = new XmlText();
  const second = new XmlText();
  first.insert(0, "[");
  second.insert(0, " ] Manter todo o texto");
  paragraph.insert(0, [first, new XmlElement("mention"), second]);
  fragment.insert(0, [paragraph]);
  const before = noteVersion(fragment);
  expect(() => toggleNoteTask(fragment, block(doc, 0))).toThrow("Reabra o parágrafo");
  expect(noteVersion(fragment)).toBe(before);
  doc.destroy();
});

test("table cell edits and resizing keep every retained cell and remain valid in Tiptap", () => {
  const doc = new Doc();
  const fragment = doc.getXmlFragment("default");
  appendNoteTable(fragment);
  const firstCell = listTextBlocks(block(doc, 0).node)[0];
  if (!firstCell) throw new Error("Missing first table cell");
  fillEmptyNoteBlock(fragment, firstCell, "Resultado revisado", {
    bold: {},
    link: { href: "https://example.org" },
  });
  for (const action of ["addRow", "addColumn", "removeColumn", "removeRow"] as const) {
    resizeNoteTable(fragment, block(doc, 0), action);
    expect(current(doc).textContent).toBe("Resultado revisado");
    expect(listNoteRuns(fragment)[0]?.attributes?.bold).toEqual({});
  }
  expect(current(doc).child(0).childCount).toBe(3);
  expect(current(doc).child(0).child(0).childCount).toBe(2);
  doc.destroy();
});

test("a stale run or block cannot overwrite another session", () => {
  const doc = prosemirrorJSONToYDoc(schema, sample, "default");
  const peer = new Doc();
  applyUpdate(peer, encodeStateAsUpdate(doc));
  const reviewed = firstRun(doc, 1);
  const reviewedBlock = block(doc, 0);
  const remote = firstRun(peer, 1);
  remote.node.insert(0, "Atualizado ");
  firstRun(peer, 0).node.insert(0, "Remoto ");
  applyUpdate(doc, encodeStateAsUpdate(peer, encodeStateVector(doc)));
  const version = noteVersion(doc.getXmlFragment("default"));
  expect(() => correctNoteRun(doc.getXmlFragment("default"), reviewed, "Sobrescrever")).toThrow(
    "outra sessão",
  );
  expect(() =>
    setNoteBlockFormat(doc.getXmlFragment("default"), reviewedBlock, "paragraph"),
  ).toThrow("outra sessão");
  expect(noteVersion(doc.getXmlFragment("default"))).toBe(version);
  expect(current(doc).textContent).toContain("Atualizado");
  peer.destroy();
  doc.destroy();
});

test("native undo leaves remote changes intact and immutable snapshots update on marks", () => {
  const doc = prosemirrorJSONToYDoc(schema, sample, "default");
  const fragment = doc.getXmlFragment("default");
  const history = createNoteHistory(fragment);
  const stopHistory = history.subscribe(() => undefined);
  const store = createNoteViewStore(fragment);
  let changes = 0;
  const stopView = store.subscribe(() => {
    changes++;
  });
  const before = store.getSnapshot();
  expect(store.getSnapshot()).toBe(before);
  const run = firstRun(doc, 0);
  correctNoteRun(fragment, run, run.text, { italic: {} });
  const after = store.getSnapshot();
  expect(after).not.toBe(before);
  expect(before[0]?.view.content[0]?.runs[0]?.attributes.italic).toBeUndefined();
  expect(after[0]?.view.content[0]?.runs[0]?.attributes.italic).toEqual({});
  const peer = new Doc();
  applyUpdate(peer, encodeStateAsUpdate(doc));
  firstRun(peer, 1).node.insert(0, "Remoto ");
  applyUpdate(doc, encodeStateAsUpdate(peer, encodeStateVector(doc)));
  history.undo();
  expect(firstRun(doc, 0).attributes?.italic).toBeUndefined();
  expect(current(doc).textContent).toContain("Remoto");
  history.redo();
  expect(firstRun(doc, 0).attributes?.italic).toEqual({});
  expect(changes).toBe(4);
  stopView();
  stopHistory();
  peer.destroy();
  doc.destroy();
});

test("task markers cycle across split Yjs text nodes while preserving content and marks", () => {
  const doc = new Doc();
  const fragment = doc.getXmlFragment("default");
  const paragraph = new XmlElement("paragraph");
  const first = new XmlText();
  const second = new XmlText();
  first.insert(0, "[", { bold: {} });
  second.insert(0, " ] Conferir dados", { italic: {} });
  paragraph.insert(0, [first, second]);
  fragment.push([paragraph]);
  toggleNoteTask(fragment, block(doc, 0));
  expect(noteText(fragment)).toBe("[x] Conferir dados");
  toggleNoteTask(fragment, block(doc, 0));
  expect(noteText(fragment)).toBe("Conferir dados");
  expect(listNoteRuns(fragment)[0]?.attributes?.italic).toEqual({});
  toggleNoteTask(fragment, block(doc, 0));
  expect(noteText(fragment)).toBe("[ ] Conferir dados");
  current(doc);
  doc.destroy();
});

test("semantic fields and typography survive the collaborative JSON/Yjs roundtrip", () => {
  const field = {
    type: "clinicalTemplateField",
    attrs: {
      id: "12345678-1234-4123-8123-123456789012",
      label: "HDA",
      instruction: "Sintomas relatados.",
    },
  };
  const doc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Texto fixo",
            marks: [{ type: "clinicalTypography", attrs: { fontSize: 18, fontFamily: "Georgia" } }],
          },
          field,
        ],
      },
    ],
  };
  const web = prosemirrorJSONToYDoc(schema, doc, "default");
  const native = new Doc();
  applyUpdate(native, encodeStateAsUpdate(web));
  expect(current(native).eq(schema.nodeFromJSON(doc))).toBe(true);
  expect(richTextToPlainText(current(native).toJSON())).toBe("Texto fixo");
  web.destroy();
  native.destroy();
});

test("splitting a protected template block clears fields-only policy on newly authored paragraphs", () => {
  const editor = new Editor({
    extensions: createClinicalEditorExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 2, clinicalTemplatePolicy: "fields-only" },
          content: [{ type: "text", text: "Queixa" }],
        },
        {
          type: "paragraph",
          attrs: { clinicalTemplatePolicy: "fields-only" },
          content: [{ type: "text", text: "Nega alergias." }],
        },
      ],
    },
  });
  try {
    editor.commands.setTextSelection(7);
    editor.commands.splitBlock();
    editor.commands.insertContent({ type: "text", text: "Cefaleia frontal." });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.splitBlock();
    editor.commands.insertContent({ type: "text", text: "Alergia a dipirona." });
    const json = editor.getJSON();
    expect(json.content?.map((node) => node.attrs?.clinicalTemplatePolicy ?? null)).toEqual([
      "fields-only",
      null,
      "fields-only",
      null,
    ]);
    expect(clinicalNoteEvidence(json)).toBe("Cefaleia frontal.\nAlergia a dipirona.");
  } finally {
    editor.destroy();
  }
});

test("reviewed Android insertion appends marked text and a table without replacing the existing note", () => {
  const native = new Doc();
  const fragment = native.getXmlFragment("default");
  try {
    appendNoteBlock(fragment, "Evolução prévia preservada", "paragraph");
    appendReviewedTemplate(fragment, [
      {
        type: "heading",
        attrs: { level: 2 },
        content: [{ type: "text", text: "Retorno", marks: [{ type: "bold" }] }],
      },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [{ type: "paragraph", content: [{ type: "text", text: "Objetivos" }] }],
              },
            ],
          },
        ],
      },
    ]);
    const web = current(native);
    expect(web.child(0).textContent).toBe("Evolução prévia preservada");
    expect(web.child(1).type.name).toBe("heading");
    expect(
      web
        .child(1)
        .child(0)
        .marks.map((m) => m.type.name),
    ).toContain("bold");
    expect(web.child(2).type.name).toBe("table");
    expect(web.child(2).textContent).toBe("Objetivos");
  } finally {
    native.destroy();
  }
});
