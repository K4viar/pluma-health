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
import { readdirSync } from "node:fs";
import { NativeBackupService } from "@medsuite/server-runtime/native-backup";
import { NativeJobsService } from "@medsuite/server-runtime/native-jobs";
import { NativeActorSchema } from "@medsuite/contracts/native-patient";
import { verifyClinicalArchive } from "@medsuite/vault-store";
import { VaultLifecycleService } from "@medsuite/server-runtime/vault";
import { validateNativeGraph } from "@medsuite/projections/integrity";
import { extractClinicalPdfSignature } from "@medsuite/vault-crypto/clinical-pdf";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";
import type { VidaasConfiguration } from "../src/native-vidaas-config";
import fixture from "./fixtures/synthetic-pades.json";

test("VIDaaS API binds approved revision, requires review and archives an immutable PDF and validation evidence", async () => {
  let config: VidaasConfiguration | null = null;
  const api = await createNativeHttpFixture(undefined, undefined, {
    configuration: () => config,
    crm: "CRM-SP 12345",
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
    const info = {
      subjectIdentification: { identificationType: "CPF", identificationKey: "12345678909" },
      certificateInformation: { encodedX509: cert.toString(), fingerprint256: cert.fingerprint256 },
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
      return Promise.resolve(
        Response.json({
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
        }),
      );
    };
    config = {
      channel: "test",
      callbackUri: "https://example.invalid/callback",
      physicians: [{ vaultId, userId: session.user.id, cpf: "12345678909", crm: "CRM-SP 12345" }],
      trust: {
        roots: [Buffer.from(fixture.root, "base64")],
        intermediates: [],
        crls: [Buffer.from(fixture.fresh, "base64")],
      },
      fetcher,
    };
    expect((await (await api.send("/api/vidaas/status")).json()).available).toBe(true);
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
    const prepare = () =>
      api.send("/api/vidaas/prepare", "POST", { ...input, expectedUpdatedAt: approved.updatedAt });
    const response = await prepare();
    expect(response.status).toBe(201);
    const attempt = "/api/vidaas/attempts/" + (await response.json()).attemptId;
    expect((await api.send(attempt + "/preview", "GET", undefined, "")).status).toBe(401);
    expect((await api.send(attempt + "/preview")).status).toBe(200);
    expect((await api.send(attempt + "/begin", "POST", { reviewed: false })).status).toBe(400);
    expect(calls).toBe(0);
    expect((await api.send(attempt + "/begin", "POST", { reviewed: true })).status).toBe(200);
    expect((await api.send(attempt + "/begin", "POST", { reviewed: true })).status).toBe(409);
    const signed = await api.send(attempt + "/finish", "POST", {
      credentialId: "synthetic-credential",
    });
    expect(signed.status).toBe(201);
    const result = await signed.json();
    expect(calls).toBe(3);
    const file = await api.send("/api/patient-documents/" + result.documentId + "/file");
    expect(file.status).toBe(200);
    const fileBytes = Buffer.from(await file.arrayBuffer());
    const extracted = await extractClinicalPdfSignature(fileBytes);
    expect(extracted.sha256).toBe(result.sha256);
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
    const manifest = readdirSync(archiveDir).find((name) => name.endsWith(".pepclinical"));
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
    expect((await api.send(staleAttempt + "/begin", "POST", { reviewed: true })).status).toBe(409);
    expect(calls).toBe(3);
    expect((await api.send(staleAttempt, "DELETE")).status).toBe(200);
  } finally {
    await api.close();
  }
}, 30000);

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
    },
  });
  try {
    expect(await (await api.send("/api/vidaas/status")).json()).toMatchObject({
      available: false,
      windows: true,
      serpro: true,
      bound: false,
    });
    const listed = await (await api.send("/api/vidaas/certificates")).json();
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
    const prepared = await api.send("/api/vidaas/prepare", "POST", {
      ...input,
      cpf: "12345678909",
    });
    expect(prepared.status).toBe(201);
    const attempt = "/api/vidaas/attempts/" + (await prepared.json()).attemptId;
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
    const next = await api.send("/api/vidaas/prepare", "POST", {
      ...input,
      expectedUpdatedAt: amended.updatedAt,
    });
    expect(next.status).toBe(201);
    const nextPath = "/api/vidaas/attempts/" + (await next.json()).attemptId;
    expect(
      (
        await api.send(nextPath + "/finish-local", "POST", {
          provider: "windows",
          reviewed: true,
          fingerprint,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api.send(nextPath + "/finish-local", "POST", {
          provider: "windows",
          reviewed: true,
          fingerprint,
        })
      ).status,
    ).toBe(404);
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (s) =>
        s.withVault((v) => Effect.sync(() => validateNativeGraph(v))),
      ),
    );
  } finally {
    await api.close();
  }
}, 30000);
