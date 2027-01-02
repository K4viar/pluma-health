import { Schema } from "effect";
import type { Context, Hono } from "hono";
import type { Permission } from "@pluma/contracts/permissions";
import type { NativeClinicalRepository } from "@pluma/server-runtime/native-clinical";
import { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import { idSchema } from "@pluma/contracts/shared";
import {
  clinicalFormDraftTypeSchema,
  discardDraftInputSchema,
  consultationListQuerySchema,
} from "@pluma/contracts/consultation";
import { AppError } from "@pluma/shared/errors";
import { clinicalRevisionListQuerySchema } from "@pluma/contracts/revision";
import { registerNativeReferenceRoutes } from "./native-reference-routes";
import { documentOutputInputSchema } from "@pluma/contracts/clinical/document-review";
import {
  documentDeliveryListOutputSchema,
  recordDocumentDeliveryOutputSchema,
} from "@pluma/contracts/clinical/document-delivery";
import {
  returnRequestListOutputSchema,
  returnRequestOutputSchema,
  scheduleReturnRequestOutputSchema,
} from "@pluma/contracts/clinical/return-request";
import { readDocumentOutput } from "@pluma/server-runtime/document-review";

export type NativeClinicalRunner = <A>(
  context: Context,
  permission: Permission,
  work: (repository: NativeClinicalRepository) => A,
) => Promise<A>;
function query(c: Context): Record<string, string> {
  const params = new URL(c.req.url).searchParams;
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    if (params.getAll(key).length !== 1) throw new AppError("Consulta inválida.", 400);
    result[key] = value;
  }
  return result;
}
function id(c: Context, param = "id") {
  return Schema.decodeUnknownSync(idSchema)(c.req.param(param));
}
function patient(c: Context) {
  return Schema.decodeUnknownSync(idSchema)(query(c).patientId);
}
function form(c: Context) {
  return Schema.decodeUnknownSync(clinicalFormDraftTypeSchema)(c.req.param("formType"));
}
export function registerNativeClinicalRoutes(app: Hono, run: NativeClinicalRunner): void {
  const trackingPath = "/api/patients/:id/exam-tracking";
  app.get(trackingPath, async (c) =>
    c.json(await run(c, "records:read", (r) => r.examTracking.list(id(c)))),
  );
  app.post("/api/document-output", async (c) => {
    const input = Schema.decodeUnknownSync(documentOutputInputSchema, {
      onExcessProperty: "error",
    })(await c.req.json());
    return c.json(await run(c, "records:read", (r) => readDocumentOutput(r.context, input)), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.get("/api/document-delivery", async (c) => {
    const deliveries = await run(c, "records:read", (r) => r.documents.listDeliveries(query(c)));
    return c.json(Schema.encodeSync(documentDeliveryListOutputSchema)({ deliveries }), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.post("/api/document-delivery", async (c) => {
    const body: unknown = await c.req.json();
    const result = await run(c, "clinical:write", (r) => r.documents.recordDelivery(body));
    return c.json(Schema.encodeSync(recordDocumentDeliveryOutputSchema)(result), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.get("/api/return-requests", async (c) => {
    const returnRequests = await run(c, "records:read", (r) => r.returnRequests.list(query(c)));
    return c.json(Schema.encodeSync(returnRequestListOutputSchema)({ returnRequests }), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.post("/api/return-requests", async (c) => {
    const body: unknown = await c.req.json();
    const returnRequest = await run(c, "clinical:write", (r) => r.returnRequests.create(body));
    return c.json(Schema.encodeSync(returnRequestOutputSchema)({ returnRequest }), 201, {
      "Cache-Control": "no-store",
    });
  });
  app.patch("/api/return-requests/:id", async (c) => {
    const body: unknown = await c.req.json();
    const returnRequest = await run(c, "clinical:write", (r) =>
      r.returnRequests.update(id(c), body),
    );
    return c.json(Schema.encodeSync(returnRequestOutputSchema)({ returnRequest }), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.post("/api/return-requests/:id/schedule", async (c) => {
    const body: unknown = await c.req.json();
    const result = await run(c, "clinical:write", (r) => r.returnRequests.schedule(id(c), body));
    return c.json(Schema.encodeSync(scheduleReturnRequestOutputSchema)(result), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.post("/api/return-requests/:id/cancel", async (c) => {
    const body: unknown = await c.req.json();
    const returnRequest = await run(c, "clinical:write", (r) =>
      r.returnRequests.cancel(id(c), body),
    );
    return c.json(Schema.encodeSync(returnRequestOutputSchema)({ returnRequest }), 200, {
      "Cache-Control": "no-store",
    });
  });
  app.get("/api/appointments", async (c) =>
    c.json(await run(c, "schedule:read", (r) => r.agenda.list(query(c)))),
  );
  app.post("/api/appointments", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { appointment: await run(c, "schedule:write", (r) => r.agenda.create(body)) },
      201,
    );
  });
  app.patch("/api/appointments/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      appointment: await run(c, "schedule:write", (r) => r.agenda.update(id(c), body)),
    });
  });
  app.get("/api/consultations", async (c) => {
    const input = Schema.decodeUnknownSync(consultationListQuerySchema)(query(c));
    return c.json({
      consultations: await run(c, "records:read", (r) =>
        r.encounters.list(input.patientId, input.status),
      ),
    });
  });
  app.post("/api/consultations/start", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      {
        consultation: await run(c, "clinical:write", (r) =>
          r.encounters.view(r.encounters.start(body).id),
        ),
      },
      201,
    );
  });
  app.get("/api/consultations/:id", async (c) =>
    c.json({ consultation: await run(c, "records:read", (r) => r.encounters.view(id(c))) }),
  );
  app.patch("/api/consultations/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      consultation: await run(c, "clinical:write", (r) =>
        r.encounters.view(r.encounters.update(id(c), body).id),
      ),
    });
  });
  app.post("/api/consultations/:id/complete", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      consultation: await run(c, "clinical:write", (r) =>
        r.encounters.view(r.encounters.complete(id(c), body).id),
      ),
    });
  });
  app.post("/api/consultations/:id/reopen", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      consultation: await run(c, "clinical:write", (r) =>
        r.encounters.view(r.encounters.reopen(id(c), body).id),
      ),
    });
  });
  app.get("/api/consultations/:id/draft", async (c) =>
    c.json({ draft: await run(c, "records:read", (r) => r.encounters.getDraft(id(c))) }),
  );
  app.patch("/api/consultations/:id/draft", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      draft: await run(c, "clinical:write", (r) => r.encounters.saveDraft(id(c), body)),
    });
  });
  app.delete("/api/consultations/:id/draft", async (c) => {
    const { expectedRevision } = Schema.decodeUnknownSync(discardDraftInputSchema)(
      await c.req.json(),
    );
    await run(c, "clinical:write", (r) => r.encounters.removeDraft(id(c), expectedRevision));
    return c.json({ deleted: true });
  });
  app.get("/api/consultations/:id/form-drafts/:formType", async (c) =>
    c.json({
      draft: await run(c, "records:read", (r) => r.encounters.getFormDraft(id(c), form(c))),
    }),
  );
  app.patch("/api/consultations/:id/form-drafts/:formType", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      draft: await run(c, "clinical:write", (r) =>
        r.encounters.saveFormDraft(id(c), form(c), body),
      ),
    });
  });
  app.delete("/api/consultations/:id/form-drafts/:formType", async (c) => {
    const { expectedRevision } = Schema.decodeUnknownSync(discardDraftInputSchema)(
      await c.req.json(),
    );
    await run(c, "clinical:write", (r) =>
      r.encounters.removeFormDraft(id(c), form(c), expectedRevision),
    );
    return c.json({ deleted: true });
  });
  app.get("/api/patients/:id/clinical-summary", async (c) =>
    c.json({ clinicalSummary: await run(c, "records:read", (r) => r.structured.summary(id(c))) }),
  );
  app.patch("/api/patients/:id/clinical-summary", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      clinicalSummary: await run(c, "clinical:write", (r) => r.structured.saveSummary(id(c), body)),
    });
  });
  app.get("/api/patients/:id/labs", async (c) =>
    c.json(
      Schema.encodeSync(Schema.Array(VersionedEncounterLabResult))(
        await run(c, "records:read", (r) => r.structured.labs(id(c))),
      ),
    ),
  );
  app.post("/api/patients/:id/labs", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      Schema.encodeSync(VersionedEncounterLabResult)(
        await run(c, "clinical:write", (r) => r.structured.createLab(id(c), body)),
      ),
      201,
    );
  });
  app.patch("/api/patients/:id/labs/:labId", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      Schema.encodeSync(VersionedEncounterLabResult)(
        await run(c, "clinical:write", (r) => r.structured.correctLab(id(c), id(c, "labId"), body)),
      ),
    );
  });
  app.get("/api/patients/:id/vital-signs", async (c) =>
    c.json({ vitalSigns: await run(c, "records:read", (r) => r.structured.vitals(id(c))) }),
  );
  app.patch("/api/patients/:id/vital-signs/:vitalId", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      vitalSigns: await run(c, "clinical:write", (r) =>
        r.structured.correctVitals(id(c), id(c, "vitalId"), body),
      ),
    });
  });
  app.post("/api/vital-signs", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { vitalSigns: await run(c, "clinical:write", (r) => r.structured.createVitals(body)) },
      201,
    );
  });
  app.get("/api/patients/:id/safety", async (c) =>
    c.json(await run(c, "records:read", (r) => r.structured.safetyChart(id(c)))),
  );
  app.post("/api/patients/:id/safety/review", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      clinicalSummary: await run(c, "clinical:write", (r) =>
        r.structured.reviewSafety(id(c), body),
      ),
    });
  });
  app.post("/api/patient-safety", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { entry: await run(c, "clinical:write", (r) => r.structured.createSafety(body)) },
      201,
    );
  });
  app.patch("/api/patient-safety/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      entry: await run(c, "clinical:write", (r) => r.structured.updateSafety(id(c), body)),
    });
  });
  app.get("/api/prescriptions", async (c) =>
    c.json({
      prescriptions: await run(c, "records:read", (r) => r.documents.prescriptions(patient(c))),
    }),
  );
  app.get("/api/prescriptions/catalog", async (c) =>
    c.json(await run(c, "records:read", (r) => r.documents.catalog())),
  );
  app.get("/api/prescriptions/pediatric-weight", async (c) =>
    c.json(await run(c, "records:read", (r) => r.documents.pediatricWeight(query(c)))),
  );
  app.post("/api/prescriptions/pediatric-check", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await run(c, "clinical:write", (r) => r.documents.pediatricCheck(body)));
  });
  app.post("/api/prescriptions/preview", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await run(c, "clinical:write", (r) => r.documents.previewPrescription(body)));
  });
  app.post("/api/prescriptions", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { prescription: await run(c, "clinical:write", (r) => r.documents.createPrescription(body)) },
      201,
    );
  });
  app.get("/api/prescriptions/:id", async (c) =>
    c.json({ prescription: await run(c, "records:read", (r) => r.documents.prescription(id(c))) }),
  );
  app.get("/api/exam-requests", async (c) =>
    c.json({ examRequests: await run(c, "records:read", (r) => r.documents.exams(patient(c))) }),
  );
  app.post("/api/exam-requests", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      { examRequest: await run(c, "clinical:write", (r) => r.documents.createExam(body)) },
      201,
    );
  });
  app.get("/api/exam-requests/:id", async (c) =>
    c.json({ examRequest: await run(c, "records:read", (r) => r.documents.exam(id(c))) }),
  );
  app.patch("/api/exam-requests/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      examRequest: await run(c, "clinical:write", (r) => r.documents.updateExam(id(c), body)),
    });
  });
  app.get("/api/certificates", async (c) =>
    c.json({
      medicalCertificates: await run(c, "records:read", (r) =>
        r.documents.certificates(patient(c)),
      ),
    }),
  );
  app.post("/api/certificates", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      {
        medicalCertificate: await run(c, "clinical:write", (r) =>
          r.documents.createCertificate(body),
        ),
      },
      201,
    );
  });
  app.get("/api/certificates/:id", async (c) =>
    c.json({
      medicalCertificate: await run(c, "records:read", (r) => r.documents.certificate(id(c))),
    }),
  );
  app.patch("/api/certificates/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      medicalCertificate: await run(c, "clinical:write", (r) =>
        r.documents.updateCertificate(id(c), body),
      ),
    });
  });
  app.get("/api/patient-documents", async (c) =>
    c.json({
      patientDocuments: await run(c, "records:read", (r) => r.documents.archives(patient(c))),
    }),
  );
  app.post("/api/patient-documents", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(
      {
        patientDocument: await run(c, "clinical:write", (r) =>
          c.req.query("response") === "receipt"
            ? r.documents.createArchiveReceipt(body)
            : r.documents.createArchive(body),
        ),
      },
      201,
    );
  });
  app.patch("/api/patient-documents/:id", async (c) => {
    const body: unknown = await c.req.json();
    return c.json({
      patientDocument: await run(c, "clinical:write", (r) =>
        r.documents.updateArchiveGovernance(id(c), body),
      ),
    });
  });
  app.get("/api/patient-documents/:id", async (c) =>
    c.json({ patientDocument: await run(c, "records:read", (r) => r.documents.archive(id(c))) }),
  );
  app.get("/api/revisions", async (c) => {
    const input = Schema.decodeUnknownSync(clinicalRevisionListQuerySchema)(query(c));
    return c.json({
      revisions: await run(c, "records:read", (r) => r.history(input.entityType, input.entityId)),
    });
  });
  app.get("/api/dashboard", async (c) => {
    const input = query(c);
    const permission = input.view === "queue" ? "schedule:read" : "records:read";
    return c.json(await run(c, permission, (r) => r.administration.dashboard(input)));
  });
  app.get("/api/settings", async (c) =>
    c.json(await run(c, "settings:read", (r) => r.administration.settings())),
  );
  app.patch("/api/settings", async (c) => {
    const body: unknown = await c.req.json();
    return c.json(await run(c, "settings:manage", (r) => r.administration.saveSettings(body)));
  });
  app.get("/api/consultation-templates", async (c) =>
    c.json({ templates: await run(c, "records:read", (r) => r.administration.templates()) }),
  );
  app.get("/api/audit-events", async (c) =>
    c.json(await run(c, "audit:read", (r) => r.administration.auditPage(query(c)))),
  );
  app.get("/api/audit-events/export.csv", async (c) => {
    const { csv, truncated } = await run(c, "audit:read", (r) =>
      r.administration.auditCsv(query(c)),
    );
    return new Response(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="auditoria.csv"',
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...(truncated ? { "X-Audit-Truncated": "true" } : {}),
      },
    });
  });
  registerNativeReferenceRoutes(app, run);
  app.get("/api/patient-documents/:id/file", async (c) => {
    const part = c.req.query("part");
    if (part !== undefined && part !== "signature" && part !== "original")
      throw new AppError("Parte do documento inválida.", 400);
    const document = await run(c, "records:read", (r) =>
      r.documents.archiveFile(id(c), part ?? "original", c.req.query("sha256")),
    );
    const filename = encodeURIComponent(document.fileName).replace(
      /['()*]/gu,
      (value) => "%" + value.charCodeAt(0).toString(16).toUpperCase(),
    );
    const inline =
      c.req.query("view") === "signed" &&
      document.mimeType === "application/pdf" &&
      document.signedPdf !== undefined &&
      document.signedPdf.provider !== "serpro";
    return new Response(document.file, {
      headers: {
        "Content-Type": inline
          ? "application/pdf"
          : part === "signature"
            ? "application/pkcs7-signature"
            : "application/octet-stream",
        "Content-Disposition":
          (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + filename,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
