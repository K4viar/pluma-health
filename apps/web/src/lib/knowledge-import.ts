import type { PDFDocumentProxy } from "pdfjs-dist";

const maxCharacters = 500_000;
const fileTypes = new Map([
  ["pdf", "application/pdf"],
  ["txt", "text/plain"],
  ["md", "text/markdown"],
  ["csv", "text/csv"],
]);

export class ScannedKnowledgePdf extends Error {
  constructor() {
    super("O PDF não contém texto selecionável. Use o OCR local para extrair o texto.");
  }
}
function validText(text: string, pdf = false) {
  const value = text.trim();
  if (!value) {
    if (pdf) throw new ScannedKnowledgePdf();
    throw new Error("O arquivo não contém texto para importar.");
  }
  if (value.length > maxCharacters || value.includes("\u0000"))
    throw new Error("Importe texto válido com até 500.000 caracteres.");
  return value;
}

async function readPages(
  pdf: PDFDocumentProxy,
  signal: AbortSignal,
  progress: (page: number, total: number) => void,
): Promise<string> {
  const parts: string[] = [];
  let characters = 0;
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
    signal.throwIfAborted();
    // eslint-disable-next-line no-await-in-loop -- Release each page before decoding the next to bound PDF.js memory.
    const page = await pdf.getPage(pageNumber);
    let text: string;
    try {
      // eslint-disable-next-line no-await-in-loop -- Sequential per-page extraction keeps memory bounded across 200-page PDFs.
      const content = await page.getTextContent();
      signal.throwIfAborted();
      text = content.items
        .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : " ") : ""))
        .join("")
        .trim();
    } finally {
      page.cleanup();
    }
    characters += text.length + 2;
    if (characters > maxCharacters)
      throw new Error(
        "O texto extraído ultrapassa 500.000 caracteres. Divida o documento antes de importar.",
      );
    parts.push(text);
    progress(pageNumber, pdf.numPages);
  }
  return parts.join("\n\n");
}

async function readPdf(
  file: File,
  signal: AbortSignal,
  progress: (page: number, total: number) => void,
) {
  const [pdfjs, bytes] = await Promise.all([import("pdfjs-dist"), file.arrayBuffer()]);
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = `${import.meta.env.BASE_URL}pdfjs/pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${import.meta.env.BASE_URL}pdfjs/cmaps/`,
    standardFontDataUrl: `${import.meta.env.BASE_URL}pdfjs/standard_fonts/`,
    disableFontFace: true,
    useWasm: false,
    stopAtErrors: true,
  });
  const abort = () => {
    void task.destroy().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const pdf = await task.promise;
    signal.throwIfAborted();
    if (pdf.numPages > 200)
      throw new Error(
        "Este PDF tem mais de 200 páginas. Divida-o em arquivos menores antes de importar.",
      );
    const permissions = await pdf.getPermissions();
    if (permissions && !permissions.has(pdfjs.PermissionFlag.COPY))
      throw new Error(
        "Este PDF não permite extração de texto. Importe uma cópia autorizada sem essa restrição.",
      );
    return validText(await readPages(pdf, signal, progress), true);
  } catch (error) {
    if (error instanceof pdfjs.PasswordException)
      throw new Error(
        "Este PDF está protegido por senha. Importe uma cópia sem senha obtida com autorização.",
        { cause: error },
      );
    if (error instanceof pdfjs.InvalidPDFException)
      throw new Error(
        "Não foi possível ler este PDF. Confira se o arquivo está completo e tente outra cópia.",
        { cause: error },
      );
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    await task.destroy();
  }
}

export async function readKnowledgeFile(
  file: File,
  signal: AbortSignal,
  progress: (page: number, total: number) => void,
) {
  const mimeType = fileTypes.get(file.name.split(".").at(-1)?.toLowerCase() ?? "");
  if (!mimeType || file.name.length > 240 || file.size < 1 || file.size > 2_000_000)
    throw new Error(
      "Selecione um arquivo PDF, TXT, MD ou CSV de até 2 MB com nome de até 240 caracteres.",
    );
  signal.throwIfAborted();
  let contentText: string;
  if (mimeType === "application/pdf") contentText = await readPdf(file, signal, progress);
  else {
    const bytes = await file.arrayBuffer();
    signal.throwIfAborted();
    try {
      contentText = validText(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (error) {
      if (error instanceof TypeError)
        throw new Error(
          "O arquivo de texto precisa estar em UTF-8. Salve uma cópia nessa codificação e tente novamente.",
          { cause: error },
        );
      throw error;
    }
  }
  return { fileName: file.name, mimeType, contentText };
}
