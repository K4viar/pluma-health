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
} from "pdf-lib";
import { createHash, randomBytes } from "node:crypto";
import {
  renderClinicalRichPdf,
  type ClinicalPdfPart,
  type ClinicalPdfOptions,
  type CertificationBox,
} from "./clinical-rich-pdf";
export { ClinicalPdfLayoutError } from "./clinical-rich-pdf";
export type { ClinicalPdfPart, ClinicalPdfOptions, CertificationBox } from "./clinical-rich-pdf";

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

/** Render a canonical static representation; unsupported layouts fail closed. */
export async function renderClinicalSourcePdf(
  parts: readonly ClinicalPdfPart[],
  options?: ClinicalPdfOptions,
): Promise<Buffer> {
  return (await renderClinicalSourcePdfWithLayout(parts, options)).pdf;
}
export async function renderClinicalSourcePdfWithLayout(
  parts: readonly ClinicalPdfPart[],
  options?: ClinicalPdfOptions,
) {
  const rendered = await renderClinicalRichPdf(parts, options);
  if (rendered.pdf.length > maximumPdf) invalid();
  return rendered;
}

export type ClinicalPadesProfile = "pades-etsi" | "pbad-pades";

/** Prepare a single whole-document ICP-Brasil signature. Existing signatures and interactive
 * content are refused rather than rewritten. The caller must review the prepared PDF. */
export async function prepareClinicalPdf(
  input: Uint8Array,
  signerName: string,
  at = new Date(),
  profile: ClinicalPadesProfile = "pbad-pades",
  signatureBox?: CertificationBox,
) {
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
  const page = doc.getPages()[signatureBox?.pageIndex ?? 0];
  if (!page) return invalid();
  let appearance: PDFRef | undefined;
  if (signatureBox) {
    const [left, bottom, right, top] = signatureBox.rect;
    if (
      ![left, bottom, right, top].every(Number.isFinite) ||
      left < 0 ||
      bottom < 0 ||
      right <= left ||
      top <= bottom ||
      right > page.getWidth() ||
      top > page.getHeight()
    )
      return invalid();
    // The reviewed stamp is static page content. A transparent form appearance places
    // the signature widget over that same area without obscuring or duplicating it.
    appearance = ctx.register(
      ctx.flateStream("", {
        Type: "XObject",
        Subtype: "Form",
        BBox: [0, 0, right - left, top - bottom],
        Resources: {},
      }),
    );
  }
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
    Filter: profile === "pades-etsi" ? "Adobe.PPKLite" : "PBAD_PAdES",
    SubFilter: profile === "pades-etsi" ? "ETSI.CAdES.detached" : "PBAD.PAdES",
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
      Rect: signatureBox?.rect ?? [0, 0, 0, 0],
      ...(appearance ? { AP: { N: appearance } } : {}),
      P: page.ref,
      V: signature,
      T: PDFString.of("PlumaSignature"),
      F: 4,
    }),
  );
  page.node.set(name("Annots"), ctx.obj([widget]));
  doc.catalog.set(name("AcroForm"), ctx.obj({ Fields: [widget], SigFlags: 3 }));
  doc.catalog.set(name("Perms"), ctx.obj({ DocMDP: signature }));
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
  return extractSignature(bytes, doc);
}

function extractSignature(bytes: Buffer, doc: PDFDocument, externalPrefix = 0) {
  const form = doc.catalog.lookup(name("AcroForm"), PDFDict);
  const fields = form.lookup(name("Fields"), PDFArray);
  if (fields.size() !== 1) invalid();
  const widget = fields.lookup(0, PDFDict);
  if (widget.lookup(name("FT"), PDFName).decodeText() !== "Sig") invalid();
  const sig = widget.lookup(name("V"), PDFDict);
  const filter = sig.lookup(name("Filter"), PDFName).decodeText();
  const subfilter = sig.lookup(name("SubFilter"), PDFName).decodeText();
  if (
    sig.lookup(name("Type"), PDFName).decodeText() !== "Sig" ||
    !(
      (filter === "PBAD_PAdES" && subfilter === "PBAD.PAdES") ||
      (filter === "Adobe.PPKLite" && subfilter === "ETSI.CAdES.detached")
    )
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
    (externalPrefix === 0
      ? gap.length !== reserved * 2 + 2
      : start! < externalPrefix ||
        gap.length < 6 ||
        gap.length > reserved * 2 + 2 ||
        !/\/Contents\s*$/u.test(
          bytes.subarray(Math.max(externalPrefix, start! - 32), start).toString("ascii"),
        )) ||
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

const onlyKeys = (dict: PDFDict, keys: readonly string[]) =>
  dict.keys().every((key) => keys.includes(key.decodeText()));

const pdfTokens = (text: string) =>
  text
    .match(/\((?:\\[^]|[^()\\])*\)|<[^<>]*>|<<|>>|\[|\]|\/[^\s<>()[\]/%]+|[^\s<>()[\]/%]+|[^\s]/gu)
    ?.map((part) => (/^0+\d+$/u.test(part) ? part.replace(/^0+(?=\d)/u, "") : part)) ?? [];

/** A deliberately narrow import: an invisible signature can be appended without replacing any
 * clinical object. All indirect objects other than the one page and the catalog are immutable. */
export async function extractExternalClinicalPdfSignature(
  original: Uint8Array,
  signed: Uint8Array,
) {
  const pdf = Buffer.from(signed);
  const prefix = Buffer.from(original);
  if (
    pdf.length > maximumPdf ||
    pdf.length <= prefix.length ||
    !pdf.subarray(0, prefix.length).equals(prefix)
  )
    invalid();
  // Only a single classic incremental revision is supported; no later revisions or object streams.
  const tail = pdf.subarray(prefix.length).toString("latin1");
  const originalXref = /startxref\s+(\d+)\s+%%EOF\s*$/u.exec(prefix.toString("latin1"));
  const footerStart = tail.lastIndexOf("startxref");
  const updated = /^startxref\s+(\d+)\s+%%EOF\s*$/u.exec(tail.slice(footerStart));
  const xrefStart = Number(updated?.[1]) - prefix.length;
  if (
    !originalXref ||
    !updated ||
    !Number.isSafeInteger(xrefStart) ||
    xrefStart <= 0 ||
    xrefStart >= footerStart ||
    tail[xrefStart - 1] !== "\n" ||
    tail.match(/%%EOF/gu)?.length !== 1 ||
    !/^xref\r?\n/u.test(tail.slice(xrefStart))
  )
    invalid();

  const trailerStart = tail.indexOf("trailer", xrefStart);
  if (trailerStart <= xrefStart || footerStart - trailerStart > 1024 || trailerStart >= footerStart)
    invalid();
  const trailer = /^trailer\s*<<([^>]*)>>\s*$/u.exec(tail.slice(trailerStart, footerStart))?.[1];
  if (!trailer || /\/Prev\s+(\d+)\b/u.exec(trailer)?.[1] !== originalXref[1]) invalid();
  const appended = verifyIncrementalXref(tail, prefix.length, xrefStart, trailerStart, trailer);

  const options = { throwOnInvalidObject: true, updateMetadata: false };
  const before = await PDFDocument.load(prefix, options);
  const after = await PDFDocument.load(pdf, options);
  validateStatic(before);
  if (
    after.isEncrypted ||
    before.getPageCount() !== after.getPageCount() ||
    before.context.trailerInfo.Root !== after.context.trailerInfo.Root ||
    before.context.trailerInfo.Info !== after.context.trailerInfo.Info
  )
    invalid();

  const form = after.catalog.lookup(name("AcroForm"), PDFDict);
  const fields = form.lookup(name("Fields"), PDFArray);
  if (fields.size() !== 1) invalid();
  const widget = fields.lookup(0, PDFDict);
  const sig = widget.lookup(name("V"), PDFDict);
  const rect = widget.lookup(name("Rect"), PDFArray);
  const pagesWithWidget = after.getPages().filter(({ node }) => {
    const annots = node.lookupMaybe(name("Annots"), PDFArray);
    return annots?.size() === 1 && annots.lookup(0, PDFDict) === widget;
  });
  if (
    rect.size() !== 4 ||
    [0, 1, 2, 3].some((i) => rect.lookup(i, PDFNumber).asNumber() !== 0) ||
    pagesWithWidget.length !== 1 ||
    widget.lookup(name("Subtype"), PDFName).decodeText() !== "Widget"
  )
    invalid();
  const page = pagesWithWidget[0]!;
  if (widget.has(name("P")) && widget.get(name("P")) !== page.ref) invalid();

  if (
    !onlyKeys(form, ["Fields", "SigFlags"]) ||
    !onlyKeys(widget, ["Type", "Subtype", "FT", "Rect", "P", "V", "T", "F"]) ||
    !onlyKeys(sig, [
      "Type",
      "Filter",
      "SubFilter",
      "ByteRange",
      "Contents",
      "M",
      "Name",
      "Reason",
      "Location",
      "ContactInfo",
      "Reference",
    ])
  )
    invalid();
  for (const key of ["M", "Name", "Reason", "Location", "ContactInfo"]) {
    const value = sig.get(name(key));
    if (value && !(value instanceof PDFString || value instanceof PDFHexString)) invalid();
  }
  const fieldName = widget.lookup(name("T"), PDFString, PDFHexString);
  if (
    fieldName.decodeText().length > 200 ||
    (widget.has(name("Type")) && widget.lookup(name("Type"), PDFName).decodeText() !== "Annot") ||
    (widget.has(name("F")) && !(widget.get(name("F")) instanceof PDFNumber)) ||
    (form.has(name("SigFlags")) && !(form.get(name("SigFlags")) instanceof PDFNumber))
  )
    invalid();
  const perms = after.catalog.lookup(name("Perms"), PDFDict);
  const references = sig.lookup(name("Reference"), PDFArray);
  if (
    references.size() !== 1 ||
    !onlyKeys(perms, ["DocMDP"]) ||
    perms.lookup(name("DocMDP"), PDFDict) !== sig
  )
    invalid();
  const reference = references.lookup(0, PDFDict);
  const transform = reference.lookup(name("TransformParams"), PDFDict);
  if (
    !onlyKeys(reference, ["Type", "TransformMethod", "TransformParams"]) ||
    reference.lookup(name("TransformMethod"), PDFName).decodeText() !== "DocMDP" ||
    !onlyKeys(transform, ["Type", "P", "V"]) ||
    transform.lookup(name("P"), PDFNumber).asNumber() !== 1
  )
    invalid();

  const oldObjects = before.context.enumerateIndirectObjects();
  const newObjects = after.context.enumerateIndirectObjects();
  if (newObjects.length > oldObjects.length + 8) invalid();
  for (const item of appended) {
    const value = after.context.lookup(PDFRef.of(item.object, item.generation));
    const encoded = /^(\d+) (\d+) obj[ \t]*\r?\n([\s\S]*?)\r?\nendobj\s*$/u.exec(item.raw);
    // Reject ambiguous dictionaries (duplicate keys, alternate trailer/object references)
    // rather than trusting how a particular viewer resolves their content.
    if (
      !value ||
      !encoded ||
      JSON.stringify(pdfTokens(encoded[3]!)) !== JSON.stringify(pdfTokens(value.toString()))
    )
      invalid();
  }
  const allowedNew = new Set([form, widget, sig, perms, reference, transform]);
  const oldRefs = new Set(oldObjects.map(([ref]) => ref));
  for (const [ref, value] of newObjects) {
    if (!oldRefs.has(ref) && !(value instanceof PDFDict && allowedNew.has(value))) invalid();
  }
  for (const [ref, prior] of oldObjects) {
    const value = after.context.lookup(ref);
    const omit =
      ref === before.context.trailerInfo.Root
        ? ["AcroForm", "Perms"]
        : ref === page.ref
          ? ["Annots"]
          : [];
    if (omit.length && prior instanceof PDFDict && value instanceof PDFDict) {
      const stable = (dict: PDFDict) =>
        dict
          .entries()
          .filter(([key]) => !omit.includes(key.decodeText()))
          .map(([key, item]) => [key.toString(), item.toString()])
          .toSorted(([a], [b]) => a!.localeCompare(b!, "en"));
      if (JSON.stringify(stable(prior)) !== JSON.stringify(stable(value))) invalid();
    } else if (
      !value ||
      prior.constructor !== value.constructor ||
      prior.toString() !== value.toString() ||
      (prior instanceof PDFStream &&
        value instanceof PDFStream &&
        !Buffer.from(prior.getContents()).equals(Buffer.from(value.getContents())))
    )
      invalid();
  }
  return extractSignature(pdf, after, prefix.length);
}

function verifyIncrementalXref(
  tail: string,
  prefixLength: number,
  xrefStart: number,
  trailerStart: number,
  trailer: string,
) {
  const declarations = new Map<number, { generation: number; offset: number }>();
  for (const match of tail.slice(0, xrefStart).matchAll(/^(\d+) (\d+) obj[ \t]*\r?$/gmu)) {
    const object = Number(match[1]);
    if (declarations.has(object) || declarations.size >= 10) invalid();
    declarations.set(object, { generation: Number(match[2]), offset: prefixLength + match.index });
  }
  if (
    !/^(?:(?:\s*\/(?:Root|Info)\s+\d+\s+\d+\s+R)|(?:\s*\/(?:Prev|Size)\s+\d+))+\s*$/u.test(trailer)
  )
    invalid();
  const trailerKeys = [...trailer.matchAll(/\/(Root|Info|Prev|Size)\b/gu)].map((item) => item[1]);
  if (
    new Set(trailerKeys).size !== trailerKeys.length ||
    !["Root", "Prev", "Size"].every((key) => trailerKeys.includes(key))
  )
    invalid();
  const ordered = [...declarations]
    .map(([object, value]) => ({ object, ...value }))
    .toSorted((a, b) => a.offset - b.offset);
  if (!ordered.length || tail.slice(0, ordered[0]!.offset - prefixLength).trim()) invalid();
  const lines = tail
    .slice(tail.indexOf("\n", xrefStart) + 1, trailerStart)
    .trimEnd()
    .split(/\r?\n/u);
  for (let i = 0; i < lines.length;) {
    const header = /^(\d+) (\d+)$/u.exec(lines[i++]!);
    if (!header) invalid();
    const first = Number(header[1]),
      count = Number(header[2]);
    if (
      !Number.isSafeInteger(first) ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > declarations.size ||
      i + count > lines.length
    )
      invalid();
    for (let j = 0; j < count; j++) {
      const row = /^(\d{10}) (\d{5}) n *$/u.exec(lines[i++]!);
      const expected = declarations.get(first + j);
      if (
        !row ||
        !expected ||
        Number(row[1]) !== expected.offset ||
        Number(row[2]) !== expected.generation
      )
        invalid();
      declarations.delete(first + j);
    }
  }
  if (declarations.size) invalid();
  return ordered.map((entry, index) => ({
    ...entry,
    raw: tail.slice(
      entry.offset - prefixLength,
      (ordered[index + 1]?.offset ?? prefixLength + xrefStart) - prefixLength,
    ),
  }));
}
