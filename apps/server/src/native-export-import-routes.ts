import { Schema } from "effect";
import type { Hono } from "hono";
import { plaintextChartExportQuerySchema } from "@pluma/contracts/chart-export";
import {
  patientImportApplyInputSchema,
  patientImportPreviewInputSchema,
} from "@pluma/contracts/patient-import";
import { idSchema } from "@pluma/contracts/shared";
import { applyPatientImport, previewPatientImport } from "@pluma/server-runtime/patient-import";
import type { NativeClinicalRunner } from "./native-clinical-routes";

function encodeContentDispositionFilename(fileName: string): string {
  return encodeURIComponent(fileName).replace(
    /['()*]/gu,
    (value) => "%" + value.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function registerNativeExportImportRoutes(app: Hono, run: NativeClinicalRunner): void {
  app.post("/api/exports/patients/:id/chart", async (c) => {
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = Schema.decodeUnknownSync(plaintextChartExportQuerySchema)(await c.req.json());
    return c.json(
      await run(c, "clinical:write", (r) => r.chart(patientId, input.purpose, input.recipient)),
      200,
      { "Cache-Control": "no-store" },
    );
  });

  app.post("/api/exports/patients/:id/bundle", async (c) => {
    const patientId = Schema.decodeUnknownSync(idSchema)(c.req.param("id"));
    const input = Schema.decodeUnknownSync(plaintextChartExportQuerySchema)(await c.req.json());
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
}
