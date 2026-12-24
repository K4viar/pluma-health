import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { apiBaseUrl, signInAsAdmin } from "./helpers";

test("a delayed private draft acknowledgment cannot prepare or emit after the AI choice changes the encounter", async ({
  page,
}) => {
  test.setTimeout(65_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Paciente sintético revisão e rascunho",
        documentId: syntheticCpf(),
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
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
    expect(submissions).toEqual([]);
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
    expect(submissions).toEqual([]);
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
