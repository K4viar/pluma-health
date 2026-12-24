import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as fixture } from "../seed/fixtures/manual-followup";
import { apiBaseUrl, signInAsAdmin } from "./helpers";

import {
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  requireReviewableDocument,
  syntheticCertificateContent,
  syntheticExamRequestContent,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../fixtures/document-review";
import {
  documentReviewResultSchema,
  type PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";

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
  const send = async (path: string, _method: "POST", body: unknown) => {
    const response = await page.request.post(apiBaseUrl + path, { headers, data: body });
    return new Response(await response.text(), { status: response.status() });
  };
  const makeRecords = async (patientId: string) => {
    const reason = "Registro sintético histórico";
    const issue = async (content: PrepareDocumentReview["content"]) => {
      const review = requireReviewableDocument(
        await prepareSyntheticDocument(send, {
          editorScope: { kind: "outside", patientId, consultationId: null },
          target: { operation: "create" },
          mode: "clinical_record",
          content,
        }),
      );
      const reviewedWarnings = syntheticReviewWarnings(review);
      const result = await confirmSyntheticDocument(send, review, {
        requestId: crypto.randomUUID(),
        ...(reviewedWarnings.length && {
          warningOverride: { acknowledged: true as const, reviewedWarnings, reason },
        }),
      });
      return { ...result.entity, sourceHead: result.sourceHead };
    };
    const [prescription, exam, certificate] = await Promise.all([
      issue(
        syntheticPrescriptionContent({
          medications: [fixture.medications[0]],
          notes: "Receita original",
          outsideEncounterReason: reason,
        }),
      ),
      issue(
        syntheticExamRequestContent({
          requestedExams: ["Exame sintético original"],
          clinicalIndication: "Indicação original",
          outsideEncounterReason: reason,
        }),
      ),
      issue(
        syntheticCertificateContent({
          purpose: {
            kind: "attendance",
            attendanceDate: "2026-10-03",
            startTime: null,
            endTime: null,
          },
          certificateType: "attendance",
          body: "",
          startDate: null,
          durationDays: null,
          outsideEncounterReason: reason,
        }),
      ),
    ]);
    return { prescription, exam, certificate };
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
      field: "Data de comparecimento",
      change: "2026-10-04",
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
              editingSourceHead: item.foreign.sourceHead,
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
        cases.some(
          (item) =>
            new URL(request.url()).pathname.startsWith(item.path + item.foreign.id) ||
            (new URL(request.url()).pathname === "/api/document-reviews/prepare" &&
              request.postDataJSON()?.target?.id === item.foreign.id),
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
    const field =
      item.type === "medicalCertificate"
        ? page.getByLabel(item.field, { exact: true })
        : page.getByRole("textbox", { name: item.field, exact: true });
    // eslint-disable-next-line no-await-in-loop -- Revise the original record linked outside today's encounter.
    await field.fill(item.change);
    if (item.type === "examRequest") {
      // Re-attest minimization after changing the indication, as an actual clinician must.
      await page
        .getByRole("checkbox", {
          name: "Revisei o texto e incluí apenas os dados necessários para a finalidade informada.",
        })
        .check();
    }
    // eslint-disable-next-line no-await-in-loop -- Ensure legitimate historical amendments remain usable.
    await page
      .getByLabel("Motivo da alteração", { exact: true })
      .fill("Revisão legítima do documento sintético");
    const [prepared] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === "/api/document-reviews/prepare",
      ),
      button.click(),
    ]);
    expect(prepared.ok(), await prepared.text()).toBe(true);
    const review = requireReviewableDocument(
      Schema.decodeUnknownSync(documentReviewResultSchema)(await prepared.json()),
    );
    expect(review.snapshot).toMatchObject({
      kind: item.type,
      target: {
        operation: "amend",
        id: item.own.id,
        expectedUpdatedAt: item.own.updatedAt,
        expectedSourceHead: item.own.sourceHead,
      },
      editorScope: { kind: "active", patientId: a.id, consultationId: consultation.id },
    });
    const dialog = page.getByRole("dialog", { name: item.dialog });
    // eslint-disable-next-line no-await-in-loop -- The review and its warning controls mount asynchronously.
    await expect(dialog).toBeVisible();
    const warnings = syntheticReviewWarnings(review);
    const confirm = dialog.getByRole("button", { name: "Confirmar alteração", exact: true });
    if (item.type === "prescription") expect(warnings.length).toBeGreaterThan(0);
    if (warnings.length > 0) {
      // eslint-disable-next-line no-await-in-loop -- The hub's exact warnings must be acknowledged before commit.
      await expect(confirm).toBeDisabled();
      await dialog.getByRole("checkbox", { name: /Revisei os alertas/u }).check();
      await dialog
        .getByLabel("Motivo da decisão clínica")
        .fill("Alertas revistos para o teste sintético");
    }
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === "/api/document-reviews/confirm",
      ),
      confirm.click(),
    ]);
    expect(response.ok(), await response.text()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({
      kind: item.type,
      reviewId: review.reviewId,
      approved: true,
      ...(warnings.length > 0 && {
        warningOverride: { acknowledged: true, reviewedWarnings: warnings },
      }),
    });
    const result = await response.json();
    expect(result).toMatchObject({
      kind: item.type,
      entity: { id: item.own.id, patientId: a.id, consultationId: null },
    });
    expect(result.sourceHead).not.toBe(item.own.sourceHead);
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
