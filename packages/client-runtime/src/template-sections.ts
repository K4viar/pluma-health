import {
  clinicalTemplateFields,
  protectClinicalTemplate,
  readClinicalTemplateField,
  richTextToPlainText,
  type ClinicalTemplateField,
} from "@pluma/shared/rich-text";
import {
  type DocumentTemplate,
  type TemplateWorkflow,
  type ClinicalVisitType,
  type TemplateWorkflowKind,
} from "@pluma/contracts/clinical/library";
import type { JsonValue } from "@pluma/contracts/shared";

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

export const workflowChoices = [
  ["evolution", "Evolução"],
  ["phrase", "Frase rápida"],
  ["plan", "Plano"],
  ["exam_request", "Lista de exames"],
  ["return_plan", "Plano de retorno"],
] as const satisfies ReadonlyArray<readonly [TemplateWorkflowKind, string]>;
export function workflowEditor(workflow?: TemplateWorkflow) {
  const kind: TemplateWorkflowKind = workflow?.kind ?? "evolution";
  const visits: readonly ClinicalVisitType[] =
    workflow && "visitTypes" in workflow ? workflow.visitTypes : [];
  return {
    kind,
    visits,
    shortcut: workflow && "shortcut" in workflow ? (workflow.shortcut ?? "") : "",
    exams: workflow?.kind === "exam_request" ? workflow.examNames.join("\n") : "",
    target: workflow?.kind === "phrase" ? workflow.target : ("evolution" as const),
  };
}
export function encodeWorkflow(input: ReturnType<typeof workflowEditor>): TemplateWorkflow {
  switch (input.kind) {
    case "evolution":
      return { kind: input.kind, visitTypes: input.visits };
    case "plan":
      return {
        kind: input.kind,
        visitTypes: input.visits,
        ...(input.shortcut.trim() && { shortcut: input.shortcut.trim() }),
      };
    case "phrase":
      return { kind: input.kind, target: input.target, shortcut: input.shortcut.trim() };
    case "exam_request":
      return {
        kind: input.kind,
        examNames: [
          ...new Set(
            input.exams
              .split(/[\n,]/u)
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        ],
      };
    case "return_plan":
      return { kind: input.kind };
    default: {
      const impossible: never = input.kind;
      throw new Error("Uso inválido: " + impossible);
    }
  }
}

type ReturnPlanView = {
  patientId: string;
  consultationId: string;
  consultationSourceHead: string;
  previous: {
    consultationId: string;
    sourceHead: string;
    completedAt: string;
    plan: string;
  } | null;
};
export function reviewedReturnText(
  preview: ReturnPlanView,
  fresh: ReturnPlanView,
  patientId: string,
  consultationId: string,
) {
  const prior = preview.previous;
  if (
    !prior?.plan.trim() ||
    !fresh.previous ||
    preview.patientId !== patientId ||
    fresh.patientId !== patientId ||
    preview.consultationId !== consultationId ||
    fresh.consultationId !== consultationId ||
    preview.consultationSourceHead !== fresh.consultationSourceHead ||
    prior.consultationId !== fresh.previous.consultationId ||
    prior.sourceHead !== fresh.previous.sourceHead ||
    prior.completedAt !== fresh.previous.completedAt ||
    prior.plan !== fresh.previous.plan
  )
    throw new Error("O plano anterior ou o atendimento mudou. Confira as versões atuais.");
  return prior.plan;
}

export function clinicalDraftChoice(
  template: DocumentTemplate,
  visitType: ClinicalVisitType | null | undefined,
) {
  const workflow = template.workflow;
  if (
    template.purposeTemplate ||
    !workflow ||
    !template.contentRevision ||
    clinicalTemplateFields(template.contentJson).length
  )
    return null;
  if (
    "visitTypes" in workflow &&
    workflow.visitTypes.length &&
    (!visitType || !workflow.visitTypes.includes(visitType))
  )
    return null;
  const field =
    workflow.kind === "phrase"
      ? workflow.target
      : workflow.kind === "plan" || workflow.kind === "return_plan"
        ? "plan"
        : null;
  const text = richTextToPlainText(template.contentJson).trim();
  return field && field !== "evolution" && text
    ? {
        field,
        text,
        id: template.id,
        revision: template.contentRevision,
        title: template.title,
        shortcut: "shortcut" in workflow ? workflow.shortcut : undefined,
      }
    : null;
}

export * from "./clinical-template-variables";
