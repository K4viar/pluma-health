import { Schema } from "effect";
import type { Context, Hono } from "hono";
import type { Permission } from "@pluma/contracts/permissions";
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

function rejectUnsupportedDocumentSelection(keys: Iterable<string>) {
  for (const key of keys) {
    if (unsupportedDocumentSelectionKeys.has(key)) {
      throw new AppError(
        "A seleção parcial de documentos na exportação não está implementada. A exportação foi recusada para evitar o envio de documentos adicionais.",
        501,
      );
    }
  }
}

function decodeChartExportRequest(c: Context, raw: unknown) {
  rejectUnsupportedDocumentSelection(new URL(c.req.url).searchParams.keys());
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    rejectUnsupportedDocumentSelection(Object.keys(raw));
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

export function registerNativeExportImportRoutes(
  app: Hono,
  run: NativeClinicalRunner,
  authorize: (context: Context, permission: Permission) => Promise<unknown>,
): void {
  app.post("/api/exports/patients/:id/chart", async (c) => {
    await authorize(c, "clinical:write");
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = decodeChartExportRequest(c, await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => r.chart(patientId, input.purpose, input.recipient)),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/exports/patients/:id/bundle", async (c) => {
    await authorize(c, "clinical:write");
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = decodeChartExportRequest(c, await c.req.json());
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
    await authorize(c, "patients:write");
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
    await authorize(c, "patients:write");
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
    await authorize(c, "clinical:write");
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
    await authorize(c, "clinical:write");
    const input = Schema.decodeUnknownSync(historicalPdfImportCommitInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => commitHistoricalPdfImport(r.context, input)),
      201,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/imports/historical-pdfs/:id/reassociate/preview", async (c) => {
    await authorize(c, "clinical:write");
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
    await authorize(c, "clinical:write");
    const documentId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = Schema.decodeUnknownSync(historicalPdfReassociateCommitInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) =>
        commitHistoricalPdfReassociation(r.context, documentId, input),
      ),
      200,
      { "Cache-Control": "no-store" },
    );
  });
}
