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

test("another authenticated session completing an encounter warns about unconfirmed local form edits", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  const origin = new URL(page.url()).origin;
  const headers = { Origin: origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Paciente sintético encerramento concorrente",
        documentId: syntheticCpf(),
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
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
