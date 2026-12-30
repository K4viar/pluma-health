import { hasClinicalTemplatePolicy } from "@pluma/shared/rich-text";
import { expect, test } from "bun:test";
import type { JsonValue } from "@pluma/contracts/shared";
import {
  reviewedReturnText,
  encodeWorkflow,
  workflowEditor,
  createTemplateSection,
  appendTemplateSectionField,
  fillClinicalTemplateField,
  protectClinicalTemplate,
  removeTemplateSectionField,
  createTemplateSections,
  moveTemplateSection,
  readTemplateSections,
  updateTemplateSection,
  writeTemplateDocument,
  writeTemplateSections,
} from "../src/template-sections";

const content: JsonValue[] = [
  { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "Avaliação" }] },
  {
    type: "paragraph",
    attrs: { textAlign: "right" },
    content: [{ type: "text", text: "Texto preservado", marks: [{ type: "bold" }] }],
  },
  { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plano" }] },
  {
    type: "table",
    content: [
      {
        type: "tableRow",
        content: [
          {
            type: "tableCell",
            attrs: { colspan: 1, rowspan: 1 },
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Tabela preservada" }] },
            ],
          },
        ],
      },
    ],
  },
];

function sections() {
  let next = 0;
  return readTemplateSections(content, () => `section-${next++}`);
}

test("metadata-only template edits preserve headings, marks, alignment and tables", () => {
  expect(writeTemplateSections(sections())).toEqual(content);
});

test("existing empty or absent content stays unchanged; defaults belong to creation", () => {
  let next = 0;
  const newKey = () => `section-${next++}`;
  for (const original of [{ type: "doc" }, { type: "doc", content: [] }]) {
    const existing = readTemplateSections(original.content, newKey);
    expect(existing).toEqual([]);
    expect(writeTemplateDocument(existing, original)).toStrictEqual(original);
  }
  expect(createTemplateSections(newKey).map((section) => section.title)).toEqual([
    "Queixa principal",
    "Avaliação",
    "Plano",
  ]);
});

test("moving sections preserves stable identities and rich nodes without changing the source", () => {
  const initial = sections();
  const moved = moveTemplateSection(initial, "section-1", -1);
  expect(moved.map((section) => section.key)).toEqual(["section-1", "section-0"]);
  expect(initial.map((section) => section.key)).toEqual(["section-0", "section-1"]);
  expect(writeTemplateSections(moved)).toEqual([...content.slice(2), ...content.slice(0, 2)]);
  expect(moveTemplateSection(initial, "missing", 1)).toBe(initial);
  expect(moveTemplateSection(initial, "section-0", -1)).toBe(initial);
});

test("editing one section leaves the other section's structured content intact", () => {
  const initial = sections();
  const changed = updateTemplateSection(initial, "section-0", {
    body: "Primeira linha\nSegunda linha",
  });
  expect(writeTemplateSections(changed)).toEqual([
    ...content.slice(0, 1),
    { type: "paragraph", content: [{ type: "text", text: "Primeira linha" }] },
    { type: "paragraph", content: [{ type: "text", text: "Segunda linha" }] },
    ...content.slice(2),
  ]);
  expect(writeTemplateSections(initial)).toEqual(content);
  const renamed = updateTemplateSection(initial, "section-0", { title: "Nova avaliação" });
  expect(writeTemplateSections(renamed).slice(1)).toEqual(content.slice(1));
});

test("adding and removing sections retains the content and identity of remaining sections", () => {
  const initial = sections();
  const added = createTemplateSection("section-new", "Seguimento");
  const updated = [...initial, added].filter((section) => section.key !== "section-0");
  expect(updated.map((section) => section.key)).toEqual(["section-1", "section-new"]);
  expect(writeTemplateSections(updated)).toEqual([
    ...content.slice(2),
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Seguimento" }] },
    { type: "paragraph" },
  ]);
});

test("semantic fields replace only a single matching node, preserving fixed text, marks, and table layout", () => {
  const id = "12345678-1234-4123-8123-123456789012";
  const field: JsonValue = {
    type: "clinicalTemplateField",
    attrs: { id, label: "História", instruction: "Descreva os sintomas relatados." },
    marks: [{ type: "bold" }],
  };
  const fixed: JsonValue = { type: "text", text: "Declaro: ", marks: [{ type: "italic" }] };
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", attrs: { textAlign: "center" }, content: [fixed, field] },
      ...content,
    ],
  };
  const expected = {
    ...doc,
    content: [
      {
        type: "paragraph",
        attrs: { textAlign: "center" },
        content: [
          fixed,
          { type: "text", text: "Linha 1", marks: [{ type: "bold" }] },
          { type: "hardBreak" },
          { type: "text", text: "<script>não é HTML</script>", marks: [{ type: "bold" }] },
        ],
      },
      ...content,
    ],
  };
  expect(fillClinicalTemplateField(doc, id, "Linha 1\n<script>não é HTML</script>")).toEqual(
    expected,
  );
  expect(fillClinicalTemplateField(doc, id, " ")).toBeUndefined();
  expect(fillClinicalTemplateField(doc, "unknown", "x")).toBeUndefined();
  expect(
    fillClinicalTemplateField(
      { ...doc, content: [...doc.content, { type: "paragraph", content: [field] }] },
      id,
      "x",
    ),
  ).toBeUndefined();
  expect(doc.content[0]).toEqual({
    type: "paragraph",
    attrs: { textAlign: "center" },
    content: [fixed, field],
  });
});

test("fields-only policy survives filling the final slot and leaves original template untouched", () => {
  const id = "12345678-1234-4123-8123-123456789012";
  const doc = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "clinicalTemplateField", attrs: { id, label: "HDA", instruction: "Sintomas." } },
        ],
      },
    ],
  };
  const protectedDoc = protectClinicalTemplate(doc);
  expect(hasClinicalTemplatePolicy(doc)).toBe(false);
  expect(hasClinicalTemplatePolicy(protectedDoc)).toBe(true);
  expect(hasClinicalTemplatePolicy(fillClinicalTemplateField(protectedDoc, id, "Tosse"))).toBe(
    true,
  );
});

test("mobile typed field authoring preserves existing rich content and prevents flattening", () => {
  const field = {
    id: "12345678-1234-4123-8123-123456789012",
    label: "Potássio",
    instruction: "Resultado atual.",
    kind: "result" as const,
  };
  const initial = sections();
  const changed = appendTemplateSectionField(initial, "section-0", field);
  expect(writeTemplateSections(changed)).toEqual([
    ...content.slice(0, 2),
    { type: "paragraph", content: [{ type: "clinicalTemplateField", attrs: field }] },
    ...content.slice(2),
  ]);
  expect(
    writeTemplateSections(updateTemplateSection(changed, "section-0", { body: "plain text" })),
  ).toEqual(writeTemplateSections(changed));
  expect(appendTemplateSectionField(changed, "section-1", field)).toBe(changed);

  const secondField = {
    id: "22345678-1234-4123-8123-123456789012",
    label: "Creatinina",
    instruction: "Ultimo exame renal.",
    kind: "result" as const,
  };
  const withTwo = appendTemplateSectionField(changed, "section-0", secondField);
  const removedOne = removeTemplateSectionField(withTwo, "section-0", field.id);
  expect(writeTemplateSections(removedOne)).toEqual([
    ...content.slice(0, 2),
    { type: "paragraph", content: [{ type: "clinicalTemplateField", attrs: secondField }] },
    ...content.slice(2),
  ]);
  const removedAll = removeTemplateSectionField(removedOne, "section-0", secondField.id);
  expect(writeTemplateSections(removedAll)).toEqual(content);
  expect(removeTemplateSectionField(changed, "section-0", "missing")).toBe(changed);
});

test("return copy preserves original clinical plan and rejects other or changed visits", () => {
  const preview = {
    patientId: "patient A",
    consultationId: "visit B",
    consultationSourceHead: "H2",
    previous: {
      consultationId: "visit A",
      sourceHead: "H1",
      completedAt: "2026-03-01",
      plan: "Plano revisado",
    },
  };
  expect(reviewedReturnText(preview, preview, "patient A", "visit B")).toBe("Plano revisado");
  for (const changed of [
    { ...preview, patientId: "outro" },
    { ...preview, consultationSourceHead: "H3" },
    { ...preview, previous: { ...preview.previous, sourceHead: "H4" } },
    { ...preview, previous: null },
  ]) {
    expect(() => reviewedReturnText(preview, changed, "patient A", "visit B")).toThrow("mudou");
  }
  const preset = {
    kind: "exam_request" as const,
    examNames: ["Exame sintético A", "Exame sintético B"],
  };
  expect(encodeWorkflow(workflowEditor(preset))).toEqual(preset);
});
