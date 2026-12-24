import { expect, test } from "bun:test";
import {
  createHash,
  createPrivateKey,
  privateEncrypt,
  sign,
  X509Certificate,
  constants,
} from "node:crypto";
import { Effect, Schema } from "effect";
import { join } from "node:path";
import { readdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { NativeBackupService } from "@pluma/server-runtime/native-backup";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { verifyClinicalArchive } from "@pluma/vault-store";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { validateNativeGraph } from "@pluma/projections/integrity";
import { readLocalAuthState } from "@pluma/server-runtime/native-auth";
import { verifyExternalClinicalPades } from "@pluma/vault-crypto/pades-cms";
import { extractClinicalPdfSignature } from "@pluma/vault-crypto/clinical-pdf";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";
import { readVidaasConfiguration, type VidaasConfiguration } from "../src/native-vidaas-config";
import { unlockA1, unlockA1File } from "../src/native-local-certificate";
import fixture from "./fixtures/synthetic-pades.json";

test.each(["operator", "self-enrollment", "qr"])(
  "VIDaaS (%s) binds approved revision, requires review and archives an immutable PDF and validation evidence",
  async (mode) => {
    const qr = mode === "qr";
    const selfEnrollment = mode !== "operator";
    const trust = {
      roots: [Buffer.from(fixture.root, "base64")],
      intermediates: [],
      crls: [Buffer.from(fixture.fresh, "base64")],
    };
    let discoveries = 0;
    let primaryReads = 0;
    let config: VidaasConfiguration | null = null;
    const api = await createNativeHttpFixture(undefined, undefined, {
      configuration: (provider) => {
        if (provider === "vidaas") primaryReads++;
        return config;
      },
      crm: "CRM-SP 12345",
      localSigningAdapter: {
        available: () => false,
        list: () => Promise.resolve([]),
        sign: () => Promise.reject(new Error("unexpected local signing")),
        trust: (leaf) => {
          discoveries++;
          expect(Buffer.from(leaf).toString("base64")).toBe(fixture.leaf);
          return Promise.resolve(trust);
        },
      },
    });
    try {
      const patient = await api.patient();
      const session = await (await api.send("/api/session")).json();
      const vaultId = await api.runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (s) => s.withVault((v) => Effect.succeed(v.vaultId))),
      );
      const cert = new X509Certificate(Buffer.from(fixture.leaf, "base64"));
      const key = createPrivateKey({
        key: Buffer.from(fixture.testPrivateKey, "base64"),
        format: "der",
        type: "pkcs8",
      });
      let calls = 0,
        challenge = "";
      let onSign: (() => Promise<void>) | undefined;
      const info = {
        subjectIdentification: { identificationType: "CPF", identificationKey: "12345678909" },
        certificateInformation: {
          encodedX509: cert.toString(),
          fingerprint256: cert.fingerprint256,
        },
      };
      const fetcher = (url: URL, init: RequestInit) => {
        calls++;
        if (url.pathname.endsWith("/authentications")) {
          challenge = url.searchParams.get("secret_data") ?? "";
          return Promise.resolve(
            Response.json({
              data: {
                clearances: [
                  {
                    productName: "VIDaaS",
                    providerName: "Valid",
                    clearanceId: "synthetic",
                    clearanceEndpoint:
                      "https://services.integraicp.com.br/test/icp/v3/clearances/synthetic",
                  },
                ],
              },
            }),
          );
        }
        if (url.pathname.endsWith("/credentials/synthetic-credential")) {
          expect(
            createHash("sha256")
              .update(url.searchParams.get("secret_data") ?? "")
              .digest("base64url"),
          ).toBe(challenge);
          return Promise.resolve(
            Response.json({
              data: {
                ...info,
                credentialId: "synthetic-credential",
                executionStatus: { currentStatus: "PENDING_SIGNATURE" },
              },
            }),
          );
        }
        if (typeof init.body !== "string") throw new Error("Missing provider body");
        const body = JSON.parse(init.body);
        const req = body.requests[0];
        expect(req.signaturePolicy).toBe("RAW");
        expect(init.body).not.toContain("SYNTHETIC_SIGNING_TEST");
        expect(init.body).not.toContain(patient.id);
        const digestInfo = Buffer.concat([
          Buffer.from("3031300d060960864801650304020105000420", "hex"),
          Buffer.from(req.contentDigest, "base64"),
        ]);
        const raw = privateEncrypt({ key, padding: constants.RSA_PKCS1_PADDING }, digestInfo);
        const response = Response.json({
          data: {
            ...info,
            executionStatus: { currentStatus: "COMPLETED_WITH_SUCCESS" },
            signatures: [
              {
                signatureId: "synthetic-signature",
                contentId: req.contentId,
                contentDigest: req.contentDigest,
                signedContent: raw.toString("base64"),
              },
            ],
          },
        });
        return onSign ? onSign().then(() => response) : Promise.resolve(response);
      };
      let polls = 0,
        clears = 0,
        qrSigns = 0;
      let qrStatus: "pending" | "authorized" | "denied" = "pending";
      config = {
        channel: "test",
        callbackUri: "https://example.invalid/callback",
        physicians: selfEnrollment
          ? []
          : [{ vaultId, userId: session.user.id, cpf: "12345678909", crm: "CRM-SP 12345" }],
        ...(selfEnrollment ? { selfEnrollment: true } : { trust }),
        fetcher,
        ...(qr
          ? {
              createAttempt: (cpf: string) => {
                expect(cpf).toBe("12345678909");
                let authorized = false,
                  cleared = false;
                return {
                  beginAuthorization: async () => ({
                    kind: "qr" as const,
                    payload: "synthetic:authorization:do-not-scan",
                  }),
                  pollAuthorization: async () => {
                    if (cleared) throw new Error("cleared");
                    polls++;
                    authorized = qrStatus === "authorized";
                    return qrStatus;
                  },
                  authorize: async (credential?: string) => {
                    expect(credential).toBeUndefined();
                    if (!authorized || cleared) throw new Error("not authorized");
                    return {
                      certificate: cert.raw,
                      signDigest: async (digest: Uint8Array) => {
                        if (cleared) throw new Error("cleared");
                        qrSigns++;
                        expect(digest).toHaveLength(32);
                        const digestInfo = Buffer.concat([
                          Buffer.from("3031300d060960864801650304020105000420", "hex"),
                          digest,
                        ]);
                        return {
                          signature: privateEncrypt(
                            { key, padding: constants.RSA_PKCS1_PADDING },
                            digestInfo,
                          ),
                          signatureId: "synthetic-qr-signature",
                        };
                      },
                    };
                  },
                  clear: () => {
                    if (!cleared) clears++;
                    cleared = true;
                  },
                };
              },
            }
          : {}),
      };
      primaryReads = 0;
      expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
        available: true,
        vidaasRequiresCpf: selfEnrollment,
        bound: false,
      });
      expect(primaryReads).toBe(1);
      expect(
        (
          await api.send("/api/settings", "PATCH", {
            clinicName: "Synthetic Clinic",
            clinicAddress: "Synthetic Address",
            clinicPhone: "555-0100",
            documentFooter: "Synthetic Footer",
          })
        ).status,
      ).toBe(200);
      const started = await (
        await api.send("/api/consultations/start", "POST", { patientId: patient.id })
      ).json();
      const endpoint = "/api/encounters/" + started.consultation.id + "/documents";
      const draft = (
        await (
          await api.send(endpoint, "POST", {
            title: "Synthetic report",
            contentJson: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "SYNTHETIC_SIGNING_TEST" }] },
              ],
            },
          })
        ).json()
      ).document;
      const input = {
        kind: "encounterDocument",
        sourceId: draft.id,
        expectedUpdatedAt: draft.updatedAt,
      };
      expect((await api.send("/api/vidaas/prepare", "POST", input)).status).toBe(403);
      const approvedResponse = await api.send(endpoint + "/" + draft.id, "PATCH", {
        expectedUpdatedAt: draft.updatedAt,
        approval: { action: "certify", reason: "Revisão clínica final" },
      });
      expect(approvedResponse.status).toBe(200);
      const approved = (await approvedResponse.json()).document;
      const approvedInput = { ...input, expectedUpdatedAt: approved.updatedAt };
      if (selfEnrollment) {
        expect((await api.send("/api/vidaas/prepare", "POST", approvedInput)).status).toBe(503);
        config = { ...config, selfEnrollment: false };
        expect((await (await api.send("/api/vidaas/status")).json()).available).toBe(false);
        expect(
          (await api.send("/api/vidaas/prepare", "POST", { ...approvedInput, cpf: "12345678909" }))
            .status,
        ).toBe(503);
        config = { ...config, selfEnrollment: true };
      }
      const prepare = () =>
        api.send("/api/vidaas/prepare", "POST", {
          ...approvedInput,
          ...(selfEnrollment ? { cpf: "12345678909" } : {}),
        });
      if (qr) {
        // Denial releases the attempt without binding the account or signing.
        const denied = await prepare();
        const deniedPath = "/api/vidaas/attempts/" + (await denied.json()).attemptId;
        expect((await api.send(deniedPath + "/begin", "POST", { reviewed: true })).status).toBe(
          200,
        );
        qrStatus = "denied";
        expect(await (await api.send(deniedPath + "/poll", "POST", {})).json()).toEqual({
          status: "denied",
        });
        expect((await api.send(deniedPath + "/finish", "POST", {})).status).toBe(404);
        expect(qrSigns).toBe(0);
        expect(clears).toBe(1);
        expect((await (await api.send("/api/vidaas/status")).json()).bound).toBe(false);
        // Explicit cancellation clears the provider and invalidates subsequent polling.
        qrStatus = "pending";
        const cancelled = await prepare();
        const cancelledPath = "/api/vidaas/attempts/" + (await cancelled.json()).attemptId;
        expect((await api.send(cancelledPath + "/begin", "POST", { reviewed: true })).status).toBe(
          200,
        );
        expect((await api.send(cancelledPath, "DELETE")).status).toBe(200);
        expect((await api.send(cancelledPath + "/poll", "POST", {})).status).toBe(404);
        expect(clears).toBe(2);
      }
      const abandoned = await prepare();
      expect(abandoned.status).toBe(201);
      const abandonedPath = "/api/vidaas/attempts/" + (await abandoned.json()).attemptId;
      if (!selfEnrollment) {
        config = { ...config, trust: { ...trust, crls: [Buffer.from(fixture.revoked, "base64")] } };
        expect((await api.send(abandonedPath + "/preview")).status).toBe(409);
        config = { ...config, trust };
      }
      if (!selfEnrollment) {
        // A provider may complete the cryptographic signature after offline trust is replaced.
        const signingStarted = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        onSign = () => {
          signingStarted.resolve();
          return resume.promise;
        };
        expect((await api.send(abandonedPath + "/begin", "POST", { reviewed: true })).status).toBe(
          200,
        );
        const pending = api.send(abandonedPath + "/finish", "POST", {
          credentialId: "synthetic-credential",
        });
        try {
          await Promise.race([
            signingStarted.promise,
            pending.then(() => {
              throw new Error("Signature completed before the mock gate.");
            }),
          ]);
          expect((await prepare()).status).toBe(409);
          config = {
            ...config,
            trust: { ...trust, crls: [Buffer.from(fixture.revoked, "base64")] },
          };
        } finally {
          resume.resolve();
        }
        expect((await pending).status).toBe(409);
        expect(
          (await (await api.send("/api/patient-documents?patientId=" + patient.id)).json())
            .patientDocuments,
        ).toHaveLength(0);
        config = { ...config, trust };
        calls = 0;
        onSign = undefined;
      }
      const response = await prepare();
      expect(response.status).toBe(201);
      const attempt = "/api/vidaas/attempts/" + (await response.json()).attemptId;
      expect((await api.send(abandonedPath + "/preview")).status).toBe(404);
      if (Bun.which("pdftotext")) {
        const preview = await api.send(attempt + "/preview");
        const pdfDir = mkdtempSync(join(tmpdir(), "pluma-vidaas-pdf-"));
        const pdfPath = join(pdfDir, "preview.pdf");
        try {
          writeFileSync(pdfPath, new Uint8Array(await preview.arrayBuffer()));
          const decoded = Bun.spawnSync(["pdftotext", pdfPath, "-"]);
          expect(decoded.exitCode).toBe(0);
          const text = decoded.stdout.toString();
          for (const expected of [
            "Synthetic Clinic",
            "Synthetic Address",
            "555-0100",
            "Synthetic Footer",
            "CRM-SP 12345",
          ]) {
            expect(text).toContain(expected);
          }
        } finally {
          rmSync(pdfDir, { recursive: true, force: true });
        }
      }
      expect((await api.send(attempt + "/preview", "GET", undefined, "")).status).toBe(401);
      expect((await api.send(attempt + "/preview")).status).toBe(200);
      expect((await api.send(attempt + "/begin", "POST", { reviewed: false })).status).toBe(400);
      expect(calls).toBe(0);
      const began = await api.send(attempt + "/begin", "POST", { reviewed: true });
      expect(began.status).toBe(200);
      expect(await began.json()).toMatchObject(
        qr ? { kind: "qr", payload: "synthetic:authorization:do-not-scan" } : { kind: "redirect" },
      );
      expect((await api.send(attempt + "/begin", "POST", { reviewed: true })).status).toBe(409);
      if (qr) {
        expect((await api.send(attempt + "/poll", "POST", {}, "")).status).toBe(401);
        expect((await api.send(attempt + "/finish", "POST", {})).status).toBe(409);
        expect(await (await api.send(attempt + "/poll", "POST", {})).json()).toEqual({
          status: "pending",
        });
        qrStatus = "authorized";
        expect(await (await api.send(attempt + "/poll", "POST", {})).json()).toEqual({
          status: "pending",
        });
        expect(polls).toBe(2);
        await Bun.sleep(2100);
        expect(await (await api.send(attempt + "/poll", "POST", {})).json()).toEqual({
          status: "authorized",
        });
        expect(
          (await api.send(attempt + "/finish", "POST", { credentialId: "injected" })).status,
        ).toBe(409);
        expect(qrSigns).toBe(0);
      }
      const signed = await api.send(
        attempt + "/finish",
        "POST",
        qr ? {} : { credentialId: "synthetic-credential" },
      );
      expect(signed.status).toBe(201);
      const result = await signed.json();
      expect(calls).toBe(qr ? 0 : 3);
      expect(discoveries).toBe(selfEnrollment ? 1 : 0);
      if (qr) {
        expect(qrSigns).toBe(1);
        expect(clears).toBe(3);
      }
      expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
        available: true,
        vidaasRequiresCpf: false,
        bound: true,
      });
      const file = await api.send("/api/patient-documents/" + result.documentId + "/file");
      expect(file.status).toBe(200);
      const fileBytes = Buffer.from(await file.arrayBuffer());
      const extracted = await extractClinicalPdfSignature(fileBytes);
      expect(extracted.sha256).toBe(result.sha256);
      const print = await api.send(
        "/api/patient-documents/" + result.documentId + "/file?view=signed",
      );
      expect(print.status).toBe(200);
      expect(print.headers.get("Content-Type")).toBe("application/pdf");
      expect(print.headers.get("Content-Disposition")).toStartWith("inline;");
      expect(print.headers.get("Cache-Control")).toBe("no-store");
      expect(Buffer.from(await print.arrayBuffer()).equals(fileBytes)).toBe(true);
      expect(
        (await api.send(attempt + "/finish", "POST", { credentialId: "synthetic-credential" }))
          .status,
      ).toBe(404);
      expect((await prepare()).status).toBe(409);
      const docs = (await (await api.send("/api/patient-documents?patientId=" + patient.id)).json())
        .patientDocuments;
      expect(docs).toHaveLength(2);
      const archived = docs.find((d: { id: string }) => d.id === result.documentId);
      expect(archived.signedPdf.sha256).toBe(result.sha256);
      expect(archived.signedPdf.sourceOrigin).toBe("clinical_record");
      expect(docs.some((d: { id: string }) => d.id === archived.signedPdf.evidenceDocumentId)).toBe(
        true,
      );
      const evidenceResponse = await api.send(
        "/api/patient-documents/" + archived.signedPdf.evidenceDocumentId + "/file?view=signed",
      );
      expect(evidenceResponse.status).toBe(200);
      expect(evidenceResponse.headers.get("Content-Type")).toBe("application/octet-stream");
      expect(evidenceResponse.headers.get("Content-Disposition")).toStartWith("attachment;");
      expect(JSON.parse(await evidenceResponse.text()).professionalRegistration).toBe(
        selfEnrollment ? "self-declared" : "operator-configured",
      );
      await api.runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (s) =>
          s.withVault((v) => Effect.sync(() => validateNativeGraph(v))),
        ),
      );
      const archiveDir = join(api.directory, "signed-clinical");
      expect(
        (
          await api.send("/api/vault/backup-policy", "PATCH", {
            enabled: true,
            intervalMinutes: 60,
            intervalEnabled: false,
            afterConsultation: true,
            directory: archiveDir,
            mirrorDirectories: [],
            clinicalArchive: { transcripts: false, drafts: false, scheduling: false },
          })
        ).status,
      ).toBe(200);
      const queued = await api.runtime.runPromise(
        Effect.flatMap(NativeBackupService, (s) => s.scheduled),
      );
      if (!queued) throw new Error("Missing clinical archive job");
      const job = await api.runtime.runPromise(
        Effect.flatMap(NativeJobsService, (s) =>
          s.await(Schema.decodeUnknownSync(NativeActorSchema)(session.user), queued.id),
        ),
      );
      expect(job.status).toBe("succeeded");
      const manifest = readdirSync(archiveDir).find((name) => name.endsWith(".plumaclinical"));
      if (!manifest) throw new Error("Missing archive manifest");
      const blobs = new Map<string, Buffer[]>();
      await verifyClinicalArchive(join(archiveDir, manifest), nativeSyntheticPassphrase, {
        blob: (id, chunk) => {
          const chunks = blobs.get(id) ?? [];
          chunks.push(Buffer.from(chunk));
          blobs.set(id, chunks);
        },
      });
      expect(Buffer.concat(blobs.get(result.documentId) ?? []).equals(fileBytes)).toBe(true);
      expect(blobs.has(archived.signedPdf.evidenceDocumentId)).toBe(true);
      const amended = await api.send(endpoint + "/" + draft.id, "PATCH", {
        expectedUpdatedAt: approved.updatedAt,
        approval: { action: "amend", reason: "Synthetic amendment" },
        contentJson: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Synthetic amended content" }] },
          ],
        },
      });
      expect(amended.status).toBe(200);
      const revised = (await amended.json()).document;
      expect(
        (
          await api.send("/api/vidaas/prepare", "POST", {
            ...input,
            expectedUpdatedAt: revised.updatedAt,
            cpf: "12345678901",
          })
        ).status,
      ).toBe(503);
      const revisedPrepare = await api.send("/api/vidaas/prepare", "POST", {
        ...input,
        expectedUpdatedAt: revised.updatedAt,
      });
      expect(revisedPrepare.status).toBe(201);
      const staleAttempt = "/api/vidaas/attempts/" + (await revisedPrepare.json()).attemptId;
      expect(
        (
          await api.send(endpoint + "/" + draft.id, "PATCH", {
            expectedUpdatedAt: revised.updatedAt,
            approval: { action: "amend", reason: "Second synthetic amendment" },
            contentJson: {
              type: "doc",
              content: [
                { type: "paragraph", content: [{ type: "text", text: "Synthetic revised again" }] },
              ],
            },
          })
        ).status,
      ).toBe(200);
      expect((await api.send(staleAttempt + "/begin", "POST", { reviewed: true })).status).toBe(
        409,
      );
      expect(calls).toBe(qr ? 0 : 3);
      expect((await api.send(staleAttempt, "DELETE")).status).toBe(200);
    } finally {
      await api.close();
    }
  },
  30000,
);

test("local certificate signing enrolls once without a commercial integration channel", async () => {
  const certificate = Buffer.from(fixture.leaf, "base64");
  const cert = new X509Certificate(certificate);
  const fingerprint = createHash("sha256").update(certificate).digest("hex");
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const trust = {
    roots: [Buffer.from(fixture.root, "base64")],
    intermediates: [],
    crls: [Buffer.from(fixture.fresh, "base64")],
  };
  const openssl = process.platform === "win32" ? undefined : (Bun.which("openssl") ?? undefined);
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
    localSigningAdapter: {
      available: () => true,
      list: () =>
        Promise.resolve([
          {
            fingerprint,
            subject: cert.subject,
            expiresAt: new Date(cert.validTo).toISOString(),
            certificate,
          },
        ]),
      sign: (id, attrs) => {
        expect(id).toBe(fingerprint);
        return Promise.resolve(sign("sha256", attrs, key));
      },
      trust: () => Promise.resolve(trust),
      a1: {
        available: () => true,
        unlock: (password) => unlockA1(password, openssl),
        unlockFile: (password, encoded) => unlockA1File(password, encoded, openssl),
      },
    },
  });
  try {
    expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
      available: false,
      windows: true,
      a1: true,
      serpro: true,
      bound: false,
    });
    const proxiedStatus = await fetch(api.origin + "/api/vidaas/status", {
      headers: { Cookie: api.cookie, Origin: api.origin, "X-Forwarded-For": "192.0.2.10" },
    });
    expect(await proxiedStatus.json()).toMatchObject({
      windows: false,
      a1: false,
      pkcs11: false,
      serpro: false,
    });
    expect((await api.send("/api/vidaas/certificates", "POST", {})).status).toBe(403);
    const unrelated = await (
      await api.send("/api/vidaas/certificates", "POST", { cpf: "12345678901" })
    ).json();
    expect(unrelated.certificates).toEqual([]);
    const listed = await (
      await api.send("/api/vidaas/certificates", "POST", { cpf: "12345678909" })
    ).json();
    expect(listed.certificates).toHaveLength(1);
    expect(listed.certificates[0].fingerprint).toBe(fingerprint);
    expect(listed.certificates[0].certificate).toBeUndefined();
    const patient = await api.patient();
    const started = await (
      await api.send("/api/consultations/start", "POST", { patientId: patient.id })
    ).json();
    const endpoint = "/api/encounters/" + started.consultation.id + "/documents";
    const draft = (
      await (
        await api.send(endpoint, "POST", {
          title: "Synthetic local document",
          contentJson: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "SYNTHETIC_SIGNING_TEST" }] },
            ],
          },
        })
      ).json()
    ).document;
    const approved = (
      await (
        await api.send(endpoint + "/" + draft.id, "PATCH", {
          expectedUpdatedAt: draft.updatedAt,
          approval: { action: "certify", reason: "Revisão clínica final" },
        })
      ).json()
    ).document;
    const input = {
      provider: "windows",
      kind: "encounterDocument",
      sourceId: draft.id,
      expectedUpdatedAt: approved.updatedAt,
      pdfBase64: fixture.pdfBase64,
    };
    const invalid = await api.send("/api/vidaas/prepare", "POST", { ...input, cpf: "12345678901" });
    expect(invalid.status).toBe(201);
    expect(
      (
        await api.send(
          "/api/vidaas/attempts/" + (await invalid.json()).attemptId + "/finish-local",
          "POST",
          {
            provider: "windows",
            reviewed: true,
            fingerprint,
          },
        )
      ).status,
    ).toBe(409);
    expect((await (await api.send("/api/vidaas/status")).json()).bound).toBe(false);
    const external = await api.send("/api/vidaas/prepare", "POST", {
      ...input,
      cpf: "12345678909",
    });
    expect(external.status).toBe(201);
    const externalAttempt = "/api/vidaas/attempts/" + (await external.json()).attemptId;
    const externalPreview = await api.send(externalAttempt + "/preview?view=inline");
    expect(externalPreview.status).toBe(200);
    expect(externalPreview.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(externalPreview.headers.get("Content-Disposition")).toContain("attachment");
    expect((await api.send(externalAttempt, "DELETE")).status).toBe(200);
    const prepared = await api.send("/api/vidaas/prepare", "POST", {
      provider: input.provider,
      kind: input.kind,
      sourceId: input.sourceId,
      expectedUpdatedAt: input.expectedUpdatedAt,
      cpf: "12345678909",
    });
    expect(prepared.status).toBe(201);
    const attempt = "/api/vidaas/attempts/" + (await prepared.json()).attemptId;
    const inlinePreview = await api.send(attempt + "/preview?view=inline");
    const downloadPreview = await api.send(attempt + "/preview");
    expect(inlinePreview.status).toBe(200);
    expect(inlinePreview.headers.get("Content-Type")).toBe("application/pdf");
    expect(inlinePreview.headers.get("Cache-Control")).toBe("no-store");
    expect(inlinePreview.headers.get("Content-Disposition")).toContain("inline");
    expect(downloadPreview.headers.get("Content-Disposition")).toContain("attachment");
    expect(await inlinePreview.bytes()).toEqual(await downloadPreview.bytes());
    expect((await fetch(api.origin + attempt + "/preview?view=inline")).status).toBe(401);
    const result = await api.send(attempt + "/finish-local", "POST", {
      provider: "windows",
      reviewed: true,
      fingerprint,
    });
    expect(result.status).toBe(201);
    const document = await result.json();
    const pdf = await extractClinicalPdfSignature(
      new Uint8Array(
        await (
          await api.send("/api/patient-documents/" + document.documentId + "/file")
        ).arrayBuffer(),
      ),
    );
    expect(pdf.sha256).toBe(document.sha256);
    expect((await (await api.send("/api/vidaas/status")).json()).bound).toBe(true);
    const amended = (
      await (
        await api.send(endpoint + "/" + draft.id, "PATCH", {
          expectedUpdatedAt: approved.updatedAt,
          approval: { action: "amend", reason: "Synthetic correction" },
          contentJson: {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Synthetic amended" }] },
            ],
          },
        })
      ).json()
    ).document;
    expect(
      (
        await api.send("/api/vidaas/prepare", "POST", {
          ...input,
          expectedUpdatedAt: amended.updatedAt,
          cpf: "12345678901",
        })
      ).status,
    ).toBe(403);
    const executable = Bun.which("openssl");
    if (!executable) throw new Error("OpenSSL required for synthetic A1 signing");
    const keyPath = join(api.directory, "synthetic-a1-key.pem"),
      certPath = join(api.directory, "synthetic-a1-cert.pem"),
      p12Path = join(api.directory, "synthetic-a1.p12");
    writeFileSync(keyPath, key.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    writeFileSync(certPath, cert.toString());
    const generated = Bun.spawnSync([
      executable,
      "pkcs12",
      "-export",
      "-inkey",
      keyPath,
      "-in",
      certPath,
      "-out",
      p12Path,
      "-passout",
      "pass:synthetic-only",
    ]);
    expect(generated.exitCode).toBe(0);
    const pkcs12Base64 = readFileSync(p12Path).toString("base64");
    const next = await api.send("/api/vidaas/prepare", "POST", {
      ...input,
      provider: "a1",
      expectedUpdatedAt: amended.updatedAt,
    });
    expect(next.status).toBe(201);
    const nextPath = "/api/vidaas/attempts/" + (await next.json()).attemptId;
    const payload = { provider: "a1", reviewed: true, password: "synthetic-only", pkcs12Base64 };
    const resultA1 = await api.send(nextPath + "/finish-local", "POST", payload);
    expect(resultA1.status).toBe(201);
    const documentA1 = await resultA1.json();
    const pdfA1 = await extractClinicalPdfSignature(
      new Uint8Array(
        await (
          await api.send("/api/patient-documents/" + documentA1.documentId + "/file")
        ).arrayBuffer(),
      ),
    );
    expect(pdfA1.sha256).toBe(documentA1.sha256);
    expect((await api.send(nextPath + "/finish-local", "POST", payload)).status).toBe(404);
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (s) =>
        s.withVault((v) => Effect.sync(() => validateNativeGraph(v))),
      ),
    );
  } finally {
    await api.close();
  }
}, 30000);

test("VIDaaS commissioning config permits explicit self-enrollment and automatic trust, rejects partial trust and duplicate identities", () => {
  const dir = mkdtempSync(join(tmpdir(), "pluma-vidaas-config-"));
  try {
    const file = join(dir, "config.json");
    const base = { channel: "test", callbackUri: "https://example.invalid/vidaas" };
    const read = (value: unknown) => {
      writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
      return readVidaasConfiguration(file);
    };
    expect(read(base)).toBeNull();
    expect(read({ ...base, selfEnrollment: true })).toEqual({
      ...base,
      selfEnrollment: true,
      physicians: [],
    });
    expect(read({ ...base, selfEnrollment: true, roots: [] })).toBeNull();
    expect(
      read({ ...base, selfEnrollment: true, callbackUri: "http://example.invalid" }),
    ).toBeNull();
    const identity = { vaultId: "test", userId: "user-1", cpf: "12345678909", crm: "CRM-SP 12345" };
    expect(read({ ...base, physicians: [identity] })).toEqual({
      ...base,
      selfEnrollment: false,
      physicians: [identity],
    });
    expect(read({ ...base, physicians: [identity, { ...identity, userId: "user-2" }] })).toBeNull();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("completed consultation signing binds the revision, retains the prior PDF and discloses reviewed AI", async () => {
  const certificate = Buffer.from(fixture.leaf, "base64");
  const fingerprint = createHash("sha256").update(certificate).digest("hex");
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const trust = {
    roots: [Buffer.from(fixture.root, "base64")],
    intermediates: [],
    crls: [Buffer.from(fixture.fresh, "base64")],
  };
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
    localSigningAdapter: {
      available: () => true,
      list: async () => [
        {
          fingerprint,
          subject: "Synthetic",
          expiresAt: new X509Certificate(certificate).validTo,
          certificate,
        },
      ],
      sign: async (_id, attributes) => sign("sha256", attributes, key),
      trust: async () => trust,
    },
  });
  try {
    const patient = await api.patient();
    const started = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
    expect(started.status).toBe(201);
    let { consultation } = await started.json();
    const endpoint = "/api/consultations/" + consultation.id;
    const prepare = () =>
      api.send("/api/vidaas/prepare", "POST", {
        provider: "windows",
        cpf: "12345678909",
        kind: "consultation",
        sourceId: consultation.id,
        expectedUpdatedAt: consultation.updatedAt,
        aiAssistanceDisclosed: true,
        padesProfile: "pades-etsi",
      });
    expect((await prepare()).status).toBe(409);
    const complete = async (assessment: string) => {
      const saved = await api.send(endpoint, "PATCH", {
        expectedUpdatedAt: consultation.updatedAt,
        reasonForEncounter: "Queixa fictícia",
        assessment,
        plan: "Conduta fictícia",
      });
      expect(saved.status).toBe(200);
      ({ consultation } = await saved.json());
      const completed = await api.send(endpoint + "/complete", "POST", {
        expectedUpdatedAt: consultation.updatedAt,
      });
      expect(completed.status).toBe(200);
      ({ consultation } = await completed.json());
    };
    const reopen = async () => {
      const response = await api.send(endpoint + "/reopen", "POST", {
        expectedUpdatedAt: consultation.updatedAt,
        reason: "Correção clínica fictícia",
      });
      expect(response.status).toBe(200);
      ({ consultation } = await response.json());
    };
    const preparePath = async () => {
      const response = await prepare();
      expect(response.status).toBe(201);
      return "/api/vidaas/attempts/" + (await response.json()).attemptId;
    };
    const finish = (path: string) =>
      api.send(path + "/finish-local", "POST", {
        provider: "windows",
        reviewed: true,
        fingerprint,
      });
    await complete("Avaliação inicial");
    const first = await finish(await preparePath());
    expect(first.status).toBe(201);
    const firstResult = await first.json();
    const file = async (id: string) =>
      Buffer.from(await (await api.send("/api/patient-documents/" + id + "/file")).arrayBuffer());
    const original = await file(firstResult.documentId);
    const filePath = "/api/patient-documents/" + firstResult.documentId + "/file";
    expect((await api.send(filePath + "?sha256=" + "0".repeat(64))).status).toBe(409);
    const exact = await api.send(filePath + "?sha256=" + firstResult.sha256 + "&view=signed");
    expect(exact.status).toBe(200);
    expect(Buffer.from(await exact.arrayBuffer())).toEqual(original);
    expect((await extractClinicalPdfSignature(original)).sha256).toBe(firstResult.sha256);
    expect((await prepare()).status).toBe(409);
    await reopen();
    await complete("Avaliação atualizada");
    const stale = await preparePath();
    await reopen();
    expect((await finish(stale)).status).toBe(409);
    await complete("Avaliação final corrigida");
    const next = await finish(await preparePath());
    expect(next.status).toBe(201);
    const nextResult = await next.json();
    const docs = (await (await api.send("/api/patient-documents?patientId=" + patient.id)).json())
      .patientDocuments;
    const prior = docs.find((d: { id: string }) => d.id === firstResult.documentId);
    const addendum = docs.find((d: { id: string }) => d.id === nextResult.documentId);
    expect(addendum.signedPdf).toMatchObject({
      sourceKind: "consultation",
      sourceId: consultation.id,
      sourceUpdatedAt: consultation.updatedAt,
      aiAssistanceDisclosed: true,
      previousSignedPdfSha256: firstResult.sha256,
      previousSourceHead: prior.signedPdf.sourceHead,
    });
    expect(addendum.consultationId).toBe(consultation.id);
    expect(await file(firstResult.documentId)).toEqual(original);
    expect((await extractClinicalPdfSignature(await file(nextResult.documentId))).sha256).toBe(
      nextResult.sha256,
    );
  } finally {
    await api.close();
  }
}, 30000);

test("Settings local signing test verifies a fictitious PDF without writing vault facts or binding identities", async () => {
  const certificate = Buffer.from(fixture.leaf, "base64");
  const fingerprint = createHash("sha256").update(certificate).digest("hex");
  const key = createPrivateKey({
    key: Buffer.from(fixture.testPrivateKey, "base64"),
    format: "der",
    type: "pkcs8",
  });
  const trust = {
    roots: [Buffer.from(fixture.root, "base64")],
    intermediates: [],
    crls: [Buffer.from(fixture.fresh, "base64")],
  };
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => null,
    crm: "CRM-SP 12345",
    localSigningAdapter: {
      available: () => true,
      list: async () => [
        {
          fingerprint,
          subject: "Synthetic",
          expiresAt: new X509Certificate(certificate).validTo,
          certificate,
        },
      ],
      sign: async (_id, attributes) => sign("sha256", attributes, key),
      trust: async () => trust,
    },
  });
  try {
    const identity = () =>
      api.runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (service) =>
          service.withVault((vault) =>
            Effect.sync(() =>
              readLocalAuthState(vault).state.users.map(({ id, signingIdentity }) => ({
                id,
                signingIdentity,
              })),
            ),
          ),
        ),
      );
    const beforeIdentity = await identity();
    expect(beforeIdentity.every((user) => !user.signingIdentity)).toBe(true);
    const patients = await (await api.send("/api/patients")).json();
    expect(patients.patients).toEqual([]);
    const beforeFacts = await api.clinicalFacts();
    const response = await api.send("/api/vidaas/smoke-local", "POST", {
      cpf: "12345678909",
      method: { provider: "windows", reviewed: true, fingerprint },
    });
    expect(response.status).toBe(200);
    const result = await response.json();
    const pdf = Buffer.from(result.pdfBase64, "base64");
    const parsed = await extractClinicalPdfSignature(pdf);
    expect(parsed.sha256).toBe(result.sha256);
    await verifyExternalClinicalPades(parsed.content, parsed.cms, "12345678909", async () => trust);
    const tampered = Buffer.from(parsed.content);
    tampered[10] = tampered[10]! ^ 1;
    await expect(
      verifyExternalClinicalPades(tampered, parsed.cms, "12345678909", async () => trust),
    ).rejects.toThrow();
    const afterFacts = await api.clinicalFacts();
    expect(afterFacts).toEqual(beforeFacts);
    expect(await identity()).toEqual(beforeIdentity);
    expect((await (await api.send("/api/patients")).json()).patients).toEqual([]);
  } finally {
    await api.close();
  }
}, 30000);
