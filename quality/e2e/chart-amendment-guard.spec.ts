import { expect, test, type Page } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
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

async function createChartPatient(page: Page, name: string) {
  const response = await page.request.post(apiBaseUrl + "/api/patients", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      requestId: crypto.randomUUID(),
      demographics: { ...fixture.patient, fullName: name, documentId: syntheticCpf() },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return Schema.decodeUnknownSync(NativePatientOutputSchema)(await response.json()).patient;
}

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
  const [a, b] = await Promise.all([
    createChartPatient(page, "Paciente A — teste de revisão"),
    createChartPatient(page, "Paciente B — teste de revisão"),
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

test("a delayed private draft acknowledgment cannot prepare or emit after the AI choice changes the encounter", async ({
  page,
}) => {
  test.setTimeout(65_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const patient = await createChartPatient(page, "Paciente sintético revisão e rascunho");
  const started = await page.request.post(apiBaseUrl + "/api/consultations/start", {
    headers,
    data: { patientId: patient.id, appointmentId: null, aiPreference: "informed" },
  });
  expect(started.ok(), await started.text()).toBe(true);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const draftPath =
    apiBaseUrl + "/api/consultations/" + consultation.id + "/form-drafts/examRequest";
  const patchArrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const submissions: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      request.method() === "POST" &&
      [
        "/api/exam-requests",
        "/api/document-reviews/prepare",
        "/api/document-reviews/confirm",
      ].includes(path)
    )
      submissions.push(request.url());
  });
  await page.route(draftPath, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    const body: unknown = route.request().postDataJSON();
    if (
      !body ||
      typeof body !== "object" ||
      !("payload" in body) ||
      !body.payload ||
      typeof body.payload !== "object" ||
      !("exams" in body.payload) ||
      !("clinicalIndication" in body.payload) ||
      body.payload.exams !== "Exame sintético não emitido" ||
      body.payload.clinicalIndication !== "Indicação sintética"
    )
      return route.continue();
    const response = await route.fetch();
    expect(response.ok(), await response.text()).toBe(true);
    patchArrived.resolve();
    await release.promise;
    return route.fulfill({ response });
  });
  try {
    await page.goto("/patients/" + patient.id + "?tab=exames");
    const exams = page.getByRole("textbox", { name: "Exames solicitados", exact: true });
    await exams.fill("Exame sintético não emitido");
    await page
      .getByRole("textbox", { name: "Indicação clínica", exact: true })
      .fill("Indicação sintética");
    await page
      .getByRole("checkbox", {
        name: "Revisei o texto e incluí apenas os dados necessários para a finalidade informada.",
      })
      .check();
    await page.getByRole("button", { name: "Revisar solicitação" }).click();
    const review = page.getByRole("dialog", { name: "Revisar e emitir solicitação" });
    await patchArrived.promise;
    await expect(review).toHaveCount(0);
    const listingRefetched = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/consultations" && response.ok(),
    );
    const changed = await page.request.patch(apiBaseUrl + "/api/consultations/" + consultation.id, {
      headers,
      data: { expectedUpdatedAt: consultation.updatedAt, aiPreference: "declined" },
    });
    expect(changed.ok(), await changed.text()).toBe(true);
    await listingRefetched;
    release.resolve();
    await expect(
      page
        .getByRole("tabpanel")
        .getByRole("alert")
        .filter({ hasText: /contexto do atendimento mudou|formulário.*mudou|revisão.*mudou/u })
        .first(),
    ).toBeVisible();
    await expect(review).toHaveCount(0);
    await expect(exams).toHaveValue("Exame sintético não emitido");
    const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await (await page.request.get(draftPath)).json(),
    );
    expect(draft?.payload.exams).toBe("Exame sintético não emitido");
    expect(draft?.payload.recordConsultationId).toBe(consultation.id);
    expect(submissions).toEqual([]);
  } finally {
    release.resolve();
    await page.unroute(draftPath);
  }
});

test("another authenticated session completing an encounter warns about unconfirmed local form edits", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  const origin = new URL(page.url()).origin;
  const headers = { Origin: origin };
  const patient = await createChartPatient(page, "Paciente sintético encerramento concorrente");
  const started = await page.request.post(apiBaseUrl + "/api/consultations/start", {
    headers,
    data: { patientId: patient.id, appointmentId: null },
  });
  expect(started.ok(), await started.text()).toBe(true);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const path = apiBaseUrl + "/api/consultations/" + consultation.id;
  const updated = await page.request.patch(path, {
    headers,
    data: {
      expectedUpdatedAt: consultation.updatedAt,
      reasonForEncounter: "Motivo sintético",
      assessment: "Avaliação sintética",
      plan: "Plano sintético",
    },
  });
  expect(updated.ok(), await updated.text()).toBe(true);
  const { consultation: ready } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await updated.json(),
  );
  const draftPath = path + "/form-drafts/examRequest";
  const original = {
    requestId: crypto.randomUUID(),
    recordConsultationId: consultation.id,
    exams: "Exame confirmado anteriormente",
    clinicalIndication: "Indicação sintética",
    notes: "",
    outsideEncounterReason: "",
    editingId: null,
    editingUpdatedAt: null,
    copiedFrom: null,
  };
  const protectedDraft = await page.request.patch(draftPath, {
    headers,
    data: { expectedRevision: null, payload: original },
  });
  expect(protectedDraft.ok(), await protectedDraft.text()).toBe(true);
  const prior = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
    await protectedDraft.json(),
  );
  const peer = await browser.newContext({ baseURL: origin });
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    const other = await peer.newPage();
    await signInAsAdmin(other);
    await page.goto("/patients/" + patient.id + "?tab=exames");
    const exams = page.getByRole("textbox", { name: "Exames solicitados", exact: true });
    await expect(exams).toHaveValue(original.exams);
    await page.route(draftPath, async (route) => {
      if (route.request().method() !== "PATCH") return route.continue();
      requested.resolve();
      await release.promise;
      return route.continue();
    });
    const pendingText = "EDICAO_TEMPORARIA_NAO_CONFIRMADA";
    await exams.fill(pendingText);
    await requested.promise;
    const completed = await other.request.post(path + "/complete", {
      headers,
      data: { expectedUpdatedAt: ready.updatedAt },
    });
    expect(completed.ok(), await completed.text()).toBe(true);
    const notice = page.locator(".app-toast").filter({
      hasText: "Edição interrompida sem confirmação",
    });
    await expect(notice).toBeVisible();
    await expect(notice).not.toContainText(pendingText);
    const refused = page.waitForResponse(
      (response) => response.url() === draftPath && response.request().method() === "PATCH",
    );
    release.resolve();
    expect((await refused).status()).toBe(409);
    const after = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
      await (await other.request.get(draftPath)).json(),
    );
    expect(after).toEqual(prior);
  } finally {
    release.resolve();
    await peer.close();
  }
});

test("Omni never submits outside-context vitals while its formerly empty encounter list is being revalidated", async ({
  page,
}) => {
  test.setTimeout(65_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const patient = await createChartPatient(page, "Paciente sintético contexto Omni");
  await page.goto("/patients/" + patient.id + "?tab=resumo");
  await page.getByRole("heading", { name: patient.fullName }).waitFor();
  await page.keyboard.press("Control+k");
  const omni = page.getByRole("dialog", { name: "Omni local" });
  await omni.getByLabel("Comando").fill("pa 120/80 fc 85");
  const confirm = omni.getByRole("button", { name: "Confirmar criação" });
  await expect(confirm).toBeEnabled();

  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === "/api/consultations" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      return route.continue();
    },
  );
  try {
    const started = await page.request.post(apiBaseUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, appointmentId: null },
    });
    expect(started.ok(), await started.text()).toBe(true);
    await requested.promise;
    await expect(omni).toBeVisible();
    const posted = page
      .waitForRequest(
        (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/vital-signs",
      )
      .then(() => "posted");
    const blocked = expect(omni.getByRole("alert"))
      .toContainText("O contexto do atendimento mudou")
      .then(() => "blocked");
    await confirm.click();
    expect(await Promise.race([posted, blocked])).toBe("blocked");
    const vitals = await page.request.get(
      apiBaseUrl + "/api/patients/" + patient.id + "/vital-signs",
    );
    expect(vitals.ok(), await vitals.text()).toBe(true);
    expect(await vitals.json()).toMatchObject({ vitalSigns: [] });
  } finally {
    release.resolve();
  }
});
