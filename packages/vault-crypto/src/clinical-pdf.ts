import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFInvalidObject,
  PDFName,
  PDFNumber,
  PDFObject,
  PDFRef,
  PDFStream,
  PDFString,
  StandardFonts,
} from "pdf-lib";
import { createHash, randomBytes } from "node:crypto";

const maximumPdf = 10 * 1024 * 1024;
const reserved = 128 * 1024;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const name = PDFName.of;
function invalid(): never {
  throw new Error("Invalid or unsupported clinical PDF");
}

function validateStatic(doc: PDFDocument) {
  const objects = doc.context.enumerateIndirectObjects();
  if (doc.isEncrypted || !doc.getPageCount() || doc.getPageCount() > 500 || objects.length > 50000)
    invalid();
  const forbidden = new Set([
    "AcroForm",
    "XFA",
    "OpenAction",
    "AA",
    "JS",
    "JavaScript",
    "EmbeddedFiles",
    "EF",
    "RichMedia",
    "Launch",
    "Annots",
    "ByteRange",
    "DSS",
    "Perms",
    "Collection",
    "OCProperties",
    "OCG",
    "OCMD",
    "OC",
    "Names",
    "AF",
  ]);
  const seen = new Set<PDFObject>();
  function visit(value: PDFObject, depth: number) {
    if (depth > 100 || seen.size > 250000) invalid();
    if (value instanceof PDFRef || seen.has(value)) return;
    seen.add(value);
    if (value instanceof PDFInvalidObject) invalid();
    if (value instanceof PDFName && ["OCG", "OCMD"].includes(value.decodeText())) invalid();
    if (value instanceof PDFStream) visit(value.dict, depth + 1);
    else if (value instanceof PDFArray) {
      for (let i = 0; i < value.size(); i++) visit(value.get(i), depth + 1);
    } else if (value instanceof PDFDict) {
      for (const [key, child] of value.entries()) {
        if (key.decodeText() === "Annots" && child instanceof PDFArray && child.size() === 0)
          continue;
        if (forbidden.has(key.decodeText())) invalid();
        visit(child, depth + 1);
      }
    }
  }
  for (const [, object] of objects) visit(object, 0);
}

/** Render an immutable text representation without truncating or substituting unsupported glyphs. */
export async function renderClinicalSourcePdf(lines: readonly string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = 11;
  const margin = 45;
  let page = doc.addPage([595.28, 841.89]);
  let y = page.getHeight() - margin;
  const emit = (line: string) => {
    if (y < margin) {
      if (doc.getPageCount() >= 500) invalid();
      page = doc.addPage([595.28, 841.89]);
      y = page.getHeight() - margin;
    }
    if (line) page.drawText(line, { x: margin, y, size, font });
    y -= 16;
  };
  for (const paragraph of lines) {
    for (const line of paragraph.replace(/\r\n?/gu, "\n").split("\n")) {
      let current = "";
      for (const char of line) {
        if (font.widthOfTextAtSize(current + char, size) > page.getWidth() - margin * 2) {
          emit(current);
          current = char;
        } else current += char;
      }
      emit(current);
    }
  }
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

/** Prepare a single whole-document ICP-Brasil signature. Existing signatures and interactive
 * content are refused rather than rewritten. The caller must review the prepared PDF. */
export async function prepareClinicalPdf(input: Uint8Array, signerName: string, at = new Date()) {
  if (
    input.length < 32 ||
    input.length > maximumPdf - reserved * 2 - 65536 ||
    !Buffer.from(input.subarray(0, 5)).equals(Buffer.from("%PDF-")) ||
    !Number.isFinite(at.getTime())
  )
    invalid();
  const doc = await PDFDocument.load(input, { throwOnInvalidObject: true, updateMetadata: false });
  validateStatic(doc);
  doc.setKeywords([doc.getKeywords() ?? "", "pluma-signing-" + randomBytes(32).toString("hex")]);
  const ctx = doc.context;
  const page = doc.getPages()[0]!;
  const marker = "Pluma" + randomBytes(8).toString("hex");
  const range = ctx.obj([0, name(marker), name(marker), name(marker)]);
  const contents = PDFHexString.of("0".repeat(reserved * 2));
  // ITI VALIDAR requires explicit modification detection. Clinical output is immutable,
  // so use P=1 and the indirect references recommended by its developer guide.
  const transform = ctx.register(ctx.obj({ Type: "TransformParams", P: 1, V: "1.2" }));
  const reference = ctx.register(
    ctx.obj({ Type: "SigRef", TransformMethod: "DocMDP", TransformParams: transform }),
  );
  const dictionary = ctx.obj({
    Type: "Sig",
    Filter: "PBAD_PAdES",
    SubFilter: "PBAD.PAdES",
    ByteRange: range,
    Reference: [reference],
    Contents: contents,
    M: PDFString.fromDate(at),
    Name: PDFHexString.fromText(signerName),
    Reason: PDFHexString.fromText("Assinatura de documento clínico"),
  });
  const raw = new Uint8Array(dictionary.sizeInBytes());
  dictionary.copyBytesInto(raw, 0);
  const signature = ctx.register(PDFInvalidObject.of(raw));
  const widget = ctx.register(
    ctx.obj({
      Type: "Annot",
      Subtype: "Widget",
      FT: "Sig",
      Rect: [0, 0, 0, 0],
      P: page.ref,
      V: signature,
      T: PDFString.of("PlumaSignature"),
      F: 4,
    }),
  );
  page.node.set(name("Annots"), ctx.obj([widget]));
  doc.catalog.set(name("AcroForm"), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  doc.catalog.set(name("Extensions"), ctx.obj({ ESIC: { BaseVersion: "1.7", ExtensionLevel: 2 } }));
  const pdf = Buffer.from(
    await doc.save({
      useObjectStreams: false,
      addDefaultPage: false,
      updateFieldAppearances: false,
    }),
  );
  if (pdf.length > maximumPdf) invalid();
  const placeholder = Buffer.from(range.toString());
  const index = pdf.indexOf(placeholder);
  if (index < 0 || pdf.indexOf(placeholder, index + 1) !== -1) invalid();
  const tag = Buffer.from("/Contents <" + "0".repeat(reserved * 2) + ">");
  const tagIndex = pdf.indexOf(tag, index + placeholder.length);
  if (tagIndex < 0 || pdf.indexOf(tag) !== tagIndex || pdf.indexOf(tag, tagIndex + 1) !== -1)
    invalid();
  const start = tagIndex + "/Contents ".length;
  const end = start + reserved * 2 + 2;
  const actual = "[0 " + start + " " + end + " " + (pdf.length - end) + "]";
  if (actual.length > placeholder.length) invalid();
  pdf.write(actual.padEnd(placeholder.length), index, "ascii");
  const content = Buffer.concat([pdf.subarray(0, start), pdf.subarray(end)]);
  return {
    pdf,
    content,
    sourceSha256: sha256(input),
    contentSha256: sha256(content),
    embed(cms: Uint8Array): Buffer {
      if (!cms.length || cms.length > reserved) invalid();
      const output = Buffer.from(pdf);
      output.write(
        Buffer.from(cms)
          .toString("hex")
          .padEnd(reserved * 2, "0"),
        start + 1,
        "ascii",
      );
      return output;
    },
    clear() {
      pdf.fill(0);
      content.fill(0);
    },
  };
}

/** Prepare the exact detached-signature payload. The random metadata commitment prevents a
 * previously signed PDF from being replayed for another clinical revision or authorization. */
export async function prepareDetachedClinicalPdf(input: Uint8Array) {
  if (
    input.length < 32 ||
    input.length > maximumPdf - 65536 ||
    !Buffer.from(input.subarray(0, 5)).equals(Buffer.from("%PDF-"))
  )
    invalid();
  const doc = await PDFDocument.load(input, { throwOnInvalidObject: true, updateMetadata: false });
  validateStatic(doc);
  doc.setKeywords([doc.getKeywords() ?? "", "pluma-signing-" + randomBytes(32).toString("hex")]);
  const pdf = Buffer.from(
    await doc.save({
      useObjectStreams: false,
      addDefaultPage: false,
      updateFieldAppearances: false,
    }),
  );
  if (pdf.length > maximumPdf) invalid();
  const content = Buffer.from(pdf);
  return {
    pdf,
    content,
    sourceSha256: sha256(input),
    contentSha256: sha256(content),
    embed(_cms: Uint8Array): Buffer {
      return invalid();
    },
    clear() {
      pdf.fill(0);
      content.fill(0);
    },
  };
}

/** Parse the actual signature field and enforce full byte coverage (no unsigned appended changes). */
export async function extractClinicalPdfSignature(pdf: Uint8Array) {
  if (pdf.length > maximumPdf) invalid();
  const bytes = Buffer.from(pdf);
  const doc = await PDFDocument.load(bytes, { throwOnInvalidObject: true, updateMetadata: false });
  const form = doc.catalog.lookup(name("AcroForm"), PDFDict);
  const fields = form.lookup(name("Fields"), PDFArray);
  if (fields.size() !== 1) invalid();
  const widget = fields.lookup(0, PDFDict);
  if (widget.lookup(name("FT"), PDFName).decodeText() !== "Sig") invalid();
  const sig = widget.lookup(name("V"), PDFDict);
  if (
    sig.lookup(name("Type"), PDFName).decodeText() !== "Sig" ||
    sig.lookup(name("Filter"), PDFName).decodeText() !== "PBAD_PAdES" ||
    sig.lookup(name("SubFilter"), PDFName).decodeText() !== "PBAD.PAdES"
  )
    invalid();
  const range = sig.lookup(name("ByteRange"), PDFArray);
  if (range.size() !== 4) invalid();
  const [zero, start, end, tail] = [0, 1, 2, 3].map((i) => range.lookup(i, PDFNumber).asNumber());
  if (
    zero !== 0 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(tail) ||
    start! <= 0 ||
    end! <= start! ||
    end! >= bytes.length ||
    tail! !== bytes.length - end!
  )
    invalid();
  const gap = bytes.subarray(start, end);
  if (
    gap.length !== reserved * 2 + 2 ||
    gap[0] !== 60 ||
    gap[gap.length - 1] !== 62 ||
    !/^[a-f0-9]+$/iu.test(gap.subarray(1, -1).toString("ascii"))
  )
    invalid();
  const cmsPadded = Buffer.from(gap.subarray(1, -1).toString("ascii"), "hex");
  if (!Buffer.from(sig.lookup(name("Contents"), PDFHexString).asBytes()).equals(cmsPadded))
    invalid();
  // CMS begins with a definite-length DER SEQUENCE. Only zero padding is allowed.
  if (cmsPadded[0] !== 0x30) invalid();
  const lengthByte = cmsPadded[1]!;
  let header = 2,
    length = lengthByte;
  if (lengthByte & 0x80) {
    const count = lengthByte & 0x7f;
    if (count < 1 || count > 3 || cmsPadded[2] === 0) invalid();
    header += count;
    length = cmsPadded.readUIntBE(2, count);
    if (length < 128) invalid();
  }
  const total = header + length;
  if (!length || total > cmsPadded.length || cmsPadded.subarray(total).some((byte) => byte !== 0))
    invalid();
  return {
    content: Buffer.concat([bytes.subarray(0, start), bytes.subarray(end)]),
    cms: cmsPadded.subarray(0, total),
    sha256: sha256(bytes),
  };
}
