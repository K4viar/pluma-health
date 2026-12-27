import { createHash, createPrivateKey, sign, X509Certificate } from "node:crypto";
import {
  extractClinicalPdfSignature,
  prepareClinicalPdf,
  renderClinicalSourcePdf,
} from "../packages/vault-crypto/src/clinical-pdf";
import {
  createPadesCms,
  verifyExternalClinicalPades,
  verifySerproDetached,
} from "../packages/vault-crypto/src/pades-cms";
import { syntheticSerproCms } from "../packages/vault-crypto/bun-test/fixtures/serpro-detached";
import fixture from "../packages/vault-crypto/bun-test/fixtures/synthetic-pades.json";

const SYNTHETIC_CPF = "12345678909";
const WRONG_CPF = "12345678901";
const PADES_POLICY_OID = "2.16.76.1.7.1.11.1.3";
const SERPRO_CADES_POLICY_OID = "2.16.76.1.7.1.1.2.3";

interface SyntheticSignerCheckItem {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface SyntheticSignerCheckReport {
  readonly passed: boolean;
  readonly checks: SyntheticSignerCheckItem[];
  readonly signerSubject: string;
  readonly signerCpfMatch: boolean;
  readonly sha256Sample: string;
  readonly nonProductionSynthetic: true;
}

async function expectReject(action: () => Promise<unknown>, label: string): Promise<string> {
  try {
    await action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error(`Expected rejection for ${label}`);
}

async function runCheck(
  name: string,
  action: () => Promise<string>,
): Promise<SyntheticSignerCheckItem> {
  try {
    const detail = await action();
    return { name, passed: true, detail };
  } catch (error) {
    return {
      name,
      passed: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

async function verifyPadesProfile(
  profile: "pbad-pades" | "pades-etsi",
  sourcePdf: Uint8Array,
  leaf: Buffer,
  trust: { roots: Buffer[]; intermediates: Buffer[]; crls: Buffer[] },
  rawSign: (bytes: Uint8Array) => Promise<Buffer>,
  at: Date,
) {
  const prepared = await prepareClinicalPdf(sourcePdf, "Synthetic release check", at, profile);
  const created = await createPadesCms(prepared.content, leaf, SYNTHETIC_CPF, trust, rawSign, at);
  const pdf = prepared.embed(created.cms);
  const extracted = await extractClinicalPdfSignature(pdf);
  if (!extracted.content.equals(prepared.content) || !extracted.cms.equals(created.cms)) {
    throw new Error(`${profile}: extracted content or CMS did not match signed payload`);
  }
  const verified = await verifyExternalClinicalPades(
    extracted.content,
    extracted.cms,
    SYNTHETIC_CPF,
    () => Promise.resolve(trust),
    at,
  );
  if (verified.policyOid !== PADES_POLICY_OID) {
    throw new Error(`${profile}: unexpected policy OID ${verified.policyOid}`);
  }
  const pdfAscii = pdf.toString("latin1");
  const hasDocMdpSigRef = /\/Type\s*\/SigRef\b[\s\S]{0,400}?\/TransformMethod\s*\/DocMDP\b/u.test(
    pdfAscii,
  );
  const hasDocMdpP1 = /\/Type\s*\/TransformParams\b[\s\S]{0,120}?\/P\s+1\b/u.test(pdfAscii);
  if (!hasDocMdpSigRef || !hasDocMdpP1) {
    throw new Error(`${profile}: expected DocMDP P=1 SigRef/TransformParams in signed PDF`);
  }
  return { pdf, extracted, verified };
}

/** Run credential-free signing and verification checks using existing synthetic fixtures only. */
export async function runSyntheticSignerCheck(): Promise<SyntheticSignerCheckReport> {
  const root = Buffer.from(fixture.root, "base64");
  const leaf = Buffer.from(fixture.leaf, "base64");
  const revokedCrl = Buffer.from(fixture.revoked, "base64");
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const x509 = new X509Certificate(leaf);
  const at = new Date(x509.validFrom);
  at.setTime(at.getTime() + 60_000);
  const trust = { roots: [root], intermediates: [], crls: [Buffer.from(fixture.fresh, "base64")] };
  const revokedTrust = { ...trust, crls: [revokedCrl] };
  const rawSign = (bytes: Uint8Array) => Promise.resolve(sign("sha256", bytes, key));

  const sourcePdf = await renderClinicalSourcePdf(["Synthetic clinical release regression check"]);

  const pbadPromise = verifyPadesProfile("pbad-pades", sourcePdf, leaf, trust, rawSign, at);
  const etsiPromise = verifyPadesProfile("pades-etsi", sourcePdf, leaf, trust, rawSign, at);
  const detachedContent = Buffer.from("SYNTHETIC_DETACHED_CLINICAL_RELEASE_CHECK");
  const serproCmsPromise = syntheticSerproCms(detachedContent, leaf, key, trust, at);

  const [pbadOutcome, etsiOutcome, serproOutcome] = await Promise.allSettled([
    pbadPromise,
    etsiPromise,
    serproCmsPromise,
  ]);

  const checks: SyntheticSignerCheckItem[] = [];
  let sha256Sample = "";
  let signerCpfMatch = false;

  if (pbadOutcome.status === "fulfilled") {
    sha256Sample = createHash("sha256").update(pbadOutcome.value.pdf).digest("hex");
    signerCpfMatch = true;
    checks.push({
      name: "pades-pbad-ad-rb",
      passed: true,
      detail: `DocMDP P=1, policy ${pbadOutcome.value.verified.policyOid}, CPF verified`,
    });
  } else {
    checks.push({
      name: "pades-pbad-ad-rb",
      passed: false,
      detail:
        pbadOutcome.reason instanceof Error
          ? pbadOutcome.reason.message
          : String(pbadOutcome.reason),
    });
  }

  if (etsiOutcome.status === "fulfilled") {
    checks.push({
      name: "pades-etsi-ad-rb",
      passed: true,
      detail: `DocMDP P=1, policy ${etsiOutcome.value.verified.policyOid}, CPF verified`,
    });
  } else {
    checks.push({
      name: "pades-etsi-ad-rb",
      passed: false,
      detail:
        etsiOutcome.reason instanceof Error
          ? etsiOutcome.reason.message
          : String(etsiOutcome.reason),
    });
  }

  const serproCms = serproOutcome.status === "fulfilled" ? serproOutcome.value : null;
  const negativeChecks = await Promise.all([
    runCheck("serpro-detached-ad-rb", async () => {
      if (!serproCms) {
        throw serproOutcome.status === "rejected"
          ? serproOutcome.reason
          : new Error("Missing SERPRO synthetic CMS");
      }
      const verified = await verifySerproDetached(
        detachedContent,
        serproCms,
        SYNTHETIC_CPF,
        () => Promise.resolve(trust),
        at,
      );
      if (verified.policyOid !== SERPRO_CADES_POLICY_OID) {
        throw new Error(`Expected ${SERPRO_CADES_POLICY_OID}, got ${verified.policyOid}`);
      }
      return `policy ${verified.policyOid}, exact bytes and CPF verified`;
    }),
    runCheck("negative-tamper-1bit", async () => {
      if (pbadOutcome.status !== "fulfilled" || !serproCms) {
        throw new Error("Prerequisite PAdES/SERPRO checks failed");
      }
      const tampered = Buffer.from(pbadOutcome.value.extracted.content);
      tampered[10] = (tampered[10] ?? 0) ^ 1;
      await expectReject(
        () =>
          verifyExternalClinicalPades(
            tampered,
            pbadOutcome.value.extracted.cms,
            SYNTHETIC_CPF,
            () => Promise.resolve(trust),
            at,
          ),
        "1-bit tampered PAdES content",
      );
      const tamperedDetached = Buffer.from(detachedContent);
      tamperedDetached[0] = (tamperedDetached[0] ?? 0) ^ 1;
      await expectReject(
        () =>
          verifySerproDetached(
            tamperedDetached,
            serproCms,
            SYNTHETIC_CPF,
            () => Promise.resolve(trust),
            at,
          ),
        "1-bit tampered SERPRO detached content",
      );
      return "1-bit mutation rejected on PAdES and SERPRO";
    }),
    runCheck("negative-wrong-cpf", async () => {
      if (pbadOutcome.status !== "fulfilled" || !serproCms) {
        throw new Error("Prerequisite PAdES/SERPRO checks failed");
      }
      await expectReject(
        () =>
          verifyExternalClinicalPades(
            pbadOutcome.value.extracted.content,
            pbadOutcome.value.extracted.cms,
            WRONG_CPF,
            () => Promise.resolve(trust),
            at,
          ),
        "wrong CPF on PAdES",
      );
      await expectReject(
        () =>
          verifySerproDetached(
            detachedContent,
            serproCms,
            WRONG_CPF,
            () => Promise.resolve(trust),
            at,
          ),
        "wrong CPF on SERPRO detached",
      );
      return `wrong CPF ${WRONG_CPF} rejected on PAdES and SERPRO`;
    }),
    runCheck("negative-revoked-crl", async () => {
      if (pbadOutcome.status !== "fulfilled" || !serproCms) {
        throw new Error("Prerequisite PAdES/SERPRO checks failed");
      }
      await expectReject(
        () =>
          verifyExternalClinicalPades(
            pbadOutcome.value.extracted.content,
            pbadOutcome.value.extracted.cms,
            SYNTHETIC_CPF,
            () => Promise.resolve(revokedTrust),
            at,
          ),
        "revoked CRL on PAdES",
      );
      await expectReject(
        () =>
          verifySerproDetached(
            detachedContent,
            serproCms,
            SYNTHETIC_CPF,
            () => Promise.resolve(revokedTrust),
            at,
          ),
        "revoked CRL on SERPRO detached",
      );
      return "revoked CRL rejected on PAdES and SERPRO";
    }),
    runCheck("negative-incremental-trailing-bytes", async () => {
      if (pbadOutcome.status !== "fulfilled") {
        throw new Error("Prerequisite pbad-pades check failed");
      }
      const trailing = Buffer.concat([pbadOutcome.value.pdf, Buffer.from("\n%extra")]);
      await expectReject(() => extractClinicalPdfSignature(trailing), "trailing bytes after EOF");
      return "incremental trailing bytes rejected";
    }),
  ]);
  checks.push(...negativeChecks);

  const passed = checks.every((check) => check.passed);
  return {
    passed,
    checks,
    signerSubject: x509.subject,
    signerCpfMatch: signerCpfMatch && passed,
    sha256Sample,
    nonProductionSynthetic: true,
  };
}

if (import.meta.main) {
  const json = process.argv.includes("--json");
  const report = await runSyntheticSignerCheck();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `Synthetic signer check (NON-PRODUCTION): ${report.passed ? "PASS" : "FAIL"} ` +
        `(${report.checks.filter((check) => check.passed).length}/${report.checks.length})`,
    );
    console.log(`Subject: ${report.signerSubject}`);
    console.log(`Sample SHA-256: ${report.sha256Sample}`);
    for (const check of report.checks) {
      const marker = check.passed ? "PASS" : "FAIL";
      console.log(`  [${marker}] ${check.name}: ${check.detail}`);
    }
  }
  if (!report.passed) process.exit(1);
}
