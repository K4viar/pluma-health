export function plainTextRun(text: string, struck: boolean): string {
  return struck ? `[Tachado: ${text}]` : text;
}

export function richTextToPlainText(node: unknown): string {
  if (!node || typeof node !== "object" || !("type" in node)) return "";
  if (node.type === "text") {
    if (!("text" in node) || typeof node.text !== "string") return "";
    const struck =
      "marks" in node &&
      Array.isArray(node.marks) &&
      node.marks.some(
        (mark: unknown) =>
          mark !== null && typeof mark === "object" && "type" in mark && mark.type === "strike",
      );
    return plainTextRun(node.text, struck);
  }
  if (node.type === "hardBreak") return "\n";
  if (node.type === "horizontalRule") return "---";
  const children =
    "content" in node && Array.isArray(node.content) ? node.content.map(richTextToPlainText) : [];
  if (node.type === "taskItem") {
    const attrs = "attrs" in node ? node.attrs : undefined;
    const checked =
      attrs !== null && typeof attrs === "object" && "checked" in attrs && attrs.checked === true;
    return `${checked ? "[x]" : "[ ]"} ${children.join("\n")}`;
  }
  return children.join(
    node.type === "paragraph" || node.type === "heading" || node.type === "codeBlock" ? "" : "\n",
  );
}

export const clinicalFontSizes = [10, 12, 14, 16, 18, 20, 24, 28, 32] as const;
export const clinicalFontFamilies = [
  "Arial",
  "Georgia",
  "Times New Roman",
  "Verdana",
  "monospace",
] as const;
export const clinicalTextColors = ["#b91c1c", "#1d4ed8", "#047857", "#92400e", "#6d28d9"] as const;
export const clinicalHighlights = ["#fef08a", "#bbf7d0", "#bfdbfe", "#fecaca"] as const;

export function clinicalTypographyStyle(attrs: unknown): string {
  if (!attrs || typeof attrs !== "object") return "";
  const fontSize = clinicalFontSizes.find(
    (value) => "fontSize" in attrs && value === attrs.fontSize,
  );
  const fontFamily = clinicalFontFamilies.find(
    (value) => "fontFamily" in attrs && value === attrs.fontFamily,
  );
  const color = clinicalTextColors.find((value) => "color" in attrs && value === attrs.color);
  const highlight = clinicalHighlights.find(
    (value) => "highlight" in attrs && value === attrs.highlight,
  );
  return [
    fontSize ? `font-size:${fontSize}px` : "",
    fontFamily ? `font-family:${fontFamily}` : "",
    color ? `color:${color}` : "",
    highlight ? `background-color:${highlight};color:#111827` : "",
  ]
    .filter(Boolean)
    .join(";");
}

export const clinicalTemplateFieldKinds = [
  "narrative",
  "observation",
  "measurement",
  "result",
  "status",
] as const;
export type ClinicalTemplateFieldKind = (typeof clinicalTemplateFieldKinds)[number];

export interface ClinicalTemplateField {
  id: string;
  label: string;
  instruction: string;
  kind?: ClinicalTemplateFieldKind;
}

export function readClinicalTemplateField(node: unknown): ClinicalTemplateField | undefined {
  if (
    !node ||
    typeof node !== "object" ||
    !("type" in node) ||
    node.type !== "clinicalTemplateField" ||
    !("attrs" in node) ||
    !node.attrs ||
    typeof node.attrs !== "object"
  )
    return undefined;
  if (!("id" in node.attrs) || !("label" in node.attrs) || !("instruction" in node.attrs))
    return undefined;
  const { id, label, instruction } = node.attrs;
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id) ||
    typeof label !== "string" ||
    !label.trim() ||
    label.length > 120 ||
    typeof instruction !== "string" ||
    !instruction.trim() ||
    instruction.length > 2000
  )
    return undefined;
  const kind = "kind" in node.attrs ? node.attrs.kind : undefined;
  const fieldKind = clinicalTemplateFieldKinds.find((value) => value === kind);
  if (kind != null && fieldKind === undefined) return undefined;
  return {
    id,
    label,
    instruction,
    ...(fieldKind !== undefined && { kind: fieldKind }),
  };
}

export function clinicalTemplateFields(node: unknown): ClinicalTemplateField[] {
  const field = readClinicalTemplateField(node);
  if (field) return [field];
  if (!node || typeof node !== "object" || !("content" in node) || !Array.isArray(node.content))
    return [];
  return node.content.flatMap(clinicalTemplateFields);
}

export function countClinicalTemplateFields(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if ("type" in node && node.type === "clinicalTemplateField") return 1;
  if (!("content" in node) || !Array.isArray(node.content)) return 0;
  return node.content.reduce(
    (count: number, child: unknown) => count + countClinicalTemplateFields(child),
    0,
  );
}

export function clinicalTemplateFieldKey(field: ClinicalTemplateField): string {
  return `${field.label} [campo:${field.id}]`;
}

export function clinicalTemplateFieldLabel(key: string): string {
  return key.replace(/ \[campo:[0-9a-f-]{36}\]$/iu, "");
}

const knownClinicalSectionLabels: Readonly<Partial<Record<string, string>>> = {
  transcricao: "Transcrição",
  transcrição: "Transcrição",
  motivo: "Motivo",
  avaliacao: "Avaliação",
  avaliação: "Avaliação",
  conduta: "Conduta",
  nota: "Nota",
  evolucao: "Evolução",
  evolução: "Evolução",
  medicamentos: "Medicamentos",
  alergias: "Alergias",
  problemas: "Problemas",
  historico: "Histórico",
  histórico: "Histórico",
  "exame fisico": "Exame físico",
  "exame físico": "Exame físico",
  subjetivo: "Subjetivo",
  objetivo: "Objetivo",
  plano: "Plano",
  queixa: "Queixa",
  observacoes: "Observações",
  observações: "Observações",
  resumo: "Resumo",
  diagnostico: "Diagnóstico",
  diagnóstico: "Diagnóstico",
  encaminhamento: "Encaminhamento",
  exames: "Exames",
  sintomas: "Sintomas",
  antecedentes: "Antecedentes",
  anamnese: "Anamnese",
};

export function clinicalSectionLabel(key: string): string {
  const clean = clinicalTemplateFieldLabel(key).trim();
  if (!clean) return key;
  const normalized = clean.toLocaleLowerCase("pt-BR");
  const mapped = knownClinicalSectionLabels[normalized];
  if (mapped) return mapped;
  return clean === normalized ? clean.charAt(0).toLocaleUpperCase("pt-BR") + clean.slice(1) : clean;
}

// A scope attribute travels with the block in both JSON and Yjs. It is not a text-editing lock.
export const clinicalTemplatePolicyBlocks = [
  "paragraph",
  "heading",
  "table",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "horizontalRule",
  "codeBlock",
] as const;

export function hasClinicalTemplatePolicy(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  if (
    "attrs" in node &&
    node.attrs &&
    typeof node.attrs === "object" &&
    "clinicalTemplatePolicy" in node.attrs &&
    node.attrs.clinicalTemplatePolicy === "fields-only"
  )
    return true;
  return (
    "content" in node && Array.isArray(node.content) && node.content.some(hasClinicalTemplatePolicy)
  );
}

export function protectClinicalTemplate<
  T extends { type: string; content?: unknown[] | undefined },
>(source: T): T {
  if (!Array.isArray(source.content)) return source;
  return {
    ...source,
    content: source.content.map((node) => {
      if (
        !node ||
        typeof node !== "object" ||
        Array.isArray(node) ||
        !("type" in node) ||
        !clinicalTemplatePolicyBlocks.some((type) => type === node.type)
      )
        return node;
      const attrs =
        "attrs" in node &&
        node.attrs &&
        typeof node.attrs === "object" &&
        !Array.isArray(node.attrs)
          ? node.attrs
          : {};
      return { ...node, attrs: { ...attrs, clinicalTemplatePolicy: "fields-only" } };
    }),
  };
}

/** Protected template boilerplate is not a clinician attestation. Only independently authored blocks are evidence. */
export function clinicalNoteEvidence(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  if ("type" in node && node.type === "doc" && "content" in node && Array.isArray(node.content))
    return node.content.map(clinicalNoteEvidence).filter(Boolean).join("\n");
  if (hasClinicalTemplatePolicy(node) || countClinicalTemplateFields(node)) return "";
  return richTextToPlainText(node).trim();
}
