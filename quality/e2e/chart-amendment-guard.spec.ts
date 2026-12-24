import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as fixture } from "../seed/fixtures/manual-followup";
import { apiBaseUrl, signInAsAdmin } from "./helpers";

const readRecord = (response: unknown, field: string) => {
  const envelope = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Unknown))(response);
  return Schema.decodeUnknownSync(
    Schema.StructWithRest(
      Schema.Struct({ id: Schema.String, patientId: Schema.String, updatedAt: Schema.String }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  )(envelope[field]);
};

test("foreign amendment targets in private drafts cannot modify another chart; own historical amendments remain available", async ({
  page,
}) => {
  test.setTimeout(110_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const post = async (path: string, data: object) => {
    const response = await page.request.post(apiBaseUrl + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const createPatient = async (name: string) =>
    Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await post("/api/patients", {
        requestId: crypto.randomUUID(),
        demographics: { ...fixture.patient, fullName: name, documentId: syntheticCpf() },
      }),
    ).patient;
  const [a, b] = await Promise.all([
    createPatient("Paciente A — teste de revisão"),
    createPatient("Paciente B — teste de revisão"),
  ]);
  const makeRecords = async (patientId: string) => {
    const common = {
      patientId,
      consultationId: null,
      outsideEncounterReason: "Registro sintético histórico",
    };
    const [prescription, exam, cert] = await Promise.all([
      post("/api/prescriptions", {
        ...common,
        requestId: crypto.randomUUID(),
        medications: [fixture.medications[0]],
        notes: "Receita original",
      }),
      post("/api/exam-requests", {
        ...common,
        requestId: crypto.randomUUID(),
        requestedExams: ["Exame sintético original"],
        clinicalIndication: "Indicação original",
        notes: "",
      }),
      post("/api/certificates", {
        ...common,
        requestId: crypto.randomUUID(),
        certificateType: "attendance",
        body: "Atestado sintético original",
      }),
    ]);
    return {
      prescription: readRecord(prescription, "prescription"),
      exam: readRecord(exam, "examRequest"),
      certificate: readRecord(cert, "medicalCertificate"),
    };
  };
  const [own, foreign] = await Promise.all([makeRecords(a.id), makeRecords(b.id)]);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await post("/api/consultations/start", { patientId: a.id, appointmentId: null }),
  );
  const cases = [
    {
      type: "prescription",
      tab: "Receitas",
      path: "/api/prescriptions/",
      reviewButton: "Revisar receita",
      dialog: "Revisar alteração da receita",
      field: "Medicamento",
      change: "Produto fictício revisado",
      own: own.prescription,
      foreign: foreign.prescription,
      payload: {
        form: {
          ...foreign.prescription,
          // The envelope and displayed patient are A; the amendment target is B.
          patientId: a.id,
          requestId: crypto.randomUUID(),
          consultationId: consultation.id,
          medications: [fixture.medications[0]],
        },
      },
    },
    {
      type: "examRequest",
      tab: "Exames",
      path: "/api/exam-requests/",
      reviewButton: "Revisar solicitação",
      dialog: "Revisar alteração da solicitação",
      field: "Indicação clínica",
      change: "Indicação revisada",
      own: own.exam,
      foreign: foreign.exam,
      payload: {
        requestId: crypto.randomUUID(),
        recordConsultationId: consultation.id,
        exams: "Exame sintético",
        clinicalIndication: "Indicação sintética",
        notes: "",
        outsideEncounterReason: "",
      },
    },
    {
      type: "medicalCertificate",
      tab: "Atestados",
      path: "/api/certificates/",
      reviewButton: "Revisar atestado",
      dialog: "Revisar alteração do atestado",
      field: "Texto",
      change: "Atestado sintético revisado",
      own: own.certificate,
      foreign: foreign.certificate,
      payload: {
        form: {
          ...foreign.certificate,
          patientId: a.id,
          consultationId: consultation.id,
          requestId: crypto.randomUUID(),
          body: "Atestado sintético",
        },
      },
    },
  ] as const;
  await Promise.all(
    cases.map(async (item) => {
      const response = await page.request.patch(
        apiBaseUrl + "/api/consultations/" + consultation.id + "/form-drafts/" + item.type,
        {
          headers,
          data: {
            expectedRevision: null,
            payload: {
              ...item.payload,
              editingId: item.foreign.id,
              editingUpdatedAt: item.foreign.updatedAt,
            },
          },
        },
      );
      expect(response.ok(), await response.text()).toBe(true);
    }),
  );
  const forbidden: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" || request.method() === "PATCH")
      if (
        cases.some((item) =>
          new URL(request.url()).pathname.startsWith(item.path + item.foreign.id),
        )
      )
        forbidden.push(request.url());
  });
  await page.goto("/patients/" + a.id);
  for (const item of cases) {
    // eslint-disable-next-line no-await-in-loop -- Exercise each independent clinical editor on the same chart.
    await page.getByRole("tab", { name: item.tab, exact: true }).click();
    // eslint-disable-next-line no-await-in-loop -- Assert the editor has recovered the invalid persisted draft.
    await expect(
      page.getByText("O documento ou a revisão não pertence ao histórico atual deste paciente.", {
        exact: false,
      }),
    ).toBeVisible();
    const button = page.getByRole("button", { name: item.reviewButton, exact: true });
    // eslint-disable-next-line no-await-in-loop -- Each foreign target must be visibly blocked before any API request.
    await expect(button).toBeDisabled();
    // eslint-disable-next-line no-await-in-loop -- Explicitly select a same-patient historical record instead.
    await page.getByRole("button", { name: "Editar com revisão", exact: true }).click();
    // eslint-disable-next-line no-await-in-loop -- Revise the original record linked outside today's encounter.
    await page.getByRole("textbox", { name: item.field, exact: true }).fill(item.change);
    // eslint-disable-next-line no-await-in-loop -- Ensure legitimate historical amendments remain usable.
    await button.click();
    const dialog = page.getByRole("dialog", { name: item.dialog });
    // eslint-disable-next-line no-await-in-loop -- Actual HTTP mutation must target only the observed record.
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" && new URL(r.url()).pathname === item.path + item.own.id,
      ),
      dialog.getByRole("button", { name: "Confirmar alteração", exact: true }).click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    // eslint-disable-next-line no-await-in-loop -- Let draft consumption and cache invalidation complete before switching editors.
    await expect(dialog).toBeHidden();
    // eslint-disable-next-line no-await-in-loop -- Read foreign record directly from the actual server.
    const untouched = await page.request.get(apiBaseUrl + item.path + item.foreign.id);
    expect(untouched.ok(), await untouched.text()).toBe(true);
    // eslint-disable-next-line no-await-in-loop -- Verify exact original patient B document remains unchanged.
    expect(Object.values(await untouched.json())[0]).toEqual(item.foreign);
  }
  expect(forbidden).toEqual([]);
});
