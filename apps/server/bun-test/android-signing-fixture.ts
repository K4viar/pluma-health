import { configureSigningProfessional } from "./signing-review-helpers";
import {
  requireReviewableDocument,
  prepareSyntheticDocument,
  confirmSyntheticDocument,
  attestSyntheticPatient,
  readActiveSyntheticEditorScope,
} from "../../../quality/fixtures/document-review";
// Manual emulator fixture. Never import this module into production bundles.
import { createPrivateKey, privateEncrypt, constants } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createNativeHttpFixture } from "./native-http-helpers";
import { extractClinicalPdfSignature } from "@pluma/vault-crypto/clinical-pdf";
import fixture from "./fixtures/synthetic-pades.json";

const dir = process.argv[2];
if (!dir || !dir.startsWith("/tmp/pluma-android-tls."))
  throw new Error("Disposable fixture required");
const certificate = Buffer.from(fixture.leaf, "base64");
const key = createPrivateKey({
  key: Buffer.from(fixture.testPrivateKey, "base64"),
  format: "der",
  type: "pkcs8",
});
let count = 0;
const api = await createNativeHttpFixture(
  undefined,
  undefined,
  {
    crm: "CRM-SP 12345",
    configuration: () => ({
      channel: "synthetic",
      callbackUri: "https://example.invalid/",
      physicians: [],
      selfEnrollment: true,
      trust: {
        roots: [Buffer.from(fixture.root, "base64")],
        intermediates: [],
        crls: [Buffer.from(fixture.fresh, "base64")],
      },
      createAttempt: () => {
        let cleared = false,
          authorized = false,
          polls = 0;
        return {
          beginAuthorization: async () => ({
            kind: "qr",
            payload: "synthetic:android-test:do-not-scan",
          }),
          pollAuthorization: async () => {
            if (cleared) throw new Error("cleared");
            authorized = ++polls >= 2;
            return authorized ? "authorized" : "pending";
          },
          authorize: async () => {
            if (!authorized || cleared) throw new Error("not authorized");
            return {
              certificate,
              signDigest: async (digest) => {
                if (cleared || digest.length !== 32) throw new Error("invalid digest");
                count++;
                return {
                  signature: privateEncrypt(
                    { key, padding: constants.RSA_PKCS1_PADDING },
                    Buffer.concat([
                      Buffer.from("3031300d060960864801650304020105000420", "hex"),
                      digest,
                    ]),
                  ),
                  signatureId: "synthetic-android",
                };
              },
            };
          },
          clear: () => {
            cleared = true;
          },
        };
      },
    }),
  },
  {
    cert: readFileSync(join(dir, "server.pem"), "utf8"),
    key: readFileSync(join(dir, "server.key"), "utf8"),
    ca: readFileSync(join(dir, "debug/res/raw/synthetic_ca.pem"), "utf8"),
  },
);
try {
  await configureSigningProfessional(api.send);
  const patient = await api.patient();
  const encounter = (
    await (await api.send("/api/consultations/start", "POST", { patientId: patient.id })).json()
  ).consultation;
  const review = requireReviewableDocument(
    await prepareSyntheticDocument(api.send, {
      mode: "electronic_candidate",
      target: { operation: "create" },
      editorScope: await readActiveSyntheticEditorScope(
        api.send,
        patient.id,
        encounter.id,
        "medicalCertificate",
      ),
      identityCheck: await attestSyntheticPatient(api.send, patient.id),
      content: {
        kind: "medicalCertificate",
        certificateType: "health_statement",
        body: "",
        purpose: {
          kind: "health_statement",
          evaluationDate: encounter.consultationDate,
          finality: "SYNTHETIC_ANDROID_SIGNING",
          assessment: "Avaliação sintética",
          diagnosisDisclosure: { kind: "absent" },
          minimumNecessaryConfirmed: true,
          ordinaryHealthStatementConfirmed: true,
        },
        startDate: null,
        durationDays: null,
        outsideEncounterReason: null,
      },
    }),
  );
  const result = await confirmSyntheticDocument(api.send, review, {
    requestId: crypto.randomUUID(),
  });
  if (result.kind !== "medicalCertificate") throw new Error("Certificate creation failed");
  const certificateId = result.entity.id;
  writeFileSync(
    join(dir, "hub.json"),
    JSON.stringify({ origin: api.origin, patientId: patient.id, certificateId }),
  );
  console.log("Synthetic HTTPS hub ready", api.origin);
  const deadline = Date.now() + 360000;
  while (Date.now() < deadline) {
    const response = await api.send("/api/patient-documents?patientId=" + patient.id);
    const docs = (await response.json()).patientDocuments;
    const archived = docs.find(
      (item: { signedPdf?: { sourceId: string } }) => item.signedPdf?.sourceId === certificateId,
    );
    if (archived) {
      const pdf = Buffer.from(
        await (await api.send("/api/patient-documents/" + archived.id + "/file")).arrayBuffer(),
      );
      const parsed = await extractClinicalPdfSignature(pdf);
      writeFileSync(join(dir, "signed.pdf"), pdf);
      writeFileSync(
        join(dir, "verified.json"),
        JSON.stringify({ sha256: parsed.sha256, signatures: count, documentId: archived.id }),
      );
      console.log("Verified archive", parsed.sha256, count);
      break;
    }
    // eslint-disable-next-line no-await-in-loop -- bounded disposable emulator test.
    await Bun.sleep(1500);
  }
  await Bun.sleep(60000);
} finally {
  await api.close();
}
