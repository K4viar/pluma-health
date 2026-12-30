import { Schema } from "effect";
import { OcrExtractionResult, ocrMaxBytes, type OcrMediaType } from "@pluma/contracts/ai/ocr";
import type { PDFDocumentProxy } from "pdfjs-dist";

export function supportsDeviceOcr() {
  return (
    typeof Worker === "function" &&
    typeof WebAssembly === "object" &&
    typeof createImageBitmap === "function"
  );
}
let busy = false;
const maxPixels = 4_000_000;
const maxDimension = 3000;
const base = () => new URL(import.meta.env.BASE_URL, window.location.origin).href;

function dimensions(width: number, height: number) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0)
    throw new Error("Dimensões inválidas.");
  const scale = Math.min(
    1,
    maxDimension / Math.max(width, height),
    Math.sqrt(maxPixels / (width * height)),
  );
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  };
}
function canvasFor(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw new Error("Este dispositivo não permite leitura local de imagens.");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  return { canvas, context };
}
function pageResult(text: string, page: number) {
  const clean = text.trim();
  if (clean.length > 32_000 || clean.includes("\u0000"))
    throw new Error("Texto reconhecido acima do limite por página.");
  return {
    page,
    text: clean,
    blocks: clean
      .split(/\n\s*\n/u)
      .map((x) => x.trim())
      .filter(Boolean)
      .flatMap((x) => (x.length <= 1000 ? [x] : []))
      .slice(0, 500),
  };
}
type ReadImage = (canvas: HTMLCanvasElement) => Promise<string>;
function makeReader(worker: Worker, signal: AbortSignal): ReadImage {
  let next = 0;
  return async (canvas) => {
    signal.throwIfAborted();
    const image = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("Imagem inválida."))),
        "image/png",
      ),
    );
    signal.throwIfAborted();
    const id = ++next;
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        worker.removeEventListener("message", receive);
        worker.removeEventListener("error", fail);
        signal.removeEventListener("abort", cancel);
      };
      const cancel = () => {
        cleanup();
        reject(signal.reason);
      };
      const fail = () => {
        cleanup();
        reject(new Error("OCR indisponível neste dispositivo."));
      };
      const receive = (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (!data || typeof data !== "object" || !("id" in data) || data.id !== id) return;
        cleanup();
        if ("ok" in data && data.ok === true && "text" in data && typeof data.text === "string")
          resolve(data.text);
        else reject(new Error("Não foi possível reconhecer o texto neste dispositivo."));
      };
      worker.addEventListener("message", receive);
      worker.addEventListener("error", fail, { once: true });
      signal.addEventListener("abort", cancel, { once: true });
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- The Worker object is a dedicated message endpoint.
      worker.postMessage({ id, image, assets: base() + "ocr/" });
    });
  };
}
async function recognize(
  read: ReadImage,
  canvas: HTMLCanvasElement,
  page: number,
  signal: AbortSignal,
) {
  try {
    const text = await read(canvas);
    signal.throwIfAborted();
    return pageResult(text, page);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
async function recognizePdf(
  read: ReadImage,
  pdf: PDFDocumentProxy,
  signal: AbortSignal,
  progress: (page: number, total: number) => void,
): Promise<ReturnType<typeof pageResult>[]> {
  const results: ReturnType<typeof pageResult>[] = [];
  // Iterative, releasing each PDFPageProxy before the next page instead of
  // retaining every page until a recursion unwinds.
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    signal.throwIfAborted();
    // eslint-disable-next-line no-await-in-loop -- Pages render and OCR sequentially to bound canvas and worker memory.
    const page = await pdf.getPage(pageNumber);
    try {
      const original = page.getViewport({ scale: 2 });
      const size = dimensions(original.width, original.height);
      const viewport = page.getViewport({
        scale: 2 * Math.min(size.width / original.width, size.height / original.height),
      });
      const { canvas, context } = canvasFor(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const render = page.render({ canvas, canvasContext: context, viewport });
      const abort = () => render.cancel();
      signal.addEventListener("abort", abort, { once: true });
      try {
        // eslint-disable-next-line no-await-in-loop -- The current page must finish rendering before recognition.
        await render.promise;
        // eslint-disable-next-line no-await-in-loop -- One OCR worker reads one page at a time, in document order.
        results.push(await recognize(read, canvas, pageNumber, signal));
      } finally {
        signal.removeEventListener("abort", abort);
        canvas.width = 0;
        canvas.height = 0;
      }
      progress(pageNumber, pdf.numPages);
    } finally {
      page.cleanup();
    }
  }
  return results;
}

export async function readDeviceOcr(
  file: File,
  mediaType: typeof OcrMediaType.Type,
  signal: AbortSignal,
  progress: (page: number, total: number) => void = () => {},
) {
  if (busy) throw new Error("Já existe uma leitura local em andamento.");
  if (!file.size || file.size > ocrMaxBytes)
    throw new Error("Arquivo inválido ou maior que 10 MB.");
  signal.throwIfAborted();
  busy = true;
  const scope = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  let worker: Worker | undefined;
  try {
    worker = new Worker(new URL("./device-ocr-worker.ts", import.meta.url), { type: "module" });
    const read = makeReader(worker, scope);
    let pages;
    if (mediaType === "application/pdf") {
      const [pdfjs, bytes] = await Promise.all([import("pdfjs-dist"), file.arrayBuffer()]);
      scope.throwIfAborted();
      pdfjs.GlobalWorkerOptions.workerSrc = base() + "pdfjs/pdf.worker.min.mjs";
      const task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: base() + "pdfjs/cmaps/",
        standardFontDataUrl: base() + "pdfjs/standard_fonts/",
        disableFontFace: true,
        useWasm: false,
        stopAtErrors: true,
      });
      const stop = () => void task.destroy().catch(() => {});
      scope.addEventListener("abort", stop, { once: true });
      try {
        const pdf = await task.promise;
        if (pdf.numPages < 1 || pdf.numPages > 10)
          throw new Error("Divida o PDF em documentos de até 10 páginas.");
        const permissions = await pdf.getPermissions();
        if (permissions && !permissions.has(pdfjs.PermissionFlag.COPY))
          throw new Error("Este PDF não permite extração de texto.");
        pages = await recognizePdf(read, pdf, scope, progress);
      } finally {
        scope.removeEventListener("abort", stop);
        await task.destroy();
      }
    } else {
      const bitmap = await createImageBitmap(file);
      try {
        scope.throwIfAborted();
        const size = dimensions(bitmap.width, bitmap.height);
        const { canvas, context } = canvasFor(size.width, size.height);
        context.drawImage(bitmap, 0, 0, size.width, size.height);
        pages = [await recognize(read, canvas, 1, scope)];
        progress(1, 1);
      } finally {
        bitmap.close();
      }
    }
    return Schema.decodeUnknownSync(OcrExtractionResult)({ pages });
  } finally {
    worker?.terminate();
    busy = false;
  }
}
