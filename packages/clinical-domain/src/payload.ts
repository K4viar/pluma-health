import type { RichTextContent } from "@pluma/contracts/consultation";
import {
  maxPatientDocumentBytes,
  patientDocumentFileFormats,
} from "@pluma/contracts/patient-document";
import { clinicalTypographyStyle, readClinicalTemplateField } from "@pluma/shared/rich-text";
import { AppError } from "@pluma/shared/errors";

export function expectEncounterContext(
  consultationId: string | null | undefined,
  outsideEncounterReason: string | null | undefined,
): void {
  if (!consultationId && (!outsideEncounterReason || outsideEncounterReason.trim().length < 5)) {
    throw new AppError(
      "Vincule a emissão a um atendimento ou informe o motivo da emissão fora de atendimento.",
      400,
    );
  }
}

export function validateDocumentPayload(input: {
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
}): void {
  if (!Object.hasOwn(patientDocumentFileFormats, input.mimeType.toLowerCase())) {
    throw new AppError("Tipo de arquivo não suportado", 400);
  }

  const padding = input.contentBase64.endsWith("==")
    ? 2
    : input.contentBase64.endsWith("=")
      ? 1
      : 0;
  const length = input.contentBase64.length;
  // Scan the alphabet once; repeated regex groups can fail on valid multi-megabyte files.
  if (length % 4 !== 0 || /[^A-Za-z0-9+/]/u.test(input.contentBase64.slice(0, length - padding))) {
    throw new AppError("Conteúdo do documento deve ser base64 válido", 400);
  }
  const decodedSize = (length / 4) * 3 - padding;
  if (decodedSize !== input.sizeBytes) {
    throw new AppError("Tamanho do documento não confere com o conteúdo enviado", 400);
  }

  if (decodedSize > maxPatientDocumentBytes) {
    throw new AppError("Documento excede o tamanho máximo permitido", 400);
  }
}

export function renderRichTextToHtml(content: RichTextContent): string {
  return renderNode(content);
}

export function withRenderedHtml<
  T extends { richTextContentJson: RichTextContent } | { contentJson: RichTextContent },
>(record: T) {
  const content = "richTextContentJson" in record ? record.richTextContentJson : record.contentJson;
  return { ...record, renderedHtml: renderRichTextToHtml(content) };
}

export function calculateBmi(weightKg: number | null, heightCm: number | null): number | null {
  if (!weightKg || !heightCm) {
    return null;
  }
  // Work in centimeters to avoid rounding 48 kg / (1.60 m)² down from 18.75.
  return Math.round((weightKg * 100_000) / (heightCm * heightCm)) / 10;
}

function renderNode(node: unknown): string {
  if (!isObject(node)) {
    return "";
  }

  const type = getString(node, "type");
  const children = getArray(node, "content").map(renderNode).join("");

  switch (type) {
    case "doc":
      return children;
    case "paragraph":
      return `<p${textAlignment(node)}>${children}</p>`;
    case "heading": {
      const level = clampHeadingLevel(getNumber(getObject(node, "attrs"), "level") ?? 2);
      return `<h${level}${textAlignment(node)}>${children}</h${level}>`;
    }
    case "bulletList":
      return `<ul>${children}</ul>`;
    case "orderedList":
      return `<ol>${children}</ol>`;
    case "listItem":
      return `<li>${children}</li>`;
    case "taskList":
      return `<ul data-type="taskList">${children}</ul>`;
    case "taskItem": {
      const checked = getObject(node, "attrs")?.checked === true;
      return `<li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox" disabled${checked ? " checked" : ""}></label><div>${children}</div></li>`;
    }
    case "table":
      return `<table><tbody>${children}</tbody></table>`;
    case "tableRow":
      return `<tr>${children}</tr>`;
    case "tableCell":
      return `<td${tableSpanAttrs(node)}>${children}</td>`;
    case "tableHeader":
      return `<th${tableSpanAttrs(node)}>${children}</th>`;
    case "codeBlock":
      return `<pre>${children}</pre>`;
    case "blockquote":
      return `<blockquote>${children}</blockquote>`;
    case "hardBreak":
      return "<br>";
    case "horizontalRule":
      return "<hr>";
    case "clinicalTemplateField": {
      const field = readClinicalTemplateField(node);
      return field
        ? `<span>[Campo pendente: ${escapeHtml(field.label)}]</span>`
        : "[Campo inválido]";
    }
    case "text":
      return applyMarks(escapeHtml(getString(node, "text") ?? ""), getArray(node, "marks"));
    default:
      return children;
  }
}

function applyMarks(text: string, marks: readonly unknown[]): string {
  return marks.reduce<string>((html, mark) => {
    if (!isObject(mark)) {
      return html;
    }

    switch (getString(mark, "type")) {
      case "clinicalTypography": {
        const style = clinicalTypographyStyle(getObject(mark, "attrs"));
        return style ? `<span style="${style}">${html}</span>` : html;
      }
      case "link": {
        const href = getString(getObject(mark, "attrs") ?? {}, "href");
        return href && /^(?:https?:|mailto:)/iu.test(href) && URL.canParse(href)
          ? `<a href="${escapeHtml(href)}" rel="noreferrer">${html}</a>`
          : html;
      }
      case "bold":
        return `<strong>${html}</strong>`;
      case "italic":
        return `<em>${html}</em>`;
      case "strike":
        return `<s>${html}</s>`;
      case "underline":
        return `<u>${html}</u>`;
      case "code":
        return `<code>${html}</code>`;
      default:
        return html;
    }
  }, text);
}

function tableSpanAttrs(node: Record<string, unknown>): string {
  const attrs = getObject(node, "attrs");
  let result = "";
  for (const key of ["colspan", "rowspan"]) {
    const span = getNumber(attrs, key);
    if (span !== undefined && Number.isInteger(span) && span > 1)
      result += ` ${key}="${Math.min(span, 20)}"`;
  }
  return result;
}

function textAlignment(node: Record<string, unknown>): string {
  const value = getObject(node, "attrs")?.textAlign;
  return value === "left" || value === "center" || value === "right"
    ? ` style="text-align:${value}"`
    : "";
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" ? value : undefined;
}

function getNumber(source: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = source?.[key];
  return typeof value === "number" ? value : undefined;
}

function getObject(
  source: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = source[key];
  return isObject(value) ? value : undefined;
}

function getArray(source: Record<string, unknown>, key: string): unknown[] {
  const value = source[key];
  return Array.isArray(value) ? value : [];
}

function clampHeadingLevel(value: number): 1 | 2 | 3 | 4 | 5 | 6 {
  switch (Math.trunc(value)) {
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 4:
      return 4;
    case 5:
      return 5;
    default:
      return value < 1 ? 1 : 6;
  }
}
