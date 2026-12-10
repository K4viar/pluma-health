import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  listWindowsCertificates,
  signWindowsAttributes,
  windowsSigningAvailable,
} from "../apps/server/src/native-windows-signing";
import { discoverIcpTrust } from "../packages/vault-crypto/src/icp-trust";
import {
  createPadesCms,
  icpCertificateCpf,
  verifyExternalClinicalPades,
} from "../packages/vault-crypto/src/pades-cms";
import {
  prepareClinicalPdf,
  renderClinicalSourcePdfWithLayout,
  extractClinicalPdfSignature,
} from "../packages/vault-crypto/src/clinical-pdf";
import { encodeQrMatrix } from "../packages/shared/src/qr-svg";

async function main() {
  if (!windowsSigningAvailable())
    throw new Error("Execute no Windows, na conta que possui o certificado.");
  const certificates = await listWindowsCertificates();
  if (!certificates.length)
    throw new Error(
      "Nenhum certificado ICP-Brasil elegível. Abra e pareie o VIDaaS Connect, depois tente novamente.",
    );
  for (const [index, cert] of certificates.entries()) {
    console.log(`${index + 1}. ${cert.subject} — vence em ${cert.expiresAt}`);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let chosen: number;
  try {
    chosen = Number(await rl.question("Selecione o certificado pelo número: "));
  } finally {
    rl.close();
  }
  const selected = certificates[chosen - 1];
  if (!Number.isInteger(chosen) || !selected) throw new Error("Seleção inválida.");
  const cert = (await listWindowsCertificates(selected.fingerprint))[0];
  if (!cert) throw new Error("Certificado indisponível.");
  const cpf = icpCertificateCpf(cert.certificate);
  const trust = await discoverIcpTrust(cert.certificate, cert.intermediates);
  const at = new Date();
  const { pdf, signatureBox } = await renderClinicalSourcePdfWithLayout(
    [
      "PLUMA HEALTH — TESTE FICTÍCIO / SEM VALOR CLÍNICO",
      "Paciente fictício: Maria Exemplo",
      "Consulta simulada e laudo sintético.",
      {
        richText: {
          type: "doc",
          content: [
            {
              type: "heading",
              attrs: { level: 2 },
              content: [{ type: "text", text: "Laudo de demonstração" }],
            },
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Sem dados reais de pacientes.", marks: [{ type: "bold" }] },
              ],
            },
          ],
        },
      },
    ],
    {
      certification: {
        physician: "Titular do certificado (teste sem CRM clínico)",
        revision: "SMOKE-SYNTHETIC",
        at,
        qr: encodeQrMatrix("https://validar.iti.gov.br/"),
      },
    },
  );
  const directory = resolve("output", "signing-live-" + at.toISOString().replace(/[:.]/g, "-"));
  await mkdir(directory, { recursive: true });
  const testProfile = async (profile: "pades-etsi" | "pbad-pades") => {
    console.log("Autorize no certificado: " + profile);
    const prepared = await prepareClinicalPdf(
      pdf,
      "Teste fictício Pluma",
      at,
      profile,
      signatureBox,
    );
    const signed = await createPadesCms(
      prepared.content,
      cert.certificate,
      cpf,
      trust,
      (attributes) => signWindowsAttributes(cert.fingerprint, attributes),
    );
    const bytes = prepared.embed(signed.cms);
    const parsed = await extractClinicalPdfSignature(bytes);
    await verifyExternalClinicalPades(parsed.content, parsed.cms, cpf, discoverIcpTrust);
    await writeFile(resolve(directory, profile + ".pdf"), bytes, { flag: "wx", mode: 0o600 });
    console.log(profile + " — verificação local OK, SHA-256: " + parsed.sha256);
  };
  await testProfile("pades-etsi");
  await testProfile("pbad-pades");
  console.log("Arquivos fictícios em: " + directory);
  console.log(
    "Para cada PDF: envie a https://validar.iti.gov.br/; abra no Adobe Acrobat Reader; confirme integridade, identidade, cadeia, política e validade. Registre versões e resultados. Não use prontuários reais neste teste.",
  );
}
await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Falha no teste de assinatura.");
  process.exitCode = 1;
});
