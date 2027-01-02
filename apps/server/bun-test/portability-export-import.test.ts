import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { prepareSystemAudit } from "@pluma/clinical-facts/system-audit";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { CalculatorId, ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import {
  historicalPdfImportCommitOutputSchema,
  historicalPdfImportPreviewOutputSchema,
  historicalPdfReassociateCommitOutputSchema,
  historicalPdfReassociatePreviewOutputSchema,
  patientImportApplyOutputSchema,
  patientImportPreviewOutputSchema,
} from "@pluma/contracts/patient-import";
import { validateDeltaGraph, validateNativeVaultOnOpen } from "@pluma/projections/integrity";
import { nativeSystemAuditReducer, nativeVaultReducer } from "@pluma/projections/system-audit";
import {
  applyPatientImport,
  commitHistoricalPdfImport,
  commitHistoricalPdfReassociation,
  previewHistoricalPdfImport,
  previewHistoricalPdfReassociation,
  previewPatientImport,
} from "@pluma/server-runtime/patient-import";
import { ClinicalContext } from "../../../packages/server-runtime/src/native-clinical/context";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import {
  applyDelta,
  createVault,
  exportDelta,
  inspectDelta,
  openVault,
  VaultError,
} from "@pluma/vault-store";
import { restoreNativeCopy } from "../src/native-maintenance";
import {
  readJson,
  extractCookie,
  createNativeHttpFixture,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";

const sessionUserOutputSchema = Schema.Struct({ user: NativeActorSchema });
const patientListTotalSchema = Schema.Struct({ total: Schema.Number });

function testCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseZip(zip: Uint8Array) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, Uint8Array>();

  let eocdOffset = -1;
  for (let i = zip.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  expect(eocdOffset).toBeGreaterThanOrEqual(0);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  let cdCursor = view.getUint32(eocdOffset + 16, true);
  for (let i = 0; i < totalEntries; i++) {
    expect(view.getUint32(cdCursor, true)).toBe(0x02014b50);
    expect(view.getUint16(cdCursor + 10, true)).toBe(0);
    const expectedCrc = view.getUint32(cdCursor + 16, true);
    const size = view.getUint32(cdCursor + 20, true);
    const nameLen = view.getUint16(cdCursor + 28, true);
    const extraLen = view.getUint16(cdCursor + 30, true);
    const commentLen = view.getUint16(cdCursor + 32, true);
    const localOffset = view.getUint32(cdCursor + 42, true);
    const name = decoder.decode(zip.subarray(cdCursor + 46, cdCursor + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const data = zip.subarray(dataStart, dataStart + size);
    expect(testCrc32(data)).toBe(expectedCrc);
    entries.set(name, data);
    cdCursor += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function sha256Hex(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("portability export and import routes", () => {
  test("exports v2 charts with recipient redaction and byte-identical signed PDF+P7S ZIP bundles", async () => {
    const fixture = await createNativeHttpFixture({ freshVault: true });
    try {
      const patient = await fixture.patient("93541134780");

      const { consultation } = await fixture.read(
        consultationOutputSchema,
        201,
        "/api/consultations/start",
        "POST",
        {
          patientId: patient.id,
          title: "Consulta de portabilidade",
        },
      );

      const labRes = await fixture.send(`/api/patients/${patient.id}/labs`, "POST", {
        requestId: crypto.randomUUID(),
        consultationId: consultation.id,
        analyte: "creatinine",
        value: 1.1,
        unit: "mg/dL",
        measuredAt: "2026-12-10",
      });
      expect(labRes.status).toBe(201);

      const pdfBytes = Buffer.from("%PDF-1.4\n%synthetic signed pdf bytes\n%%EOF\n", "utf8");
      const p7sBytes = Buffer.from([0x30, 0x82, 0x00, 0x0c, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86]);
      const pdfSha = sha256Hex(pdfBytes);
      const p7sSha = sha256Hex(p7sBytes);
      const audioBytes = Buffer.from("SYNTHETIC_AUDIO_STREAM_BYTES", "utf8");

      const scoreId = crypto.randomUUID();
      const docSourceId = crypto.randomUUID();
      const consentDocId = crypto.randomUUID();
      const pdfDocId = crypto.randomUUID();
      const p7sDocId = crypto.randomUUID();
      const audioDocId = crypto.randomUUID();
      const now = new Date().toISOString();
      const sourceHead = "B".repeat(43);

      const sessionRes = await fixture.send("/api/session");
      const { user } = await readJson(sessionUserOutputSchema, sessionRes);

      await fixture.runtime.runPromise(
        Effect.flatMap(NativeClinicalService, (clinical) =>
          clinical.perform(user, (repo) => {
            repo.workspaceOps.upsertExtendedProfile(patient.id, {
              expectedUpdatedAt: repo.workspaceOps.getExtendedProfile(patient.id).updatedAt,
              acquisitionChannel: "Instagram",
              acquisitionDetails: "Campanha clínica X",
              familyHistory: "Diabetes tipo 2 paterno",
              consentNotes: "TCLE assinado",
              companions: [
                { name: "Cônjuge Sintético", relationship: "Cônjuge", phone: "11999990000" },
              ],
              vaccines: [
                {
                  id: crypto.randomUUID(),
                  name: "Hepatite B",
                  dose: "3ª dose",
                  administeredOn: "2025-06-15",
                  notes: "Carteirinha conferida",
                },
              ],
            });

            repo.context.save(
              "acceptedScore",
              scoreId,
              {
                factType: "accepted_score",
                scoreId,
                encounterId: Schema.decodeUnknownSync(EncounterId)(consultation.id),
                patientId: Schema.decodeUnknownSync(PatientId)(patient.id),
                calculatorId: Schema.decodeUnknownSync(CalculatorId)("chadsvasc"),
                calculatorName: "CHA₂DS₂-VASc",
                calculatorVersion: "1.0.0",
                inputs: {},
                scoreDisplay: "1 ponto",
                numericScore: 1,
                category: "Baixo-intermediário",
                severity: "low",
                interpretation: "Individualizar.",
                engineStamp: {
                  engine: "medcalc-lean",
                  engineVersion: "1.0.0",
                  computedAt: now,
                },
                references: [],
                acceptedByClinicianId: Schema.decodeUnknownSync(ClinicianId)(user.id),
                acceptedAt: now,
              },
              { scoreId },
              { reason: "Escore sintético aceito" },
            );

            repo.context.save(
              "encounterDocument",
              docSourceId,
              {
                id: docSourceId,
                patientId: patient.id,
                consultationId: consultation.id,
                title: "Relatório clínico",
                kind: "report",
                templateId: null,
                contentJson: {
                  type: "doc",
                  content: [
                    { type: "paragraph", content: [{ type: "text", text: "Texto sintético." }] },
                  ],
                },
                renderedHtml: "<p>Texto sintético.</p>",
                createdByUserId: user.id,
                createdAt: now,
                updatedAt: now,
              },
              { docSourceId },
              { reason: "Documento sintético" },
            );

            repo.context.vault.writeBlob(patient.id, p7sDocId, [p7sBytes]);
            repo.context.save(
              "patientDocument",
              p7sDocId,
              {
                id: p7sDocId,
                patientId: patient.id,
                consultationId: consultation.id,
                documentType: "other",
                title: "Assinatura destacada",
                fileName: "receita-assinada.p7s",
                mimeType: "application/pkcs7-signature",
                sizeBytes: p7sBytes.byteLength,
                contentBase64: "",
                resultText: "",
                notes: "",
                createdByUserId: user.id,
                createdAt: now,
                updatedAt: now,
              },
              { p7sDocId },
              { reason: "P7S sintético" },
            );

            repo.context.vault.writeBlob(patient.id, pdfDocId, [pdfBytes]);
            repo.context.save(
              "patientDocument",
              pdfDocId,
              {
                id: pdfDocId,
                patientId: patient.id,
                consultationId: consultation.id,
                documentType: "pdf",
                title: "Receita assinada",
                fileName: "receita-assinada.pdf",
                mimeType: "application/pdf",
                sizeBytes: pdfBytes.byteLength,
                contentBase64: "",
                resultText: "",
                notes: "",
                signedPdf: {
                  provider: "serpro",
                  policyOid: "2.16.76.1.7.1.11.1.3",
                  detachedSignatureDocumentId: p7sDocId,
                  detachedSignature: {
                    id: p7sDocId,
                    sha256: p7sSha,
                    sizeBytes: p7sBytes.byteLength,
                    mimeType: "application/pkcs7-signature",
                  },
                  sourceKind: "encounterDocument",
                  sourceId: docSourceId,
                  sourceHead: repo.context.require("encounterDocument", docSourceId).revision.head,
                  patientHead: patient.revision.head,
                  sha256: pdfSha,
                  contentSha256: pdfSha,
                  certificateSha256: "c".repeat(64),
                  evidenceDocumentId: pdfDocId,
                  signerUserId: user.id,
                  verifiedAt: now,
                },
                createdByUserId: user.id,
                createdAt: now,
                updatedAt: now,
              },
              { pdfDocId },
              { reason: "PDF assinado sintético" },
            );

            const retention = {
              mode: "indefinite" as const,
              justification: "Preservação sintética para teste de exportação.",
            };
            repo.context.vault.writeBlob(patient.id, audioDocId, [audioBytes]);
            repo.context.save(
              "patientDocument",
              audioDocId,
              {
                id: audioDocId,
                patientId: patient.id,
                consultationId: consultation.id,
                documentType: "consultation_audio",
                title: "Gravação da consulta",
                fileName: "audio.opus",
                mimeType: "application/octet-stream",
                sizeBytes: audioBytes.byteLength,
                contentBase64: "",
                resultText: "",
                notes: "",
                audioArchive: {
                  consentDocumentId: consentDocId,
                  format: "opus-16",
                  attested: true,
                  retention,
                  policyVersion: 1,
                  attestedAt: now,
                  streamId: crypto.randomUUID(),
                  pcmBytes: 1024,
                  pcmSha256: sourceHead,
                  archiveSha256: sourceHead,
                },
                archiveGovernance: {
                  retention,
                  legalHold: null,
                },
                createdByUserId: user.id,
                createdAt: now,
                updatedAt: now,
              },
              { audioDocId },
              { reason: "Áudio sintético" },
            );
          }),
        ),
      );

      const post = (path: string, body: unknown) => fixture.send(path, "POST", body);

      const patientChart = await readJson(
        chartExportSchema,
        post(`/api/exports/patients/${patient.id}/chart`, {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Cópia solicitada pelo paciente",
          recipient: "patient",
        }),
        200,
      );
      expect(patientChart.schemaVersion).toBe(2);
      expect(patientChart.recipient).toBe("patient");
      expect(patientChart.auditEvents).toEqual([]);
      expect(patientChart.extendedProfile?.acquisitionChannel).toBe("");
      expect(patientChart.extendedProfile?.acquisitionDetails).toBe("");
      expect(patientChart.extendedProfile?.companions[0]?.phone).toBe("");
      expect(patientChart.extendedProfile?.vaccines[0]?.name).toBe("Hepatite B");
      expect(patientChart.labResults).toHaveLength(1);
      expect(patientChart.acceptedScores).toHaveLength(1);
      expect(
        patientChart.patientDocuments.find((doc) => doc.id === audioDocId)?.contentBase64,
      ).toBe("");
      expect(patientChart.redactionReport.map((r) => r.section)).toEqual(
        expect.arrayContaining([
          `patientDocuments.${audioDocId}`,
          "auditEvents",
          "extendedProfile.acquisition",
          "extendedProfile.companions.phone",
        ]),
      );

      const referralChart = await readJson(
        chartExportSchema,
        post(`/api/exports/patients/${patient.id}/chart`, {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Encaminhamento para especialista",
          recipient: "referral",
        }),
        200,
      );
      expect(referralChart.auditEvents).toEqual([]);
      expect(referralChart.extendedProfile?.acquisitionChannel).toBe("");

      const internalChart = await readJson(
        chartExportSchema,
        post(`/api/exports/patients/${patient.id}/chart`, {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Revisão interna administrativa",
          recipient: "internal_full",
        }),
        200,
      );
      expect(internalChart.auditEvents.length).toBeGreaterThan(0);
      expect(internalChart.extendedProfile?.acquisitionChannel).toBe("Instagram");
      expect(internalChart.extendedProfile?.companions[0]?.phone).toBe("11999990000");

      const bundleRes = await post(`/api/exports/patients/${patient.id}/bundle`, {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Entrega completa com anexos assinados",
        recipient: "patient",
      });
      expect(bundleRes.status).toBe(200);
      expect(bundleRes.headers.get("content-type")).toBe("application/zip");
      expect(bundleRes.headers.get("cache-control")).toBe("no-store");
      expect(bundleRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(bundleRes.headers.get("content-disposition")).toContain("attachment;");

      const zipBytes = new Uint8Array(await bundleRes.arrayBuffer());
      expect(bundleRes.headers.get("x-content-sha256")).toBe(sha256Hex(zipBytes));

      const entries = parseZip(zipBytes);
      const manifestRaw = entries.get("manifest.json");
      const jsonRaw = entries.get("prontuario.json");
      const htmlRaw = entries.get("prontuario.html");
      expect(manifestRaw).toBeDefined();
      expect(jsonRaw).toBeDefined();
      expect(htmlRaw).toBeDefined();

      const bundleChart = Schema.decodeUnknownSync(chartExportSchema)(
        JSON.parse(new TextDecoder().decode(jsonRaw)),
      );
      expect(bundleChart.auditEvents).toEqual([]);
      expect(bundleChart.patientDocuments.every((doc) => doc.contentBase64 === "")).toBe(true);
      expect(bundleChart.attachmentManifest).toHaveLength(1);
      const att = bundleChart.attachmentManifest[0]!;
      expect(att.sha256).toBe(pdfSha);
      expect(att.detachedSignatureSha256).toBe(p7sSha);
      expect(entries.get(att.bundlePath)).toEqual(new Uint8Array(pdfBytes));
      expect(entries.get(att.detachedSignatureBundlePath!)).toEqual(new Uint8Array(p7sBytes));

      const html = new TextDecoder().decode(htmlRaw);
      expect(html).toContain("Hepatite B");
      expect(html).toContain("CHA₂DS₂-VASc");
      expect(html).toContain("Creatinina");

      // Re-importing the exported ChartExport JSON is detected as duplicate CPF.
      const chartImportPreview = await readJson(
        patientImportPreviewOutputSchema,
        post("/api/imports/patients/preview", {
          format: "json",
          content: new TextDecoder().decode(jsonRaw),
        }),
        200,
      );
      expect(chartImportPreview.counts.duplicateCpf).toBe(1);

      const auditEvents = (
        await readJson(
          auditEventListOutputSchema,
          fixture.send(`/api/audit-events?patientId=${patient.id}&limit=50`),
        )
      ).auditEvents;
      const exportEvents = auditEvents.filter((e) => e.type === "PatientChartExported.v1");
      expect(exportEvents.some((e) => e.metadata.format === "bundle")).toBe(true);
      expect(exportEvents.some((e) => e.metadata.format === "json")).toBe(true);
    } finally {
      await fixture.close();
    }
  }, 25000);

  test("previews, enforces homonym/CPF/digest safety, replays idempotently, and keeps audit PII-free", async () => {
    const fixture = await createNativeHttpFixture();
    try {
      const existing = await fixture.patient("93541134780");

      const post = (path: string, body: unknown) => fixture.send(path, "POST", body);

      const csv = [
        "\uFEFFNome;CPF;Data_Nascimento;Sexo;Telefone",
        // row 0: ready
        "Paciente Novo Um;52998224725;15/03/1991;Feminino;11911112222",
        // row 1: homonym_warning (matches existing patient name accent-insensitively)
        `${existing.fullName.toUpperCase()};39053344705;01/01/1990;M;`,
        // row 2: duplicate_cpf (matches existing patient CPF)
        "Duplicata CPF;935.411.347-80;02/02/1982;M;",
        // row 3: invalid
        "Ruim;00000000000;31/02/2020;X;",
      ].join("\n");

      const preview = await readJson(
        patientImportPreviewOutputSchema,
        post("/api/imports/patients/preview", {
          format: "csv",
          content: csv,
        }),
        200,
      );
      expect(preview.counts).toEqual({
        ready: 1,
        homonymWarning: 1,
        duplicateCpf: 1,
        invalid: 1,
      });

      // Dry-run wrote zero patients.
      const beforeList = await readJson(patientListTotalSchema, fixture.send("/api/patients"));
      expect(beforeList.total).toBe(1);

      // Unresolved homonym -> 400.
      const unresolvedRes = await post("/api/imports/patients/apply", {
        batchRequestId: crypto.randomUUID(),
        format: "csv",
        content: csv,
        expectedPreviewDigest: preview.previewDigest,
        resolutions: [],
      });
      expect(unresolvedRes.status).toBe(400);

      // Unrelated concurrent patient creation (distinct name & CPF) does NOT invalidate previewDigest.
      const unrelatedRes = await fixture.send("/api/patients", "POST", {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Carlos Não Relacionado",
          dateOfBirth: "1985-06-10",
          sexGender: "male",
          documentId: "11144477735",
        },
      });
      expect(unrelatedRes.status).toBe(201);
      const afterUnrelatedRes = await post("/api/imports/patients/preview", {
        format: "csv",
        content: csv,
      });
      const afterUnrelated = await readJson(patientImportPreviewOutputSchema, afterUnrelatedRes);
      expect(afterUnrelated.previewDigest).toBe(preview.previewDigest);

      // Concurrent creation of a matching homonym DOES invalidate previewDigest -> 409.
      const collidingPatientRes = await fixture.send("/api/patients", "POST", {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Novo Um",
          dateOfBirth: "1991-03-15",
          sexGender: "female",
          documentId: "71428793860",
        },
      });
      expect(collidingPatientRes.status).toBe(201);
      const staleRes = await post("/api/imports/patients/apply", {
        batchRequestId: crypto.randomUUID(),
        format: "csv",
        content: csv,
        expectedPreviewDigest: preview.previewDigest,
        resolutions: [{ rowIndex: 1, action: "create" }],
      });
      expect(staleRes.status).toBe(409);

      // Re-preview after colliding concurrent insert.
      const freshRes = await post("/api/imports/patients/preview", {
        format: "csv",
        content: csv,
      });
      const fresh = await readJson(patientImportPreviewOutputSchema, freshRes);
      expect(fresh.previewDigest).not.toBe(preview.previewDigest);

      // Apply with homonym="create" for rows 0 & 1 and duplicate_cpf="create" for row 2 (must refuse duplicate CPF!).
      const batchRequestId = crypto.randomUUID();
      const applied = await readJson(
        patientImportApplyOutputSchema,
        post("/api/imports/patients/apply", {
          batchRequestId,
          format: "csv",
          content: csv,
          expectedPreviewDigest: fresh.previewDigest,
          resolutions: [
            { rowIndex: 0, action: "create" },
            { rowIndex: 1, action: "create" },
            { rowIndex: 2, action: "create" },
          ],
        }),
        200,
      );
      expect(applied.createdCount).toBe(2);
      expect(applied.replayedCount).toBe(0);
      expect(applied.skippedCount).toBe(0);
      expect(applied.failedCount).toBe(2);
      expect(applied.results[2]?.outcome).toBe("failed");
      expect(applied.results[2]?.reason).toContain("CPF");

      // Idempotent retry with DIFFERENT resolutions -> 409.
      const mismatchedReplay = await post("/api/imports/patients/apply", {
        batchRequestId,
        format: "csv",
        content: csv,
        expectedPreviewDigest: fresh.previewDigest,
        resolutions: [
          { rowIndex: 0, action: "skip" },
          { rowIndex: 1, action: "create" },
          { rowIndex: 2, action: "create" },
        ],
      });
      expect(mismatchedReplay.status).toBe(409);

      // Idempotent retry with exact same batchRequestId replays created rows without duplicating.
      const replayed = await readJson(
        patientImportApplyOutputSchema,
        post("/api/imports/patients/apply", {
          batchRequestId,
          format: "csv",
          content: csv,
          expectedPreviewDigest: fresh.previewDigest,
          resolutions: [
            { rowIndex: 0, action: "create" },
            { rowIndex: 1, action: "create" },
            { rowIndex: 2, action: "create" },
          ],
        }),
        200,
      );
      expect(replayed.createdCount).toBe(0);
      expect(replayed.replayedCount).toBe(2);
      expect(replayed.failedCount).toBe(2);

      // Verify total patient count: 3 seeded + 2 imported = 5.
      const afterList = await readJson(patientListTotalSchema, fixture.send("/api/patients"));
      expect(afterList.total).toBe(5);

      // Audit event contains batch metadata/counts only — ZERO plaintext patient PII.
      const auditEvents = (
        await readJson(auditEventListOutputSchema, fixture.send("/api/audit-events?limit=50"))
      ).auditEvents;
      const importAudit = auditEvents.find((e) => e.type === "PatientImportApplied.v1");
      expect(importAudit).toBeDefined();
      const serialized = JSON.stringify(importAudit);
      expect(serialized).toContain(batchRequestId);
      expect(serialized).not.toContain("Paciente Novo Um");
      expect(serialized).not.toContain("52998224725");
      expect(serialized).not.toContain("11911112222");

      // Large CSV (>64 KB, 500 rows) must pass the dedicated 4 MB import bodyLimit (not 413).
      const bigRows = ["Nome;CPF;Data_Nascimento;Sexo;Observacoes"];
      for (let i = 0; i < 500; i++) {
        bigRows.push(
          `Paciente Lote Grande ${i};52998224725;10/04/1988;F;${"Observacao sintetica de carga ".repeat(4)}`,
        );
      }
      const bigCsv = bigRows.join("\n");
      expect(Buffer.byteLength(bigCsv, "utf8")).toBeGreaterThan(70_000);
      const bigPreview = await readJson(
        patientImportPreviewOutputSchema,
        post("/api/imports/patients/preview", {
          format: "csv",
          content: bigCsv,
        }),
        200,
      );
      expect(bigPreview.totalRows).toBe(500);

      // Clinician without audit:read gets 403 on internal_full and explicit redactionReport on legal_archive
      const clinicianPassword = "SYNTHETIC_CLINICIAN_EXPORT_PASSWORD";
      const createClinician = await fixture.send("/api/users", "POST", {
        name: "Médica Exportação",
        email: "clinician-export@example.invalid",
        password: clinicianPassword,
        role: "clinician",
      });
      expect(createClinician.status).toBe(201);
      const loginClinician = await fixture.send(
        "/api/auth/sign-in/password",
        "POST",
        { email: "clinician-export@example.invalid", password: clinicianPassword },
        "",
      );
      expect(loginClinician.status).toBe(200);
      const clinicianCookie = extractCookie(loginClinician);

      const forbiddenInternal = await fixture.send(
        `/api/exports/patients/${existing.id}/chart`,
        "POST",
        {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Tentativa sem permissao de auditoria",
          recipient: "internal_full",
        },
        clinicianCookie,
      );
      expect(forbiddenInternal.status).toBe(403);

      const legalArchive = await fixture.read(
        chartExportSchema,
        200,
        `/api/exports/patients/${existing.id}/chart`,
        "POST",
        {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Arquivo legal sem permissao de auditoria",
          recipient: "legal_archive",
        },
        clinicianCookie,
      );
      expect(legalArchive.auditEvents).toEqual([]);
      expect(legalArchive.redactionReport.some((item) => item.section === "auditEvents")).toBe(
        true,
      );
    } finally {
      await fixture.close();
    }
  }, 25000);

  test("rejects invalid UTF-8/empty files, blocks legacy incomplete receipts, refuses unsupported document selection, and preserves historical PDFs across A->B reassociation and restore", async () => {
    const fixture = await createNativeHttpFixture();
    const tempDir = mkdtempSync(join(tmpdir(), "pluma-pr3-portability-"));
    try {
      const { user: actor } = await fixture.read(sessionUserOutputSchema, 200, "/api/session");
      const patientA = await fixture.patient("93541134780");
      const patientB = await fixture.patient("52998224725");
      const post = (path: string, body: unknown) => fixture.send(path, "POST", body);

      // 1. Empty file and invalid UTF-8 bytes are rejected cleanly on preview (writes zero records).
      expect(
        (
          await post("/api/imports/patients/preview", {
            format: "csv",
            contentBase64: "",
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await post("/api/imports/patients/preview", {
            format: "csv",
            contentBase64: Buffer.from("   \r\n", "utf8").toString("base64"),
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await post("/api/imports/patients/preview", {
            format: "csv",
            contentBase64: Buffer.from([0xff, 0xfe, 0x80, 0x81]).toString("base64"),
          })
        ).status,
      ).toBe(400);

      // BOM + CRLF raw bytes preview & apply with durable v2 receipt + idempotent replay.
      const bomCrlfBytes = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(
          "Nome;CPF;Data_Nascimento\r\nPaciente BOM CRLF;01234567890;15/03/1990\r\n",
          "utf8",
        ),
      ]);
      const bomPreview = await readJson(
        patientImportPreviewOutputSchema,
        post("/api/imports/patients/preview", {
          format: "csv",
          contentBase64: bomCrlfBytes.toString("base64"),
        }),
        200,
      );
      expect(bomPreview.sourceSha256).toBe(sha256Hex(bomCrlfBytes));
      const bomBatchId = crypto.randomUUID();
      const bomApplied = await readJson(
        patientImportApplyOutputSchema,
        post("/api/imports/patients/apply", {
          batchRequestId: bomBatchId,
          format: "csv",
          contentBase64: bomCrlfBytes.toString("base64"),
          expectedPreviewDigest: bomPreview.previewDigest,
          resolutions: [],
        }),
        200,
      );
      expect(bomApplied.receiptVersion).toBe(2);
      expect(bomApplied.createdCount).toBe(1);
      expect(bomApplied.results[0]?.rowRequestId).toBeDefined();
      expect(bomApplied.results[0]?.rowSha256).toBeDefined();

      // Legacy batch receipt without receiptVersion=2 / expectedPreviewDigest MUST be refused (409)
      // instead of reconstructing historical decisions from current vault CPFs.
      const legacyBatchId = crypto.randomUUID();
      await fixture.inVault((vault) =>
        Effect.sync(() => {
          vault.appendSystem(
            prepareSystemAudit(
              {
                type: "PatientImportApplied.v1",
                actor,
                data: {
                  batchRequestId: legacyBatchId,
                  format: "csv",
                  sourceSha256: bomPreview.sourceSha256,
                  createdCount: 1,
                  replayedCount: 0,
                  skippedCount: 0,
                  failedCount: 0,
                },
              },
              legacyBatchId,
            ),
            nativeSystemAuditReducer,
          );
        }),
      );
      const legacyReplayRes = await post("/api/imports/patients/apply", {
        batchRequestId: legacyBatchId,
        format: "csv",
        contentBase64: bomCrlfBytes.toString("base64"),
        expectedPreviewDigest: bomPreview.previewDigest,
        resolutions: [],
      });
      expect(legacyReplayRes.status).toBe(409);

      // 2. Unsupported selective document export MUST be refused explicitly (501), never exporting extra docs
      // (both in JSON body and URL query string), and unauthenticated requests MUST fail with 401 before 501.
      const unauthRefused = await fixture.send(
        `/api/exports/patients/${patientA.id}/chart`,
        "POST",
        {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Sem sessao",
          recipient: "referral",
          documentIds: [crypto.randomUUID()],
        },
        "",
      );
      expect(unauthRefused.status).toBe(401);

      const refusedChart = await post(`/api/exports/patients/${patientA.id}/chart`, {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Tentativa de exportacao parcial",
        recipient: "referral",
        documentIds: [crypto.randomUUID()],
      });
      expect(refusedChart.status).toBe(501);
      const refusedQueryChart = await post(
        `/api/exports/patients/${patientA.id}/chart?documentIds=${crypto.randomUUID()}`,
        {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Tentativa de exportacao parcial via query",
          recipient: "referral",
        },
      );
      expect(refusedQueryChart.status).toBe(501);
      const refusedBundle = await post(`/api/exports/patients/${patientA.id}/bundle`, {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Tentativa de pacote parcial",
        recipient: "patient",
        documentSelection: { only: ["prescription"] },
      });
      expect(refusedBundle.status).toBe(501);

      // 3. Historical PDF import: byte-exact preservation, pending verification even with visual /Sig text,
      // dedup, A->B reassociation rejected on CPF/identity change (rollback), succeeded after re-preview,
      // and verified across export + snapshot restore!
      const historicalPdfBytes = Buffer.from(
        "%PDF-1.7\n1 0 obj\n<< /Type /Sig /Reason (Assinatura visual externa nao verificada) >>\nendobj\n%%EOF\n",
        "utf8",
      );
      const historicalSha = sha256Hex(historicalPdfBytes);
      const pdfPreview = await readJson(
        historicalPdfImportPreviewOutputSchema,
        post("/api/imports/historical-pdfs/preview", {
          patientId: patientA.id,
          title: "Laudo Histórico Externo",
          fileName: "laudo-externo-2021.pdf",
          originLabel: "Prontuário legado Clínica Externa",
          externalReference: "LEG-2021-009",
          sizeBytes: historicalPdfBytes.byteLength,
          contentBase64: historicalPdfBytes.toString("base64"),
        }),
        200,
      );
      expect(pdfPreview.sha256).toBe(historicalSha);
      expect(pdfPreview.verificationStatus).toBe("pending_external_verification");
      expect(pdfPreview.duplicateDocumentId).toBeNull();

      const importReqId = crypto.randomUUID();
      const imported = await readJson(
        historicalPdfImportCommitOutputSchema,
        post("/api/imports/historical-pdfs/commit", {
          requestId: importReqId,
          expectedPreviewDigest: pdfPreview.previewDigest,
          expectedPatientHead: pdfPreview.patient.patientHead,
          confirmIdentityAndPendingVerification: true,
          patientId: patientA.id,
          title: "Laudo Histórico Externo",
          fileName: "laudo-externo-2021.pdf",
          originLabel: "Prontuário legado Clínica Externa",
          externalReference: "LEG-2021-009",
          sizeBytes: historicalPdfBytes.byteLength,
          contentBase64: historicalPdfBytes.toString("base64"),
        }),
        201,
      );
      expect(imported.replayed).toBe(false);
      expect(imported.patientDocument.signedPdf).toBeUndefined();
      expect(imported.patientDocument.historicalExternalPdf).toMatchObject({
        kind: "external_historical_pdf",
        sha256: historicalSha,
        verificationStatus: "pending_external_verification",
        originLabel: "Prontuário legado Clínica Externa",
      });

      // Same requestId replays idempotently; new requestId with same SHA-256 on same patient is rejected (dedup 409).
      const replayedImport = await readJson(
        historicalPdfImportCommitOutputSchema,
        post("/api/imports/historical-pdfs/commit", {
          requestId: importReqId,
          expectedPreviewDigest: pdfPreview.previewDigest,
          expectedPatientHead: pdfPreview.patient.patientHead,
          confirmIdentityAndPendingVerification: true,
          patientId: patientA.id,
          title: "Laudo Histórico Externo",
          fileName: "laudo-externo-2021.pdf",
          originLabel: "Prontuário legado Clínica Externa",
          externalReference: "LEG-2021-009",
          sizeBytes: historicalPdfBytes.byteLength,
          contentBase64: historicalPdfBytes.toString("base64"),
        }),
        201,
      );
      expect(replayedImport.replayed).toBe(true);
      expect(replayedImport.patientDocument.id).toBe(imported.patientDocument.id);

      const dupImportRes = await post("/api/imports/historical-pdfs/commit", {
        requestId: crypto.randomUUID(),
        expectedPreviewDigest: pdfPreview.previewDigest,
        expectedPatientHead: pdfPreview.patient.patientHead,
        confirmIdentityAndPendingVerification: true,
        patientId: patientA.id,
        title: "Laudo Histórico Externo",
        fileName: "laudo-externo-2021.pdf",
        originLabel: "Prontuário legado Clínica Externa",
        externalReference: "LEG-2021-009",
        sizeBytes: historicalPdfBytes.byteLength,
        contentBase64: historicalPdfBytes.toString("base64"),
      });
      expect(dupImportRes.status).toBe(409);

      // Reassociation A -> B preview, then mutate patient B's CPF/identity -> stale commit fails 409 and rolls back!
      const docAId = imported.patientDocument.id;
      const staleReassocPreview = await readJson(
        historicalPdfReassociatePreviewOutputSchema,
        post(`/api/imports/historical-pdfs/${docAId}/reassociate/preview`, {
          targetPatientId: patientB.id,
          reason: "Correção de vínculo após conferência de CPF",
        }),
        200,
      );
      const patchB = await fixture.send(`/api/patients/${patientB.id}`, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: patientB.revision,
        demographics: {
          fullName: patientB.fullName,
          dateOfBirth: patientB.dateOfBirth,
          sexGender: patientB.sexGender,
          documentId: "39053344705",
        },
        reason: "Correção de CPF para validar revalidação",
      });
      expect(patchB.status).toBe(200);

      const staleReassocRes = await post(`/api/imports/historical-pdfs/${docAId}/reassociate`, {
        requestId: crypto.randomUUID(),
        targetPatientId: patientB.id,
        expectedPreviewDigest: staleReassocPreview.previewDigest,
        expectedDocumentHead: staleReassocPreview.documentHead,
        expectedSourcePatientHead: staleReassocPreview.sourcePatient.patientHead,
        expectedTargetPatientHead: staleReassocPreview.targetPatient.patientHead,
        reason: "Correção de vínculo após conferência de CPF",
        confirmIdentityChange: true,
      });
      expect(staleReassocRes.status).toBe(409);

      // Fresh re-preview after B's CPF update -> atomic commit A -> B succeeds!
      const freshReassocPreview = await readJson(
        historicalPdfReassociatePreviewOutputSchema,
        post(`/api/imports/historical-pdfs/${docAId}/reassociate/preview`, {
          targetPatientId: patientB.id,
          reason: "Correção de vínculo após conferência de CPF",
        }),
        200,
      );
      expect(freshReassocPreview.targetPatient.patientHead).not.toBe(
        staleReassocPreview.targetPatient.patientHead,
      );
      const reassoc = await readJson(
        historicalPdfReassociateCommitOutputSchema,
        post(`/api/imports/historical-pdfs/${docAId}/reassociate`, {
          requestId: crypto.randomUUID(),
          targetPatientId: patientB.id,
          expectedPreviewDigest: freshReassocPreview.previewDigest,
          expectedDocumentHead: freshReassocPreview.documentHead,
          expectedSourcePatientHead: freshReassocPreview.sourcePatient.patientHead,
          expectedTargetPatientHead: freshReassocPreview.targetPatient.patientHead,
          reason: "Correção de vínculo após conferência de CPF",
          confirmIdentityChange: true,
        }),
        200,
      );
      expect(reassoc.replayed).toBe(false);
      expect(reassoc.supersededDocumentId).toBe(docAId);
      expect(reassoc.patientDocument.patientId).toBe(patientB.id);
      expect(reassoc.patientDocument.historicalExternalPdf?.reassociatedFrom?.fromPatientId).toBe(
        patientA.id,
      );

      // Download from superseded A is blocked on BOTH /file and JSON metadata endpoint (409);
      // download from B returns exact original bytes!
      expect((await fixture.send(`/api/patient-documents/${docAId}/file`)).status).toBe(409);
      expect((await fixture.send(`/api/patient-documents/${docAId}`)).status).toBe(409);
      const fileBRes = await fixture.send(
        `/api/patient-documents/${reassoc.patientDocument.id}/file`,
      );
      expect(fileBRes.status).toBe(200);
      expect(new Uint8Array(await fileBRes.arrayBuffer())).toEqual(
        new Uint8Array(historicalPdfBytes),
      );

      // Add internal administrative note on Patient B and verify referral export scrubs it from BOTH patient AND clinicalRevisions.
      const secretInternalNote = "NOTA-ADMINISTRATIVA-INTERNA-SIGILOSA-77";
      const patchBNotes = await fixture.send(`/api/patients/${patientB.id}`, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: Schema.decodeUnknownSync(
          Schema.Struct({ patient: Schema.Struct({ revision: Schema.Unknown }) }),
        )(await patchB.json()).patient.revision,
        demographics: {
          fullName: patientB.fullName,
          dateOfBirth: patientB.dateOfBirth,
          sexGender: patientB.sexGender,
          documentId: "39053344705",
          notes: secretInternalNote,
        },
        reason: "Registro de nota interna para testar redação em encaminhamento",
      });
      expect(patchBNotes.status).toBe(200);

      // Exporting A omits the reassociated PDF; exporting B (referral) includes exact bytes + pending notice!
      const exportA = await readJson(
        chartExportSchema,
        post(`/api/exports/patients/${patientA.id}/chart`, {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Conferencia apos reassociação",
          recipient: "patient",
        }),
        200,
      );
      expect(exportA.patientDocuments.some((doc) => doc.id === docAId)).toBe(false);
      expect(
        exportA.redactionReport.some((item) => item.section === `patientDocuments.${docAId}`),
      ).toBe(true);

      const bundleBRes = await post(`/api/exports/patients/${patientB.id}/bundle`, {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Encaminhamento com PDF histórico preservado",
        recipient: "referral",
      });
      expect(bundleBRes.status).toBe(200);
      const bundleBEntries = parseZip(new Uint8Array(await bundleBRes.arrayBuffer()));
      const bundleBJsonText = new TextDecoder().decode(bundleBEntries.get("prontuario.json"));
      expect(bundleBJsonText).not.toContain(secretInternalNote);
      const bundleBChart = Schema.decodeUnknownSync(chartExportSchema)(JSON.parse(bundleBJsonText));
      expect(bundleBChart.minimizationNotice).toContain("NÃO é anonimizado");
      const attB = bundleBChart.attachmentManifest.find(
        (item) => item.documentId === reassoc.patientDocument.id,
      );
      expect(attB?.sha256).toBe(historicalSha);
      expect(bundleBEntries.get(attB!.bundlePath)).toEqual(new Uint8Array(historicalPdfBytes));
      const htmlB = new TextDecoder().decode(bundleBEntries.get("prontuario.html"));
      expect(htmlB).toContain("Verificação externa pendente");
      expect(htmlB).toContain("NÃO é anonimizado");

      // Snapshot backup + real restore + reopen verifies full historical PDF & reassociation integrity!
      const snapRes = await post("/api/vault/snapshots", { requestId: crypto.randomUUID() });
      expect(snapRes.status).toBe(202);
      const { jobId } = Schema.decodeUnknownSync(Schema.Struct({ jobId: Schema.String }))(
        await snapRes.json(),
      );
      const job = await fixture.runtime.runPromise(
        Effect.flatMap(NativeJobsService, (jobs) => jobs.await(actor, jobId)),
      );
      if (job.result?.type !== "snapshot") throw new Error("Expected snapshot artifact");
      const snapBytes = new Uint8Array(
        await (
          await fixture.send(`/api/vault/snapshots/${job.result.artifactId}/file`)
        ).arrayBuffer(),
      );
      const snapPath = join(tempDir, "backup.plumavault");
      const restoredPath = join(tempDir, "restored.plumavault");
      writeFileSync(snapPath, snapBytes);
      await restoreNativeCopy(snapPath, restoredPath, { passphrase: nativeSyntheticPassphrase });
      const reopened = await openVault(restoredPath, nativeSyntheticPassphrase);
      try {
        validateNativeVaultOnOpen(reopened, true);
        const restoredBytes = reopened.readBlob(reassoc.patientDocument.id);
        expect(sha256Hex(restoredBytes)).toBe(historicalSha);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      await fixture.close();
    }
  }, 30000);

  test("replica conflict detects independent patient imports claiming the same CPF during delta preflight", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-pr3-replica-"));
    try {
      const actor = { id: "clinician-replica", role: "clinician", name: "Médica Réplica" } as const;
      const pass = "synthetic-replica-pass-1234";
      const basePath = join(dir, "base.plumavault");
      const base = await createVault(basePath, pass);
      base.close();
      const sourcePath = join(dir, "source.plumavault");
      const peerPath = join(dir, "peer.plumavault");
      copyFileSync(basePath, sourcePath);
      copyFileSync(basePath, peerPath);
      const source = await openVault(sourcePath, pass);
      const peer = await openVault(peerPath, pass);
      try {
        peer.enrollNewDevice();
        const csv = "Nome;CPF;Data_Nascimento\nPaciente Conflito;01234567890;1990-02-02\n";
        const previewA = previewPatientImport(source, actor, { format: "csv", content: csv });
        const applyA = applyPatientImport(source, actor, {
          batchRequestId: crypto.randomUUID(),
          format: "csv",
          content: csv,
          expectedPreviewDigest: previewA.previewDigest,
          resolutions: [],
        });
        expect(applyA.createdCount).toBe(1);

        const previewB = previewPatientImport(peer, actor, { format: "csv", content: csv });
        const applyB = applyPatientImport(peer, actor, {
          batchRequestId: crypto.randomUUID(),
          format: "csv",
          content: csv,
          expectedPreviewDigest: previewB.previewDigest,
          resolutions: [],
        });
        expect(applyB.createdCount).toBe(1);

        const delta = exportDelta(source, { directory: dir });
        expect(() => inspectDelta(peer, delta.path, { projection: nativeVaultReducer })).toThrow(
          new VaultError("conflict"),
        );
      } finally {
        source.close();
        peer.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("historical PDF import and concurrent A->B / A->C reassociation sync cleanly across .plumadelta peers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pluma-pr3-hist-delta-"));
    try {
      const actor = { id: "clinician-delta", role: "clinician", name: "Dra. Delta" } as const;
      const pass = "synthetic-hist-delta-pass-1234";
      const basePath = join(dir, "base.plumavault");
      const base = await createVault(basePath, pass);
      const baseCsv = [
        "Nome;CPF;Data_Nascimento",
        "Paciente Origem;01234567890;1985-05-05",
        "Paciente Destino B;71428793860;1986-06-06",
        "Paciente Destino C;52998224725;1987-07-07",
      ].join("\n");
      const initPreview = previewPatientImport(base, actor, { format: "csv", content: baseCsv });
      const initApplied = applyPatientImport(base, actor, {
        batchRequestId: crypto.randomUUID(),
        format: "csv",
        content: baseCsv,
        expectedPreviewDigest: initPreview.previewDigest,
        resolutions: [],
      });
      const [idA, idB, idC] = initApplied.results.map((r) => r.patientId!);
      base.close();

      const dev1Path = join(dir, "dev1.plumavault");
      const dev2Path = join(dir, "dev2.plumavault");
      copyFileSync(basePath, dev1Path);
      copyFileSync(basePath, dev2Path);
      const dev1 = await openVault(dev1Path, pass);
      const dev2 = await openVault(dev2Path, pass);
      try {
        dev2.enrollNewDevice();
        const pdfBytes = Buffer.from("%PDF-1.7\n% historical sync payload\n%%EOF\n", "utf8");
        const pdfSha = sha256Hex(pdfBytes);

        // Device 1 imports historical PDF into Patient A and syncs delta to Device 2.
        const ctx1 = new ClinicalContext(dev1, actor);
        const impPreview = previewHistoricalPdfImport(ctx1, {
          patientId: idA,
          title: "PDF Histórico Delta",
          fileName: "hist-delta.pdf",
          originLabel: "Arquivo legado",
          sizeBytes: pdfBytes.byteLength,
          contentBase64: pdfBytes.toString("base64"),
        });
        const impCommit = commitHistoricalPdfImport(ctx1, {
          requestId: crypto.randomUUID(),
          expectedPreviewDigest: impPreview.previewDigest,
          expectedPatientHead: impPreview.patient.patientHead,
          confirmIdentityAndPendingVerification: true,
          patientId: idA,
          title: "PDF Histórico Delta",
          fileName: "hist-delta.pdf",
          originLabel: "Arquivo legado",
          sizeBytes: pdfBytes.byteLength,
          contentBase64: pdfBytes.toString("base64"),
        });
        const docAId = impCommit.patientDocument.id;

        const importDelta = exportDelta(dev1, { directory: dir });
        const inspectedImport = inspectDelta(dev2, importDelta.path, {
          projection: nativeVaultReducer,
          validate: validateDeltaGraph,
        });
        expect(inspectedImport.imported).toBeGreaterThan(0);
        await applyDelta(
          dev2,
          importDelta.path,
          { projection: nativeVaultReducer, validate: validateDeltaGraph },
          {
            confirmation: "APLICAR",
            sourceSha256: inspectedImport.sourceSha256,
            targetStamp: inspectedImport.targetStamp,
            safetyDirectory: dir,
            actor,
          },
        );
        expect(sha256Hex(dev2.readBlob(docAId))).toBe(pdfSha);

        // Concurrent reassociation: Device 1 moves docA -> B while Device 2 moves docA -> C.
        const reassoc1Preview = previewHistoricalPdfReassociation(ctx1, docAId, {
          targetPatientId: idB,
          reason: "Reassociar para B no dispositivo 1",
        });
        commitHistoricalPdfReassociation(ctx1, docAId, {
          requestId: crypto.randomUUID(),
          targetPatientId: idB,
          expectedPreviewDigest: reassoc1Preview.previewDigest,
          expectedDocumentHead: reassoc1Preview.documentHead,
          expectedSourcePatientHead: reassoc1Preview.sourcePatient.patientHead,
          expectedTargetPatientHead: reassoc1Preview.targetPatient.patientHead,
          reason: "Reassociar para B no dispositivo 1",
          confirmIdentityChange: true,
        });

        const ctx2 = new ClinicalContext(dev2, actor);
        const reassoc2Preview = previewHistoricalPdfReassociation(ctx2, docAId, {
          targetPatientId: idC,
          reason: "Reassociar para C no dispositivo 2",
        });
        commitHistoricalPdfReassociation(ctx2, docAId, {
          requestId: crypto.randomUUID(),
          targetPatientId: idC,
          expectedPreviewDigest: reassoc2Preview.previewDigest,
          expectedDocumentHead: reassoc2Preview.documentHead,
          expectedSourcePatientHead: reassoc2Preview.sourcePatient.patientHead,
          expectedTargetPatientHead: reassoc2Preview.targetPatient.patientHead,
          reason: "Reassociar para C no dispositivo 2",
          confirmIdentityChange: true,
        });

        // Delta from Device 1 must enter conflict review on Device 2 without deadlocking validateDeltaGraph!
        const conflictDelta = exportDelta(dev1, { directory: dir });
        const inspectedConflict = inspectDelta(dev2, conflictDelta.path, {
          projection: nativeVaultReducer,
          validate: validateDeltaGraph,
        });
        expect(inspectedConflict.pendingReviewStreamIds.length).toBeGreaterThan(0);
      } finally {
        dev1.close();
        dev2.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 25000);
});
