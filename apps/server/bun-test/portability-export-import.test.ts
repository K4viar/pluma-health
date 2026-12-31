import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { CalculatorId, ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import {
  patientImportApplyOutputSchema,
  patientImportPreviewOutputSchema,
} from "@pluma/contracts/patient-import";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { readJson, extractCookie, createNativeHttpFixture } from "./native-http-helpers";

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
});
