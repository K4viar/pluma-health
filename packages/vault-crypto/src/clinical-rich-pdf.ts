import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";

export type CertificationBox = { pageIndex: number; rect: [number, number, number, number] };
export type ClinicalPdfPart = string | { richText: unknown };
export type ClinicalPdfOptions = {
  logoDataUrl?: string | null | undefined;
  marginMm?: number | undefined;
  certification?:
    | {
        physician: string;
        revision: string;
        at: Date;
        qr: boolean[][];
        aiAssistanceDisclosed?: boolean | undefined;
      }
    | undefined;
};

export class ClinicalPdfLayoutError extends Error {
  constructor(detail: string) {
    super("PDF clínico: " + detail + ". Ajuste a formatação e revise o documento.");
  }
}

const fail = (detail: string): never => {
  throw new ClinicalPdfLayoutError(detail);
};
const ink = rgb(0.12, 0.15, 0.18);
const border = rgb(0.53, 0.58, 0.62);
type Style = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
};
type Run = { text: string; style: Style };
type TextBlock = {
  kind: "text";
  runs: Run[];
  size: number;
  indent: number;
  align: "left" | "center" | "right";
  quote?: boolean | undefined;
};
type Block =
  | TextBlock
  | { kind: "rule"; indent: number }
  | {
      kind: "table";
      indent: number;
      rows: { blocks: TextBlock[]; header: boolean; width?: number | undefined }[][];
    };

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return fail("estrutura de texto inválida");
  return Object.fromEntries(Object.entries(value));
}
function children(node: Record<string, unknown>): unknown[] {
  if (node.content === undefined) return [];
  if (!Array.isArray(node.content)) return fail("conteúdo inválido");
  return node.content;
}
function attributes(node: Record<string, unknown>, allowed: readonly string[]) {
  const attrs = node.attrs == null ? {} : object(node.attrs);
  for (const [key, value] of Object.entries(attrs))
    if (value != null && key !== "clinicalTemplatePolicy" && !allowed.includes(key))
      fail("atributo não suportado em " + String(node.type) + ": " + key);
  return attrs;
}
function align(value: unknown): TextBlock["align"] {
  if (value == null || value === "left") return "left";
  if (value === "center" || value === "right") return value;
  return fail("alinhamento não suportado");
}
function textBlock(
  runs: Run[],
  size = 11,
  indent = 0,
  alignment: TextBlock["align"] = "left",
): TextBlock {
  return { kind: "text", runs, size, indent, align: alignment };
}
function plain(text: string): Run {
  return { text, style: {} };
}

function richBlocks(input: unknown): Block[] {
  let count = 0;
  const read = (value: unknown, depth: number) => {
    if (++count > 30_000 || depth > 32) return fail("documento muito complexo");
    return object(value);
  };
  const inline = (value: unknown, depth: number, inherited: Style): Run => {
    const node = read(value, depth);
    attributes(node, []);
    if (children(node).length) return fail("estrutura de texto inline inválida");
    if (node.type === "hardBreak") return { text: "\n", style: inherited };
    if (node.type !== "text" || typeof node.text !== "string")
      return fail("elemento inline não suportado: " + String(node.type));
    const style = { ...inherited };
    const marks = node.marks ?? [];
    if (!Array.isArray(marks)) return fail("marcas de texto inválidas");
    for (const entry of marks) {
      const mark = object(entry);
      attributes(mark, []);
      switch (mark.type) {
        case "bold":
          style.bold = true;
          break;
        case "italic":
          style.italic = true;
          break;
        case "underline":
          style.underline = true;
          break;
        case "strike":
          style.strike = true;
          break;
        case "code":
          style.code = true;
          break;
        default:
          return fail("marca não suportada: " + String(mark.type));
      }
    }
    return { text: node.text, style };
  };
  const blocks = (value: unknown, depth: number, indent: number): Block[] => {
    const node = read(value, depth);
    const content = children(node);
    if (indent > 140) return fail("listas ou citações aninhadas em excesso");
    switch (node.type) {
      case "doc":
        attributes(node, []);
        return content.flatMap((child) => blocks(child, depth + 1, indent));
      case "paragraph":
      case "heading":
      case "codeBlock": {
        const attrs = attributes(
          node,
          node.type === "heading"
            ? ["level", "textAlign"]
            : node.type === "codeBlock"
              ? ["language"]
              : ["textAlign"],
        );
        const level = attrs.level ?? 2;
        if (
          node.type === "heading" &&
          (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > 6)
        )
          return fail("nível de título inválido");
        const heading = node.type === "heading";
        const size = heading ? [18, 16, 14, 13, 12, 11][Number(level) - 1]! : 11;
        const style = heading ? { bold: true } : node.type === "codeBlock" ? { code: true } : {};
        return [
          textBlock(
            content.map((child) => inline(child, depth + 1, style)),
            size,
            indent,
            align(attrs.textAlign),
          ),
        ];
      }
      case "horizontalRule":
        attributes(node, []);
        if (content.length) return fail("divisor inválido");
        return [{ kind: "rule", indent }];
      case "blockquote":
        attributes(node, []);
        return content
          .flatMap((child) => blocks(child, depth + 1, indent + 14))
          .map((block) => (block.kind === "text" ? { ...block, quote: true } : block));
      case "bulletList":
      case "orderedList":
      case "taskList": {
        const attrs = attributes(node, node.type === "orderedList" ? ["start"] : []);
        const start = attrs.start ?? 1;
        if (typeof start !== "number" || !Number.isSafeInteger(start) || start < 1 || start > 10000)
          return fail("numeração de lista inválida");
        return content.flatMap((child, index) => {
          const item = read(child, depth + 1);
          const task = node.type === "taskList";
          if (item.type !== (task ? "taskItem" : "listItem")) return fail("item de lista inválido");
          const itemAttrs = attributes(item, task ? ["checked"] : []);
          if (task && typeof itemAttrs.checked !== "boolean")
            return fail("estado da tarefa inválido");
          const label = task
            ? itemAttrs.checked
              ? "[x] "
              : "[ ] "
            : node.type === "orderedList"
              ? String(start + index) + ". "
              : "• ";
          const result = children(item).flatMap((entry) => blocks(entry, depth + 2, indent + 14));
          const first = result[0];
          if (!first || first.kind !== "text")
            return [textBlock([plain(label)], 11, indent + 14), ...result];
          return [{ ...first, runs: [plain(label), ...first.runs] }, ...result.slice(1)];
        });
      }
      case "table": {
        attributes(node, []);
        const rows = content.map((child) => {
          const row = read(child, depth + 1);
          if (row.type !== "tableRow") return fail("linha de tabela inválida");
          attributes(row, []);
          return children(row).map((entry) => {
            const cell = read(entry, depth + 2);
            if (cell.type !== "tableHeader" && cell.type !== "tableCell")
              return fail("célula de tabela inválida");
            const attrs = attributes(cell, ["colspan", "rowspan", "colwidth"]);
            if ((attrs.colspan ?? 1) !== 1 || (attrs.rowspan ?? 1) !== 1)
              return fail("células mescladas ainda não são suportadas");
            const colwidth = attrs.colwidth;
            if (
              colwidth != null &&
              (!Array.isArray(colwidth) ||
                colwidth.length !== 1 ||
                typeof colwidth[0] !== "number" ||
                !Number.isFinite(colwidth[0]) ||
                colwidth[0] <= 0)
            )
              return fail("largura de coluna inválida");
            const cellBlocks = children(cell).flatMap((item) => blocks(item, depth + 3, 0));
            const paragraphs = cellBlocks.map((block) => {
              if (block.kind !== "text") return fail("tabela aninhada ou divisor dentro de tabela");
              return cell.type === "tableHeader"
                ? {
                    ...block,
                    runs: block.runs.map((run) => ({
                      ...run,
                      style: { ...run.style, bold: true },
                    })),
                  }
                : block;
            });
            return {
              blocks: paragraphs,
              header: cell.type === "tableHeader",
              width: Array.isArray(colwidth) ? Number(colwidth[0]) : undefined,
            };
          });
        });
        const columns = rows[0]?.length ?? 0;
        if (
          columns < 1 ||
          columns > 10 ||
          rows.length > 2000 ||
          rows.some((row) => row.length !== columns)
        )
          return fail("tabela irregular ou muito larga");
        return [{ kind: "table", rows, indent }];
      }
      default:
        return fail("bloco não suportado: " + String(node.type));
    }
  };
  return blocks(input, 0, 0);
}

type Fragment = { text: string; style: Style; font: PDFFont; width: number };
type Line = {
  fragments: Fragment[];
  width: number;
  size: number;
  height: number;
  align: TextBlock["align"];
  quote: boolean;
  indent: number;
};

async function fonts(doc: PDFDocument) {
  const [normal, bold, italic, boldItalic, code, codeBold, codeItalic, codeBoldItalic] =
    await Promise.all(
      [
        StandardFonts.Helvetica,
        StandardFonts.HelveticaBold,
        StandardFonts.HelveticaOblique,
        StandardFonts.HelveticaBoldOblique,
        StandardFonts.Courier,
        StandardFonts.CourierBold,
        StandardFonts.CourierOblique,
        StandardFonts.CourierBoldOblique,
      ].map((font) => doc.embedFont(font)),
    );
  return (style: Style) =>
    style.code
      ? style.bold
        ? style.italic
          ? codeBoldItalic!
          : codeBold!
        : style.italic
          ? codeItalic!
          : code!
      : style.bold
        ? style.italic
          ? boldItalic!
          : bold!
        : style.italic
          ? italic!
          : normal!;
}

function layout(block: TextBlock, width: number, fontFor: (style: Style) => PDFFont): Line[] {
  const usable = width - block.indent;
  if (usable < 30) return fail("coluna de texto muito estreita");
  const lines: Line[] = [];
  let fragments: Fragment[] = [],
    lineWidth = 0;
  const emit = () => {
    lines.push({
      fragments,
      width: lineWidth,
      size: block.size,
      height: block.size * 1.45,
      align: block.align,
      quote: Boolean(block.quote),
      indent: block.indent,
    });
    fragments = [];
    lineWidth = 0;
  };
  const append = (text: string, style: Style, font: PDFFont, size: number): void => {
    if (size > usable) fail("caractere não cabe na coluna");
    if (lineWidth + size > usable && fragments.length) emit();
    const previous = fragments[fragments.length - 1];
    if (previous?.style === style && previous.font === font) {
      previous.text += text;
      previous.width += size;
    } else fragments.push({ text, style, font, width: size });
    lineWidth += size;
  };
  const measure = (font: PDFFont, text: string) => {
    try {
      return font.widthOfTextAtSize(text, block.size);
    } catch {
      return fail("caractere sem representação nas fontes do PDF");
    }
  };
  for (const run of block.runs) {
    const font = fontFor(run.style);
    for (const token of run.text
      .replace(/\r\n?/gu, "\n")
      .replace(/\t/gu, "    ")
      .split(/(\n| +)/u)) {
      if (!token) continue;
      if (token === "\n") {
        emit();
        continue;
      }
      const tokenWidth = measure(font, token);
      if (tokenWidth <= usable) append(token, run.style, font, tokenWidth);
      else
        for (const character of token) append(character, run.style, font, measure(font, character));
    }
  }
  emit();
  return lines;
}

function drawLine(page: PDFPage, line: Line, x: number, y: number, width: number) {
  const start =
    x +
    line.indent +
    (line.align === "right"
      ? width - line.indent - line.width
      : line.align === "center"
        ? (width - line.indent - line.width) / 2
        : 0);
  let cursor = start;
  if (line.quote)
    page.drawLine({
      start: { x: x + line.indent - 7, y: y + 2 },
      end: { x: x + line.indent - 7, y: y - line.height + 2 },
      thickness: 1.5,
      color: border,
    });
  for (const fragment of line.fragments) {
    page.drawText(fragment.text, {
      x: cursor,
      y: y - line.size,
      size: line.size,
      font: fragment.font,
      color: ink,
    });
    for (const offset of [
      fragment.style.underline ? 1 : null,
      fragment.style.strike ? -line.size * 0.3 : null,
    ])
      if (offset !== null)
        page.drawLine({
          start: { x: cursor, y: y - line.size - offset },
          end: { x: cursor + fragment.width, y: y - line.size - offset },
          thickness: 0.7,
          color: ink,
        });
    cursor += fragment.width;
  }
}

function logoBytes(dataUrl: string) {
  const matched = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(dataUrl);
  if (!matched || dataUrl.length > 2 * 1024 * 1024)
    return fail("logotipo deve ser PNG ou JPEG de até 2 MB");
  const bytes = Buffer.from(matched[2]!, "base64");
  if (bytes.toString("base64") !== matched[2]) return fail("logotipo inválido");
  // Check dimensions before decoding a potentially compressed PNG.
  if (
    matched[1] === "png" &&
    (bytes.length < 24 ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      bytes.readUInt32BE(16) > 2000 ||
      bytes.readUInt32BE(20) > 2000)
  )
    return fail("logotipo PNG excede 2000 × 2000 pixels ou é inválido");
  return { bytes, png: matched[1] === "png" };
}

export async function renderClinicalRichPdf(
  parts: readonly ClinicalPdfPart[],
  options: ClinicalPdfOptions = {},
) {
  const doc = await PDFDocument.create();
  const fontFor = await fonts(doc);
  const margin = ((options.marginMm ?? 16) * 72) / 25.4;
  if (!Number.isFinite(margin) || margin < 14 || margin > 114) return fail("margem inválida");
  const pageWidth = 595.28,
    pageHeight = 841.89,
    width = pageWidth - margin * 2;
  let page = doc.addPage([pageWidth, pageHeight]),
    y = pageHeight - margin;
  const nextPage = (): void => {
    if (doc.getPageCount() >= 500) fail("documento excede 500 páginas");
    page = doc.addPage([pageWidth, pageHeight]);
    y = pageHeight - margin;
  };
  const ensure = (height: number) => {
    if (y - height < margin) nextPage();
  };
  if (options.logoDataUrl) {
    const logo = logoBytes(options.logoDataUrl);
    const image = await (logo.png ? doc.embedPng(logo.bytes) : doc.embedJpg(logo.bytes));
    if (image.width > 2000 || image.height > 2000 || image.width <= 0 || image.height <= 0)
      return fail("logotipo excede 2000 × 2000 pixels ou é inválido");
    const scale = Math.min(120 / image.width, 56 / image.height, 1);
    const height = image.height * scale;
    page.drawImage(image, { x: margin, y: y - height, width: image.width * scale, height });
    y -= height + 8;
  }
  for (const part of parts) {
    const blocks =
      typeof part === "string" ? [textBlock([plain(part)])] : richBlocks(part.richText);
    for (const block of blocks) {
      if (block.kind === "text") {
        for (const line of layout(block, width, fontFor)) {
          ensure(line.height);
          drawLine(page, line, margin, y, width);
          y -= line.height;
        }
      } else if (block.kind === "rule") {
        ensure(10);
        page.drawLine({
          start: { x: margin + block.indent, y: y - 5 },
          end: { x: pageWidth - margin, y: y - 5 },
          thickness: 0.8,
          color: border,
        });
        y -= 10;
      } else {
        const tableWidth = width - block.indent;
        const colWeights = block.rows[0]!.map((cell) => cell.width ?? 100);
        const total = colWeights.reduce((a, b) => a + b, 0);
        const colWidths = colWeights.map((weight) => (weight / total) * tableWidth);
        if (colWidths.some((value) => value < 40)) return fail("coluna de tabela muito estreita");
        for (const row of block.rows) {
          const cells = row.map((cell, index) =>
            cell.blocks.flatMap((paragraph) =>
              layout(
                { ...paragraph, size: Math.min(paragraph.size, 11) },
                colWidths[index]! - 10,
                fontFor,
              ),
            ),
          );
          const positions = cells.map(() => 0);
          do {
            ensure(28);
            const available = y - margin - 10;
            const slices = cells.map((lines, index) => {
              const result: Line[] = [];
              let used = 0;
              while (positions[index]! < lines.length) {
                const line = lines[positions[index]!]!;
                if (used + line.height > available) break;
                positions[index]!++;
                result.push(line);
                used += line.height;
              }
              return { result, used };
            });
            const height = Math.max(16, ...slices.map((slice) => slice.used)) + 10;
            let x = margin + block.indent;
            slices.forEach((slice, index) => {
              const cellWidth = colWidths[index]!;
              page.drawRectangle({
                x,
                y: y - height,
                width: cellWidth,
                height,
                borderWidth: 0.5,
                borderColor: border,
                ...(row[index]!.header ? { color: rgb(0.94, 0.95, 0.96) } : {}),
              });
              let top = y - 5;
              for (const line of slice.result) {
                drawLine(page, line, x + 5, top, cellWidth - 10);
                top -= line.height;
              }
              x += cellWidth;
            });
            y -= height;
            if (cells.some((lines, index) => positions[index]! < lines.length)) nextPage();
          } while (cells.some((lines, index) => positions[index]! < lines.length));
        }
      }
    }
  }
  let signatureBox: CertificationBox | undefined;
  const cert = options.certification;
  if (cert) {
    const label = [
      "Assinatura digital com certificado ICP-Brasil (PAdES)",
      cert.physician,
      "Preparação: " +
        new Intl.DateTimeFormat("pt-BR", {
          dateStyle: "short",
          timeStyle: "long",
          timeZone: "America/Sao_Paulo",
        }).format(cert.at),
      "Revisão: " + cert.revision,
      ...(cert.aiAssistanceDisclosed ? ["Redação auxiliada por IA, revisada pelo médico."] : []),
      "Valide o PDF original em https://validar.iti.gov.br/",
      "Este quadro não comprova uma assinatura sem validação do arquivo.",
    ];
    const qrWidth = 69,
      pad = 10,
      textWidth = width - qrWidth - pad * 3;
    const lines = label.flatMap((text, index) =>
      layout(textBlock([{ text, style: { bold: index === 0 } }], 9), textWidth, fontFor),
    );
    const height =
      Math.max(
        qrWidth,
        lines.reduce((sum, line) => sum + line.height, 0),
      ) +
      pad * 2;
    ensure(height + 12);
    y -= 12;
    signatureBox = {
      pageIndex: doc.getPageCount() - 1,
      rect: [margin, y - height, margin + width, y],
    };
    page.drawRectangle({
      x: margin,
      y: y - height,
      width,
      height,
      borderColor: border,
      borderWidth: 0.8,
    });
    let top = y - pad;
    for (const line of lines) {
      drawLine(page, line, margin + pad, top, textWidth);
      top -= line.height;
    }
    const matrix = cert.qr;
    if (!matrix.length || matrix.length > 177 || matrix.some((row) => row.length !== matrix.length))
      return fail("QR de validação inválido");
    const module = qrWidth / (matrix.length + 8),
      qrX = pageWidth - margin - pad - qrWidth;
    for (const [row, cells] of matrix.entries())
      for (const [column, dark] of cells.entries())
        if (dark)
          page.drawRectangle({
            x: qrX + (column + 4) * module,
            y: y - pad - (row + 5) * module,
            width: module,
            height: module,
            color: rgb(0, 0, 0),
          });
  }
  return { pdf: Buffer.from(await doc.save({ useObjectStreams: false })), signatureBox };
}
