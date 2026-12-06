import {
  clinicalTemplateFields,
  protectClinicalTemplate,
  readClinicalTemplateField,
  richTextToPlainText,
  type ClinicalTemplateField,
} from "@medsuite/shared/rich-text";
import type { JsonValue } from "@medsuite/contracts/shared";

export { protectClinicalTemplate };

export type TemplateSection = {
  key: string;
  title: string;
  originalTitle: string;
  body: string;
  originalBody: string;
  nodes: JsonValue[];
};
const isHeading = (node: JsonValue) =>
  node !== null && typeof node === "object" && !Array.isArray(node) && node.type === "heading";
export const createTemplateSection = (key: string, title = ""): TemplateSection => ({
  key,
  title,
  originalTitle: "",
  body: "",
  originalBody: "",
  nodes: [],
});

export const createTemplateSections = (newKey: () => string): TemplateSection[] => [
  createTemplateSection(newKey(), "Queixa principal"),
  createTemplateSection(newKey(), "Avaliação"),
  createTemplateSection(newKey(), "Plano"),
];

export function readTemplateSections(
  content: readonly JsonValue[] | undefined,
  newKey: () => string,
) {
  const blocks: TemplateSection[] = [];
  for (const node of content ?? []) {
    if (isHeading(node)) {
      const title = richTextToPlainText(node);
      blocks.push({
        ...createTemplateSection(newKey(), title),
        originalTitle: title,
        nodes: [node],
      });
    } else {
      const block = blocks.at(-1) ?? createTemplateSection(newKey());
      if (!blocks.length) blocks.push(block);
      block.nodes.push(node);
      block.body = block.nodes
        .filter((entry) => !isHeading(entry))
        .map(richTextToPlainText)
        .join("\n")
        .trim();
      block.originalBody = block.body;
    }
  }
  return blocks;
}

export function writeTemplateSections(blocks: readonly TemplateSection[]): JsonValue[] {
  return blocks.flatMap(({ title, originalTitle, body, originalBody, nodes }): JsonValue[] => {
    const heading =
      title === originalTitle && isHeading(nodes[0] ?? null)
        ? nodes.slice(0, 1)
        : title.trim()
          ? [
              {
                type: "heading",
                attrs: { level: 2 },
                content: [{ type: "text", text: title.trim() }],
              },
            ]
          : [];
    const paragraphs =
      (body === originalBody || clinicalTemplateFields({ content: nodes }).length > 0) &&
      nodes.length
        ? nodes.filter((node) => !isHeading(node))
        : body
            .split("\n")
            .map((text): JsonValue =>
              text
                ? { type: "paragraph", content: [{ type: "text", text }] }
                : { type: "paragraph" },
            );
    return [...heading, ...paragraphs];
  });
}

type TemplateDocument = {
  type: string;
  content?: JsonValue[] | undefined;
  [key: string]: unknown;
};

export function writeTemplateDocument(
  blocks: readonly TemplateSection[],
  original?: TemplateDocument,
): TemplateDocument {
  const document = { ...original, type: "doc" };
  return blocks.length || original?.content !== undefined
    ? { ...document, content: writeTemplateSections(blocks) }
    : document;
}

/** Add a standalone typed atom without flattening any existing rich blocks. */
export function appendTemplateSectionField(
  sections: TemplateSection[],
  key: string,
  field: ClinicalTemplateField,
): TemplateSection[] {
  if (
    !readClinicalTemplateField({ type: "clinicalTemplateField", attrs: field }) ||
    sections.some((section) =>
      clinicalTemplateFields({ content: section.nodes }).some((item) => item.id === field.id),
    )
  )
    return sections;
  const index = sections.findIndex((section) => section.key === key);
  const current = sections[index];
  if (!current) return sections;
  const nodes: JsonValue[] = [
    ...writeTemplateSections([current]),
    { type: "paragraph", content: [{ type: "clinicalTemplateField", attrs: { ...field } }] },
  ];
  const body = nodes
    .filter((node) => !isHeading(node))
    .map(richTextToPlainText)
    .join("\n")
    .trim();
  return sections.with(index, {
    ...current,
    nodes,
    body,
    originalBody: body,
    originalTitle: current.title,
  });
}

/** Remove one typed AI field atom from a section while preserving surrounding rich nodes. */
export function removeTemplateSectionField(
  sections: TemplateSection[],
  key: string,
  fieldId: string,
): TemplateSection[] {
  const index = sections.findIndex((section) => section.key === key);
  const current = sections[index];
  if (
    !current ||
    !clinicalTemplateFields({ content: current.nodes }).some((item) => item.id === fieldId)
  )
    return sections;
  const strip = (node: JsonValue): JsonValue[] => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return [node];
    if (readClinicalTemplateField(node)?.id === fieldId) return [];
    if (!Array.isArray(node.content)) return [node];
    const nextContent = node.content.flatMap(strip);
    if (node.type === "paragraph" && nextContent.length === 0 && node.content.length > 0) return [];
    return [{ ...node, content: nextContent }];
  };
  const nodes = current.nodes.flatMap(strip);
  const body = nodes
    .filter((node) => !isHeading(node))
    .map(richTextToPlainText)
    .join("\n")
    .trim();
  return sections.with(index, {
    ...current,
    nodes,
    body,
    originalBody: body,
    originalTitle: current.title,
  });
}

export function moveTemplateSection(
  sections: TemplateSection[],
  key: string,
  offset: number,
): TemplateSection[] {
  const index = sections.findIndex((section) => section.key === key);
  const other = index + offset;
  const first = sections[index];
  const second = sections[other];
  if (!first || !second) return sections;
  return sections.with(index, second).with(other, first);
}

export function updateTemplateSection(
  sections: TemplateSection[],
  key: string,
  patch: Pick<TemplateSection, "title"> | Pick<TemplateSection, "body">,
): TemplateSection[] {
  const index = sections.findIndex((section) => section.key === key);
  const current = sections[index];
  return current ? sections.with(index, { ...current, ...patch }) : sections;
}

/** Replace exactly one unresolved field. Preserve every other node, including its marks and attributes. */
export function fillClinicalTemplateField<T extends TemplateDocument>(
  source: T,
  fieldId: string,
  value: string,
): T | undefined {
  if (
    !value.trim() ||
    clinicalTemplateFields(source).filter((field) => field.id === fieldId).length !== 1
  )
    return undefined;
  const fill = (node: JsonValue): JsonValue[] => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return [node];
    if (readClinicalTemplateField(node)?.id === fieldId) {
      const marks = Array.isArray(node.marks) ? { marks: node.marks } : {};
      return value
        .trim()
        .split(/\r?\n/u)
        .flatMap((line, index): JsonValue[] => [
          ...(index ? [{ type: "hardBreak" }] : []),
          ...(line ? [{ type: "text", text: line, ...marks }] : []),
        ]);
    }
    return Array.isArray(node.content)
      ? [{ ...node, content: node.content.flatMap(fill) }]
      : [node];
  };
  return { ...source, content: source.content?.flatMap(fill) };
}
