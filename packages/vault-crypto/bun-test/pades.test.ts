import { expect, test } from "bun:test";
import { createPrivateKey, sign, X509Certificate } from "node:crypto";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, PDFDict, PDFName, PDFArray, PDFNumber, PDFRef } from "pdf-lib";
import * as asn1 from "asn1js";
import { ContentInfo, SignedData, SignedAndUnsignedAttributes } from "pkijs";
import { discoverIcpTrust } from "../src/icp-trust";
import {
  createPadesCms,
  verifySerproDetached,
  verifyExternalClinicalPades,
} from "../src/pades-cms";
import {
  extractClinicalPdfSignature,
  prepareClinicalPdf,
  prepareDetachedClinicalPdf,
  renderClinicalSourcePdfWithLayout,
} from "../src/clinical-pdf";
import fixture from "./fixtures/synthetic-pades.json";

const root = Buffer.from(fixture.root, "base64");
const leaf = Buffer.from(fixture.leaf, "base64");
const key = createPrivateKey({
  key: Buffer.from(fixture.testPrivateKey, "base64"),
  format: "der",
  type: "pkcs8",
});
const at = new Date(new X509Certificate(leaf).validFrom);
at.setTime(at.getTime() + 60000);
const trust = { roots: [root], intermediates: [], crls: [Buffer.from(fixture.fresh, "base64")] };
const rawSign = (bytes: Uint8Array) => Promise.resolve(sign("sha256", bytes, key));

test.each(["pbad-pades", "pades-etsi"] as const)(
  "builds and verifies a complete AD-RB PDF (%s)",
  async (profile) => {
    const doc = await PDFDocument.create();
    doc.addPage().drawText("Synthetic clinical document");
    const prepared = await prepareClinicalPdf(await doc.save(), "Synthetic test", at, profile);
    const result = await createPadesCms(prepared.content, leaf, "12345678909", trust, rawSign, at);
    const pdf = prepared.embed(result.cms);
    const extracted = await extractClinicalPdfSignature(pdf);
    expect(extracted.content).toEqual(prepared.content);
    expect(extracted.cms).toEqual(result.cms);
    await verifyExternalClinicalPades(
      extracted.content,
      extracted.cms,
      "12345678909",
      async () => trust,
      at,
    );
    const tampered = Buffer.from(extracted.content);
    tampered[10] = tampered[10]! ^ 1;
    await expect(
      verifyExternalClinicalPades(tampered, extracted.cms, "12345678909", async () => trust, at),
    ).rejects.toThrow();
    const signedDocument = await PDFDocument.load(pdf, { updateMetadata: false });
    const n = PDFName.of;
    const signature = signedDocument.catalog
      .lookup(n("AcroForm"), PDFDict)
      .lookup(n("Fields"), PDFArray)
      .lookup(0, PDFDict)
      .lookup(n("V"), PDFDict);
    const references = signature.lookup(n("Reference"), PDFArray);
    expect(references.get(0)).toBeInstanceOf(PDFRef);
    const reference = references.lookup(0, PDFDict);
    expect(reference.lookup(n("TransformMethod"), PDFName).decodeText()).toBe("DocMDP");
    expect(reference.get(n("TransformParams"))).toBeInstanceOf(PDFRef);
    expect(
      reference.lookup(n("TransformParams"), PDFDict).lookup(n("P"), PDFNumber).asNumber(),
    ).toBe(1);

    expect(result.policyOid).toBe("2.16.76.1.7.1.11.1.3");
    expect(result.evidence.crls).toHaveLength(1);
    await expect(
      extractClinicalPdfSignature(Buffer.concat([pdf, Buffer.from("\n%extra")])),
    ).rejects.toThrow();
    await expect(prepareClinicalPdf(pdf, "Synthetic test", at)).rejects.toThrow();
  },
);

test("rejects wrong CPF, revoked, stale and untrusted certs before raw signing", async () => {
  const content = Buffer.from("test");
  await expect(createPadesCms(content, leaf, "12345678901", trust, rawSign, at)).rejects.toThrow();
  await expect(
    createPadesCms(
      content,
      leaf,
      "12345678909",
      { ...trust, crls: [Buffer.from(fixture.revoked, "base64")] },
      rawSign,
      at,
    ),
  ).rejects.toThrow();
  await expect(
    createPadesCms(content, leaf, "12345678909", { ...trust, roots: [] }, rawSign, at),
  ).rejects.toThrow();
  await expect(
    createPadesCms(content, leaf, "12345678909", { ...trust, crls: [] }, rawSign, at),
  ).rejects.toThrow();
  await expect(
    createPadesCms(
      content,
      leaf,
      "12345678909",
      trust,
      () => Promise.resolve(Buffer.alloc(256)),
      at,
    ),
  ).rejects.toThrow();
});

test("SERPRO detached signatures authenticate exact bytes, CPF and current policy", async () => {
  const content = Buffer.from("SYNTHETIC_DETACHED_PDF");
  const created = await createPadesCms(content, leaf, "12345678909", trust, rawSign, at);
  const info = new ContentInfo({
    schema: asn1.fromBER(Uint8Array.from(created.cms).buffer).result,
  });
  const data = new SignedData({ schema: info.content });
  const signer = data.signerInfos[0]!;
  const attrs = signer.signedAttrs!.attributes;
  const policy = attrs.find((item) => item.type === "1.2.840.113549.1.9.16.2.15")!;
  policy.values = [
    new asn1.Sequence({
      value: [
        new asn1.ObjectIdentifier({ value: "2.16.76.1.7.1.1.2.3" }),
        new asn1.Sequence({
          value: [
            new asn1.Sequence({
              value: [new asn1.ObjectIdentifier({ value: "2.16.840.1.101.3.4.2.1" })],
            }),
            new asn1.OctetString({
              valueHex: Uint8Array.from(
                Buffer.from(
                  "b16e88bbf77322a67995b79078778ed3d0ea7c88587b6f6d518b715e8f76a3d5",
                  "hex",
                ),
              ).buffer,
            }),
          ],
        }),
      ],
    }),
  ];
  const ordered = attrs.toSorted((a, b) =>
    Buffer.compare(Buffer.from(a.toSchema().toBER()), Buffer.from(b.toSchema().toBER())),
  );
  const encoded = new asn1.Set({ value: ordered.map((item) => item.toSchema()) }).toBER();
  signer.signedAttrs = new SignedAndUnsignedAttributes({
    type: 0,
    attributes: ordered,
    encodedValue: encoded,
  });
  signer.signature = new asn1.OctetString({
    valueHex: Uint8Array.from(sign("sha256", Buffer.from(encoded), key)).buffer,
  });
  const cms = Buffer.from(
    new ContentInfo({ contentType: ContentInfo.SIGNED_DATA, content: data.toSchema(true) })
      .toSchema()
      .toBER(),
  );
  const resolveTrust = () => Promise.resolve(trust);
  expect(
    (await verifySerproDetached(content, cms, "12345678909", resolveTrust, at)).policyOid,
  ).toBe("2.16.76.1.7.1.1.2.3");
  await expect(
    verifySerproDetached(Buffer.from("altered"), cms, "12345678909", resolveTrust, at),
  ).rejects.toThrow();
  await expect(
    verifySerproDetached(content, cms, "12345678901", resolveTrust, at),
  ).rejects.toThrow();
  await expect(
    verifySerproDetached(content, created.cms, "12345678909", resolveTrust, at),
  ).rejects.toThrow();
  await expect(
    verifySerproDetached(
      content,
      cms,
      "12345678909",
      () => Promise.resolve({ ...trust, crls: [Buffer.from(fixture.revoked, "base64")] }),
      at,
    ),
  ).rejects.toThrow();
  await expect(discoverIcpTrust(leaf, [root])).rejects.toThrow();
});

test("every detached signing attempt has distinct reviewed bytes, even for the same PDF", async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Synthetic clinical record");
  const bytes = await doc.save();
  const first = await prepareDetachedClinicalPdf(bytes);
  const second = await prepareDetachedClinicalPdf(bytes);
  expect(first.sourceSha256).toBe(second.sourceSha256);
  expect(first.contentSha256).not.toBe(second.contentSha256);
  expect(first.pdf.equals(first.content)).toBe(true);
  expect(() => first.embed(Buffer.from("signature"))).toThrow();
  first.clear();
  second.clear();
});

// OpenSSL is a second CMS verifier, not a substitute for ITI policy validation.
test.skipIf(!Bun.which("openssl"))(
  "OpenSSL independently verifies embedded synthetic CMS and rejects tampered content",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-cms-"));
    try {
      const doc = await PDFDocument.create();
      doc.addPage().drawText("Synthetic verification");
      const prepared = await prepareClinicalPdf(await doc.save(), "Synthetic test", at);
      const signed = await createPadesCms(
        prepared.content,
        leaf,
        "12345678909",
        trust,
        rawSign,
        at,
      );
      const extracted = await extractClinicalPdfSignature(prepared.embed(signed.cms));
      const cms = join(dir, "signature.der"),
        content = join(dir, "content.bin"),
        ca = join(dir, "root.pem");
      writeFileSync(cms, extracted.cms);
      writeFileSync(content, extracted.content);
      writeFileSync(ca, new X509Certificate(root).toString());
      const args = [
        "openssl",
        "cms",
        "-verify",
        "-binary",
        "-inform",
        "DER",
        "-in",
        cms,
        "-content",
        content,
        "-CAfile",
        ca,
        "-purpose",
        "any",
        "-attime",
        String(Math.floor(at.getTime() / 1000)),
        "-out",
        join(dir, "verified.bin"),
      ];
      expect(Bun.spawnSync(args).exitCode).toBe(0);
      writeFileSync(content, Buffer.concat([extracted.content, Buffer.from("tampered")]));
      expect(Bun.spawnSync(args).exitCode).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.skipIf(!Bun.which("pdfsig") || !process.env.PLUMA_TEST_PYHANKO_PYTHON)(
  "independent PDF parsers validate the synthetic signature",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "pluma-pdf-crosscheck-"));
    try {
      const doc = await PDFDocument.create();
      doc.addPage().drawText("Synthetic interoperability document");
      for (const profile of ["pbad-pades", "pades-etsi"] as const) {
        const prepared = await prepareClinicalPdf(await doc.save(), "Synthetic", at, profile);
        const signed = await createPadesCms(
          prepared.content,
          leaf,
          "12345678909",
          trust,
          rawSign,
          at,
        );
        const pdf = join(directory, "test.pdf"),
          ca = join(directory, "root.der"),
          crl = join(directory, "crl.der");
        writeFileSync(pdf, prepared.embed(signed.cms));
        writeFileSync(ca, root);
        writeFileSync(crl, trust.crls[0]!);
        const poppler = Bun.spawnSync(["pdfsig", "-nocert", pdf], {
          env: { ...process.env, LC_ALL: "C" },
        });
        expect(poppler.stdout.toString()).toContain("Signature #1:");
        expect(poppler.stdout.toString()).toContain("Total document signed");
        const py = Bun.spawnSync([
          process.env.PLUMA_TEST_PYHANKO_PYTHON!,
          join(import.meta.dir, "verify-synthetic-pdf.py"),
          pdf,
          ca,
          crl,
          at.toISOString(),
        ]);
        if (py.exitCode !== 0) throw new Error(py.stdout.toString() + py.stderr.toString());
        expect(py.exitCode).toBe(0);
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("static signing refuses view/print optional-content layers in both PDF formats", async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Synthetic clinical document");
  const ctx = doc.context;
  const layer = ctx.register(
    ctx.obj({
      Type: "OCG",
      Name: "Print only",
      Usage: {
        View: { ViewState: "OFF" },
        Print: { PrintState: "ON" },
      },
    }),
  );
  doc.catalog.set(PDFName.of("OCProperties"), ctx.obj({ OCGs: [layer], D: { OFF: [layer] } }));
  const pdf = await doc.save();
  await expect(prepareClinicalPdf(pdf, "Synthetic", at)).rejects.toThrow();
  await expect(prepareDetachedClinicalPdf(pdf)).rejects.toThrow();
});

const text = (value: string, marks = []) => ({ type: "text", text: value, marks });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

test("renders clinical rich text, a table, logo and signed review box", async () => {
  const cell = (value: string) => ({ type: "tableCell", content: [paragraph(text(value))] });
  const { pdf, signatureBox } = await renderClinicalSourcePdfWithLayout(
    [
      "Consulta fictícia",
      {
        richText: {
          type: "doc",
          content: [
            { type: "heading", attrs: { level: 2 }, content: [text("Avaliação")] },
            paragraph({
              type: "text",
              text: "Negrito e itálico",
              marks: [{ type: "bold" }, { type: "italic" }, { type: "underline" }],
            }),
            {
              type: "bulletList",
              content: [{ type: "listItem", content: [paragraph(text("Item clínico"))] }],
            },
            { type: "horizontalRule" },
            {
              type: "table",
              content: Array.from({ length: 100 }, (_, i) => ({
                type: "tableRow",
                content: [cell("Exame " + i), cell("Resultado sintético")],
              })),
            },
          ],
        },
      },
    ],
    {
      logoDataUrl:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2xkAAAAASUVORK5CYII=",
      certification: {
        physician: "Médico fictício - CRM-SP 12345",
        revision: "synthetic",
        at,
        qr: [
          [true, false],
          [false, true],
        ],
        aiAssistanceDisclosed: true,
      },
    },
  );
  const loaded = await PDFDocument.load(pdf);
  expect(loaded.getPageCount()).toBeGreaterThan(1);
  expect(pdf.toString("latin1")).toContain("/Helvetica-BoldOblique");
  expect(signatureBox?.pageIndex).toBe(loaded.getPageCount() - 1);
  const prepared = await prepareClinicalPdf(pdf, "Synthetic", at, "pades-etsi", signatureBox);
  const withWidget = await PDFDocument.load(prepared.pdf);
  const widget = withWidget.catalog
    .lookup(PDFName.of("AcroForm"), PDFDict)
    .lookup(PDFName.of("Fields"), PDFArray)
    .lookup(0, PDFDict);
  expect(
    widget.lookup(PDFName.of("Rect"), PDFArray).lookup(2, PDFNumber).asNumber(),
  ).toBeGreaterThan(0);
  expect(widget.has(PDFName.of("AP"))).toBe(true);
  const result = await createPadesCms(prepared.content, leaf, "12345678909", trust, rawSign, at);
  const extracted = await extractClinicalPdfSignature(prepared.embed(result.cms));
  expect(extracted.content).toEqual(prepared.content);
});
