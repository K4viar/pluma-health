import { expect, test } from "bun:test";
import { createPrivateKey, sign } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPadesCms } from "@pluma/vault-crypto/pades-cms";
import { extractExternalClinicalPdfSignature } from "@pluma/vault-crypto/clinical-pdf";
import { createNativeHttpFixture } from "./native-http-helpers";
import {
  configureSigningProfessional,
  reviewSigningDraft,
  prepareSigningAttempt,
} from "./signing-review-helpers";
import fixture from "./fixtures/synthetic-pades.json";

const certificate = Buffer.from(fixture.leaf, "base64");
const privateKey = createPrivateKey({
  key: Buffer.from(fixture.testPrivateKey, "base64"),
  format: "der",
  type: "pkcs8",
});
const trust = {
  roots: [Buffer.from(fixture.root, "base64")],
  intermediates: [],
  crls: [Buffer.from(fixture.fresh, "base64")],
};

const add = (dict: string, fields: string) => dict.slice(0, -2) + fields + " >>";

const padded = (value: number) => String(value).padStart(10, "0");

// Independent synthetic writer: it appends a classic xref and a single signature to the downloaded
// PDF rather than using the production verifier or the Pluma PDF-signing writer.
async function signIncrement(source: Buffer, alteration?: "page" | "xref" | "visible") {
  const original = source.toString("latin1");
  const oldXref = /startxref\s+(\d+)\s+%%EOF/u.exec(original)![1]!;
  const root = Number(/\/Root (\d+) 0 R/u.exec(original)![1]);
  const info = /\/Info (\d+ 0 R)/u.exec(original)?.[1];
  const objects = [...original.matchAll(/^(\d+) 0 obj\s*\n(<<[\s\S]*?)\nendobj/gmu)];
  const catalog = objects.find((entry) => Number(entry[1]) === root)![2]!;
  const page = objects.find((entry) => /\/Type \/Page\b/u.test(entry[2]!))!;
  const pageId = Number(page[1]);
  const base = Number(/\/Size (\d+)/u.exec(original)![1]);
  const placeholder = "0".repeat(25000);
  const range = "9999999999";
  const entries = [
    [
      root,
      add(
        catalog,
        `/AcroForm << /Fields [${base} 0 R] /SigFlags 3 >> /Perms << /DocMDP ${base + 1} 0 R >>`,
      ),
    ],
    [
      pageId,
      (alteration === "page"
        ? page[2]!.replace(/\/MediaBox \[[^\]]+\]/u, "/MediaBox [ 0 0 40 40 ]")
        : page[2]!
      ).replace(/\/Annots \[\s*\]/u, `/Annots [${base} 0 R]`),
    ],
    [
      base,
      `<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 ${alteration === "visible" ? "20" : "0"} 0] /V ${base + 1} 0 R /P ${pageId} 0 R /T (fixture) /F 4 >>`,
    ],
    [
      base + 1,
      `<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /ETSI.CAdES.detached /ByteRange [0 ${range} ${range} ${range}] /Contents <${placeholder}> /Reference [<< /Type /SigRef /TransformMethod /DocMDP /TransformParams << /Type /TransformParams /P 1 /V /1.2 >> >>] >>`,
    ],
  ] as const;
  let tail = "\n";
  const rows: [number, number][] = [];
  for (const [id, body] of entries) {
    rows.push([id, source.length + tail.length]);
    tail += `${id} 0 obj\n${body}\nendobj\n`;
  }
  const xref = source.length + tail.length;
  tail += "xref\n";
  for (const [id, offset] of rows.toSorted(([a], [b]) => a - b))
    tail += `${id} 1\n${String(offset + (alteration === "xref" ? 1 : 0)).padStart(10, "0")} 00000 n \n`;
  tail += `trailer\n<< /Size ${base + 2} /Root ${root} 0 R ${info ? "/Info " + info : ""} /Prev ${oldXref} >>\nstartxref\n${xref}\n%%EOF\n`;
  const start = source.length + tail.indexOf("<" + placeholder + ">");
  const end = start + placeholder.length + 2;
  const pdf = Buffer.concat([
    source,
    Buffer.from(
      tail.replace(
        `[0 ${range} ${range} ${range}]`,
        `[0 ${padded(start)} ${padded(end)} ${padded(source.length + tail.length - end)}]`,
      ),
      "latin1",
    ),
  ]);
  const content = Buffer.concat([pdf.subarray(0, start), pdf.subarray(end)]);
  const { cms } = await createPadesCms(content, certificate, "12345678909", trust, (attributes) =>
    Promise.resolve(sign("sha256", attributes, privateKey)),
  );
  const hex = cms.toString("hex");
  if (hex.length > placeholder.length) throw new Error("Fixture padding too short");
  pdf.write(hex, start + 1, "ascii");
  return pdf;
}

test("external import archives only a matching whole-document ICP-Brasil signature", async () => {
  const previous = process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW;
  process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW = "0";
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
    localSigningAdapter: {
      available: () => false,
      list: () => Promise.resolve([]),
      sign: () => Promise.reject(new Error("unexpected signing")),
      trust: () => Promise.resolve(trust),
    },
  });
  try {
    expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
      externalPdf: false,
    });
    const patient = await api.patient();
    await configureSigningProfessional(api.send);
    const started = await (
      await api.send("/api/consultations/start", "POST", { patientId: patient.id })
    ).json();
    const endpoint = "/api/encounters/" + started.consultation.id + "/documents";
    const draft = (
      await (
        await api.send(endpoint, "POST", {
          title: "Synthetic imported PDF",
          kind: "guidance",
          purpose: {
            kind: "guidance",
            instructions: "SYNTHETIC EXTERNAL SIGNING",
            returnAdvice: "Retorno sintético.",
            minimumNecessaryConfirmed: true,
          },
          contentJson: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "SYNTHETIC EXTERNAL SIGNING" }],
              },
            ],
          },
        })
      ).json()
    ).document;
    const approved = await reviewSigningDraft(
      api.send,
      patient.id,
      started.consultation.id,
      draft,
      "certify",
      "SYNTHETIC EXTERNAL SIGNING",
    );
    const prepare = (cpf = "12345678909") =>
      api.send("/api/vidaas/prepare", "POST", {
        provider: "externalPdf",
        kind: "encounterDocument",
        sourceId: draft.id,
        expectedUpdatedAt: approved.updatedAt,
        expectedSourceHead: approved.sourceHead,
        confirmIdentityBinding: true,
        patientId: patient.id,
        cpf,
      });
    expect((await prepare()).status).toBe(403);
    delete process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW;
    expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
      externalPdf: true,
    });
    const proxied = await fetch(api.origin + "/api/vidaas/status", {
      headers: { Cookie: api.cookie, Origin: api.origin, "X-Forwarded-For": "192.0.2.10" },
    });
    expect(await proxied.json()).toMatchObject({ externalPdf: false });
    const attempt = async (cpf?: string) => {
      const response = await prepare(cpf);
      expect(response.status).toBe(201);
      const review = await prepareSigningAttempt(api.send, response);
      const url = review.path;
      const original = Buffer.from(await (await api.send(url + "/preview")).arrayBuffer());
      return { original, url, reviewed: review.reviewed };
    };
    const unsigned = await attempt();
    expect(
      (
        await api.send(unsigned.url + "/import-signed", "POST", {
          ...unsigned.reviewed,
          pdfBase64: unsigned.original.toString("base64"),
        })
      ).status,
    ).toBe(409);
    const wrongCpf = await attempt("12345678901");
    expect(
      (
        await api.send(wrongCpf.url + "/import-signed", "POST", {
          ...wrongCpf.reviewed,
          pdfBase64: (await signIncrement(wrongCpf.original)).toString("base64"),
        })
      ).status,
    ).toBe(409);
    for (const alteration of [
      "page",
      "xref",
      "visible",
      "appended",
      "wrong-source",
      "wrong-cms",
    ] as const) {
      const a = await attempt();
      let pdf = await signIncrement(
        a.original,
        alteration === "page" || alteration === "xref" || alteration === "visible"
          ? alteration
          : undefined,
      );
      if (alteration === "appended") pdf = Buffer.concat([pdf, Buffer.from("\nextra")]);
      if (alteration === "wrong-source") pdf[12] = pdf[12]! ^ 1;
      if (alteration === "wrong-cms") {
        const position = pdf.indexOf(Buffer.from("/Contents <", "ascii"), a.original.length) + 25;
        pdf[position] = pdf[position] === 48 ? 49 : 48;
      }
      const response = await api.send(a.url + "/import-signed", "POST", {
        ...a.reviewed,
        pdfBase64: pdf.toString("base64"),
      });
      expect(response.status).toBe(409);
    }
    const a = await attempt();
    const pdf = await signIncrement(a.original);
    await extractExternalClinicalPdfSignature(a.original, pdf);
    const result = await api.send(a.url + "/import-signed", "POST", {
      ...a.reviewed,
      pdfBase64: pdf.toString("base64"),
    });
    if (result.status !== 201) throw new Error(await result.text());
    const completed = await result.json();
    const confirmed = await api.send(
      "/api/patient-documents/" + completed.documentId + "/file?view=signed",
    );
    expect(confirmed.headers.get("Content-Type")).toBe("application/pdf");
    expect(Buffer.from(await confirmed.arrayBuffer()).equals(pdf)).toBe(true);
    const pdfsig = Bun.which("pdfsig");
    if (pdfsig) {
      const directory = mkdtempSync(join(tmpdir(), "pluma-external-signature-"));
      try {
        const filename = join(directory, "synthetic.pdf");
        writeFileSync(filename, pdf, { mode: 0o600 });
        const independent = Bun.spawnSync([pdfsig, "-nocert", filename], {
          env: { ...process.env, LC_ALL: "C" },
        });
        expect(independent.exitCode).toBe(0);
        expect(independent.stdout.toString()).toContain("Total document signed");
        expect(independent.stdout.toString()).toContain("Signature is Valid");
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
    expect(
      (
        await api.send(a.url + "/import-signed", "POST", {
          ...a.reviewed,
          pdfBase64: pdf.toString("base64"),
        })
      ).status,
    ).toBe(404);
  } finally {
    if (previous === undefined) delete process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW;
    else process.env.PLUMA_EXTERNAL_SIGNING_PREVIEW = previous;
    await api.close();
  }
}, 30000);
