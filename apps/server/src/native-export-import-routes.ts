import { Schema } from "effect";
import type { Hono } from "hono";
import { plaintextChartExportQuerySchema } from "@pluma/contracts/chart-export";
import {
  historicalPdfImportCommitInputSchema,
  historicalPdfImportPreviewInputSchema,
  historicalPdfReassociateCommitInputSchema,
  historicalPdfReassociatePreviewInputSchema,
  patientImportApplyInputSchema,
  patientImportPreviewInputSchema,
} from "@pluma/contracts/patient-import";
import { idSchema } from "@pluma/contracts/shared";
import {
  applyPatientImport,
  commitHistoricalPdfImport,
  commitHistoricalPdfReassociation,
  previewHistoricalPdfImport,
  previewHistoricalPdfReassociation,
  previewPatientImport,
} from "@pluma/server-runtime/patient-import";
import { AppError } from "@pluma/shared/errors";
import type { NativeClinicalRunner } from "./native-clinical-routes";

const unsupportedDocumentSelectionKeys = new Set([
  "documentIds",
  "selectedDocumentIds",
  "documentSelection",
  "includeDocuments",
  "excludeDocuments",
  "includeDocumentTypes",
  "documentTypes",
  "sections",
]);

function decodeChartExportRequest(raw: unknown) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const key of Object.keys(raw)) {
      if (unsupportedDocumentSelectionKeys.has(key)) {
        throw new AppError(
          "A seleção parcial de documentos na exportação não está implementada. A exportação foi recusada para evitar o envio de documentos adicionais.",
          501,
        );
      }
    }
  }
  return Schema.decodeUnknownSync(plaintextChartExportQuerySchema, {
    onExcessProperty: "error",
  })(raw);
}

function encodeContentDispositionFilename(fileName: string): string {
  return encodeURIComponent(fileName).replace(
    /['()*]/gu,
    (value) => "%" + value.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function registerNativeExportImportRoutes(app: Hono, run: NativeClinicalRunner): void {
  app.post("/api/exports/patients/:id/chart", async (c) => {
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = decodeChartExportRequest(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => r.chart(patientId, input.purpose, input.recipient)),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/exports/patients/:id/bundle", async (c) => {
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = decodeChartExportRequest(await c.req.json());
    const bundle = await run(c, "clinical:write", (r) =>
      r.chartBundle(patientId, input.purpose, input.recipient),
    );
    return new Response(Buffer.from(bundle.bytes), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeContentDispositionFilename(bundle.fileName)}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Content-SHA256": bundle.sha256,
      },
    });
  });

  app.post("/api/imports/patients/preview", async (c) => {
    const input = Schema.decodeUnknownSync(patientImportPreviewInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "patients:write", (r) =>
        previewPatientImport(r.context.vault, r.context.actor, input),
      ),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/patients/apply", async (c) => {
    const input = Schema.decodeUnknownSync(patientImportApplyInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "patients:write", (r) => {
        const result = applyPatientImport(r.context.vault, r.context.actor, input);
        for (const row of result.results) {
          if (row.outcome === "created" && row.patientId) {
            r.context.changes.push({
              type: "record.changed",
              entityType: "patient",
              entityId: row.patientId,
              patientId: row.patientId,
            });
          }
        }
        return result;
      }),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/historical-pdfs/preview", async (c) => {
    const input = Schema.decodeUnknownSync(historicalPdfImportPreviewInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => previewHistoricalPdfImport(r.context, input)),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/historical-pdfs/commit", async (c) => {
    const input = Schema.decodeUnknownSync(historicalPdfImportCommitInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => {
        const result = commitHistoricalPdfImport(r.context, input);
        if (!result.replayed) {
          r.context.changes.push({
            type: "record.changed",
            entityType: "patientDocument",
            entityId: result.patientDocument.id,
            patientId: result.patientDocument.patientId,
          });
        }
        return result;
      }),
      201,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/historical-pdfs/:id/reassociate/preview", async (c) => {
    const documentId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = Schema.decodeUnknownSync(historicalPdfReassociatePreviewInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) =>
        previewHistoricalPdfReassociation(r.context, documentId, input),
      ),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/historical-pdfs/:id/reassociate", async (c) => {
    const documentId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = Schema.decodeUnknownSync(historicalPdfReassociateCommitInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => {
        const result = commitHistoricalPdfReassociation(r.context, documentId, input);
        if (!result.replayed) {
          const sourcePatientId =
            result.patientDocument.historicalExternalPdf?.reassociatedFrom?.fromPatientId;
          if (sourcePatientId) {
            r.context.changes.push({
              type: "record.changed",
              entityType: "patientDocument",
              entityId: result.supersededDocumentId,
              patientId: sourcePatientId,
            });
          }
          r.context.changes.push({
            type: "record.changed",
            entityType: "patientDocument",
            entityId: result.patientDocument.id,
            patientId: result.patientDocument.patientId,
          });
        }
        return result;
      }),
      200,
      { "Cache-Control": "no-store" },
    );
  });
}
