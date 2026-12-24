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

test("a delayed private draft acknowledgment cannot emit after the AI choice changes the reviewed encounter", async ({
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
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/exam-requests")
      submissions.push(request.url());
  });
  await page.route(draftPath, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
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
    await page.getByRole("button", { name: "Revisar solicitação" }).click();
    const review = page.getByRole("dialog", { name: "Revisar e emitir solicitação" });
    await expect(review).toBeVisible();
    await review.getByRole("button", { name: "Confirmar emissão" }).click();
    await patchArrived.promise;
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
    await expect(review.getByRole("alert")).toContainText("O contexto do atendimento mudou");
    expect(submissions).toEqual([]);
    await review.getByRole("button", { name: "Voltar e corrigir" }).click();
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
