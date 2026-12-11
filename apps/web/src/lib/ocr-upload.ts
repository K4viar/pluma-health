import { ocrMaxBytes, ocrMediaTypes, type OcrUploadInput } from "@pluma/contracts/ai/ocr";

export async function readOcrUpload(
  file: File,
  signal: AbortSignal,
): Promise<typeof OcrUploadInput.Type> {
  const extension = file.name.split(".").at(-1)?.toLowerCase();
  const mediaType =
    ocrMediaTypes.find((type) => type === file.type) ??
    (extension === "pdf"
      ? "application/pdf"
      : extension === "jpg" || extension === "jpeg"
        ? "image/jpeg"
        : extension === "png"
          ? "image/png"
          : extension === "webp"
            ? "image/webp"
            : undefined);
  if (!mediaType || !file.size || file.size > ocrMaxBytes)
    throw new Error("Selecione um laudo PDF, PNG, JPEG ou WebP de até 10 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  return { mediaType, contentBase64: bytes.toBase64() };
}
