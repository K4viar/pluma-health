import { expect, test } from "bun:test";
import { Schema } from "effect";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { consultationOutputSchema, consultationSchema } from "@pluma/contracts/consultation";
import {
  encounterDocumentSchema,
  letterheadSchema,
} from "@pluma/contracts/clinical/encounter-documents";
import { createNativeHttpFixture } from "./native-http-helpers";

const readConsultation = Schema.decodeUnknownSync(consultationOutputSchema);
const readEncounters = Schema.decodeUnknownSync(
  Schema.Struct({
    encounters: Schema.Array(
      consultationSchema.pipe(Schema.fieldsAssign({ patientName: Schema.String })),
    ),
  }),
);
const readDocument = Schema.decodeUnknownSync(Schema.Struct({ document: encounterDocumentSchema }));
const readDocuments = Schema.decodeUnknownSync(
  Schema.Struct({ documents: Schema.Array(encounterDocumentSchema) }),
);
const readLetterhead = Schema.decodeUnknownSync(Schema.Struct({ letterhead: letterheadSchema }));
const readLetterheads = Schema.decodeUnknownSync(
  Schema.Struct({ letterheads: Schema.Array(letterheadSchema) }),
);

test("global encounter filters, signed document revisions and reversible trash via Hono", async () => {
  const api = await createNativeHttpFixture();
  try {
    const p1 = await api.patient();
    const otherPatient = await api.send("/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Zélia Sintética",
        documentId: "52998224725",
        dateOfBirth: "1990-01-01",
        sexGender: "not_disclosed",
      },
    });
    expect(otherPatient.status).toBe(201);
    const { patient: p2 } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await otherPatient.json(),
    );
    const start = async (patientId: string, title: string, templateId?: string) => {
      const response = await api.send("/api/consultations/start", "POST", {
        patientId,
        title,
        templateId,
        modality: "telemedicine",
        backgroundContext: "Contexto sintético",
      });
      expect(response.status).toBe(201);
      return readConsultation(await response.json()).consultation;
    };
    const first = await start(p1.id, "Revisão antiga", "11111111-1111-4111-8111-111111111111");
    const second = await start(p2.id, "Consulta atual");
    expect(first.renderedHtml).toContain("<h2>Queixa principal</h2>");
    expect(first.modality).toBe("telemedicine");

    const patched = await api.send(`/api/consultations/${first.id}`, "PATCH", {
      expectedUpdatedAt: first.updatedAt,
      consultationDate: "2025-01-15",
      reasonForEncounter: "Febre sintética",
      assessment: "Avaliação sintética",
      plan: "Conduta sintética",
    });
    expect(patched.status).toBe(200);
    const updated = readConsultation(await patched.json()).consultation;
    const complete = await api.send(`/api/consultations/${first.id}/complete`, "POST", {
      expectedUpdatedAt: updated.updatedAt,
    });
    expect(complete.status).toBe(200);
    const closed = readConsultation(await complete.json()).consultation;
    const list = async (query = "") =>
      readEncounters(await (await api.send("/api/encounters" + query)).json()).encounters;
    expect((await list()).map(({ id }) => id)).toEqual([second.id, first.id]);
    expect((await list("?sort=oldest")).map(({ id }) => id)).toEqual([first.id, second.id]);
    expect(await list("?month=2025-01&status=completed&search=FEBRE")).toMatchObject([
      { id: first.id, patientName: p1.fullName },
    ]);
    expect(await list(`?patientId=${p2.id}&status=in_progress&search=consulta`)).toMatchObject([
      { id: second.id },
    ]);
    expect(await list("?search=Revisao")).toMatchObject([{ id: first.id }]);
    expect(await list("?search=zelia")).toMatchObject([
      { id: second.id, patientName: "Zélia Sintética" },
    ]);
    expect((await list("?sort=patient")).map(({ id }) => id)).toEqual([first.id, second.id]);
    expect((await api.send("/api/encounters?sort=unknown")).status).toBe(400);
    expect((await api.send("/api/encounters?sort=patient&sort=recent")).status).toBe(400);

    const location = `/api/encounters/${first.id}/documents`;
    const request = {
      requestId: crypto.randomUUID(),
      title: "Relatório de evolução",
      kind: "report",
      contentJson: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            attrs: { textAlign: "center" },
            content: [
              {
                type: "text",
                text: "<sintético>",
                marks: [{ type: "bold" }, { type: "link", attrs: { href: "javascript:alert(1)" } }],
              },
            ],
          },
        ],
      },
    };
    // Preserve all global filters above; typing new documents requires an active encounter.
    expect((await api.send(location, "POST", request)).status).toBe(409);
    const reopened = await api.send(`/api/consultations/${first.id}/reopen`, "POST", {
      expectedUpdatedAt: closed.updatedAt,
      reason: "Reabertura sintética para revisar documentos",
    });
    expect(reopened.status).toBe(200);
    expect(
      (await api.send(location, "POST", { ...request, templateId: crypto.randomUUID() })).status,
    ).toBe(404);
    const created = await api.send(location, "POST", request);
    expect(created.status).toBe(201);
    const { document } = readDocument(await created.json());
    expect(document.renderedHtml).toBe(
      '<p style="text-align:center"><strong>&lt;sintético&gt;</strong></p>',
    );
    expect(document.patientId).toBe(p1.id);
    const replay = readDocument(await (await api.send(location, "POST", request)).json()).document;
    expect(replay.id).toBe(document.id);
    expect(replay.sourceHead).toBe(document.sourceHead);
    expect(document.sourceHead).toBeDefined();
    const other = await api.send(location, "POST", { title: "Anexo" });
    expect(other.status).toBe(201);
    expect(readDocuments(await (await api.send(location)).json()).documents).toHaveLength(2);
    const docPath = `${location}/${document.id}`;
    expect((await api.send(docPath, "PATCH", { title: "Sem versão" })).status).toBe(400);
    const changed = await api.send(docPath, "PATCH", {
      expectedUpdatedAt: document.updatedAt,
      title: "Relatório final",
    });
    expect(changed.status).toBe(200);
    expect(readDocument(await changed.json()).document.title).toBe("Relatório final");
    expect(
      (
        await api.send(docPath, "PATCH", {
          expectedUpdatedAt: document.updatedAt,
          title: "Desatualizado",
        })
      ).status,
    ).toBe(409);
    expect(
      (await api.send(`/api/encounters/${second.id}/documents/${document.id}`, "DELETE")).status,
    ).toBe(404);
    expect((await api.send(docPath, "DELETE", { reason: "Teste sintético" })).status).toBe(200);
    expect(
      readDocuments(await (await api.send(location)).json()).documents.map(({ title }) => title),
    ).toEqual(["Anexo"]);
    const exportPath = "/api/exports/patients/" + p1.id + "/chart";
    const confirmation = {
      confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
      purpose: "Conferência sintética de documentos",
    };
    expect((await api.send(exportPath, "POST", { purpose: confirmation.purpose })).status).toBe(
      400,
    );
    expect(
      (
        await api.send(`/api/encounters/${second.id}/documents`, "POST", {
          title: "Documento de outro paciente",
        })
      ).status,
    ).toBe(201);
    const exportChart = async () =>
      Schema.decodeUnknownSync(chartExportSchema)(
        await (await api.send(exportPath, "POST", confirmation)).json(),
      );
    expect((await exportChart()).encounterDocuments.map(({ title }) => title)).toEqual(["Anexo"]);
    expect((await api.send(docPath + "/restore", "POST")).status).toBe(200);
    const chart = await exportChart();
    expect(chart.encounterDocuments.find(({ id }) => id === document.id)).toMatchObject({
      contentJson: document.contentJson,
      renderedHtml: document.renderedHtml,
      patientId: p1.id,
      consultationId: first.id,
      title: "Relatório final",
    });
    expect(chart.encounterDocuments).toHaveLength(2);
    expect(
      Schema.is(chartExportSchema)({
        ...chart,
        encounterDocuments: [{ ...document, consultationId: second.id }],
      }),
    ).toBe(false);
    expect(readDocuments(await (await api.send(location)).json()).documents).toHaveLength(2);

    const consult = `/api/consultations/${first.id}`;
    const active = readConsultation(await (await api.send(consult)).json()).consultation;
    expect(
      (await api.send(consult + "/complete", "POST", { expectedUpdatedAt: active.updatedAt }))
        .status,
    ).toBe(200);
    // A network replay after closure retrieves the original successful result, never creates a third document.
    const afterClosure = await api.send(location, "POST", request);
    expect(afterClosure.status).toBe(201);
    expect(readDocument(await afterClosure.json()).document.sourceHead).toBe(document.sourceHead);
    expect(readDocuments(await (await api.send(location)).json()).documents).toHaveLength(2);
    expect(
      (await api.send(location, "POST", { ...request, requestId: crypto.randomUUID() })).status,
    ).toBe(409);
    expect((await api.send(consult, "DELETE")).status).toBe(200);
    expect(await list()).toMatchObject([{ id: second.id }]);
    expect(await list("?trashed=1")).toMatchObject([{ id: first.id }]);
    expect((await api.send(location)).status).toBe(404);
    expect((await exportChart()).encounterDocuments).toEqual([]);
    expect((await api.send(consult + "/restore", "POST")).status).toBe(200);
    expect(readDocuments(await (await api.send(location)).json()).documents).toHaveLength(2);
  } finally {
    await api.close();
  }
});

test("letterhead defaults, private visibility and mutation permissions via Hono", async () => {
  const api = await createNativeHttpFixture();
  try {
    const path = "/api/letterheads";
    const create = async (name: string, sharedWithClinic: boolean) => {
      const response = await api.send(path, "POST", {
        name,
        clinicName: "Clínica sintética",
        isDefault: true,
        sharedWithClinic,
      });
      expect(response.status).toBe(201);
      return readLetterhead(await response.json()).letterhead;
    };
    const first = await create("Timbrado A", true);
    const second = await create("Timbrado B", true);
    const privateHead = await create("Timbrado particular", false);
    const list = async (cookie?: string) =>
      readLetterheads(await (await api.send(path, "GET", undefined, cookie)).json()).letterheads;
    expect((await list()).filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual([
      privateHead.id,
    ]);
    const switched = await api.send(`${path}/${first.id}`, "PATCH", {
      isDefault: true,
      accentColor: "#123abc",
    });
    expect(switched.status).toBe(200);
    expect(readLetterhead(await switched.json()).letterhead.accentColor).toBe("#123abc");
    expect((await list()).filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual([
      first.id,
    ]);

    const viewer = {
      name: "Leitora sintética",
      email: "viewer-docs@example.invalid",
      role: "viewer",
      password: "SYNTHETIC_VIEWER_DOCS_PASSWORD_17be",
      pin: "6543",
    };
    expect((await api.send("/api/users", "POST", viewer)).status).toBe(201);
    const login = await api.send("/api/auth/sign-in/password", "POST", {
      email: viewer.email,
      password: viewer.password,
    });
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    expect((await api.send("/api/encounters", "GET", undefined, cookie)).status).toBe(200);
    expect((await list(cookie)).map(({ id }) => id)).toEqual([first.id, second.id]);
    expect((await api.send(`${path}/${privateHead.id}`, "GET", undefined, cookie)).status).toBe(
      404,
    );
    expect(
      (await api.send(`${path}/${first.id}`, "PATCH", { name: "Bloqueado" }, cookie)).status,
    ).toBe(403);
    const removed = await api.send(`${path}/${second.id}`, "DELETE");
    expect(await removed.json()).toEqual({ ok: true });
    expect((await api.send(`${path}/${second.id}`)).status).toBe(404);
  } finally {
    await api.close();
  }
});
