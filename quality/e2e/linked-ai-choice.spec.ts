import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { apiBaseUrl, signInAsAdmin } from "./helpers";

test("linked assistant dictation stops on refusal and closure; historical conversation and standalone use remain available", async ({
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
        fullName: "Paciente sintético IA contextual",
        documentId: syntheticCpf(),
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  const start = await page.request.post(apiBaseUrl + "/api/consultations/start", {
    headers,
    data: { patientId: patient.id, aiPreference: "informed" },
  });
  expect(start.ok(), await start.text()).toBe(true);
  let { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
  const path = apiBaseUrl + "/api/consultations/" + consultation.id;
  const save = async (fields: Record<string, unknown>) => {
    const response = await page.request.patch(path, {
      headers,
      data: {
        expectedUpdatedAt: consultation.updatedAt,
        ...fields,
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    ({ consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await response.json()));
  };
  await save({
    reasonForEncounter: "Motivo sintético",
    assessment: "Avaliação sintética",
    plan: "Conduta sintética",
  });
  const threadResponse = await page.request.post(apiBaseUrl + "/api/assistant/threads", {
    headers,
    data: { consultationId: consultation.id, title: "Conversa sintética vinculada" },
  });
  expect(threadResponse.ok(), await threadResponse.text()).toBe(true);
  const thread = Schema.decodeUnknownSync(assistantThreadSchema)(await threadResponse.json());
  await page.addInitScript(() => {
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: class extends EventTarget {
        processLocally = false;
        static available() {
          return Promise.resolve("available");
        }
        start() {
          const n = Number(document.body.dataset.localDictationStarts ?? "0");
          document.body.dataset.localDictationStarts = String(n + 1);
        }
        stop() {
          const n = Number(document.body.dataset.localDictationStops ?? "0");
          document.body.dataset.localDictationStops = String(n + 1);
          this.dispatchEvent(new Event("end"));
        }
      },
    });
  });
  // Reopen the stored thread by ID only: no URL consultation context can be trusted.
  await page.goto("/chat?threadId=" + thread.id);
  const composer = page.getByRole("textbox", { name: "Mensagem para o Assistente Clínico" });
  const dictation = page.getByRole("button", { name: "Ditado por voz", exact: true });
  await expect(composer).toBeEnabled();
  await composer.fill("Texto manual não enviado");
  await dictation.click();
  await expect(page.locator("body")).toHaveAttribute("data-local-dictation-starts", "1");
  await save({ aiPreference: "declined" });
  await expect(composer).toBeDisabled({ timeout: 10_000 });
  await expect(dictation).toBeDisabled();
  await expect(page.locator("body")).toHaveAttribute("data-local-dictation-stops", "1");
  await expect(composer).toHaveValue("Texto manual não enviado");
  await expect(page.getByRole("button", { name: "Enviar mensagem" })).toBeDisabled();
  await save({ aiPreference: "informed" });
  await expect(composer).toBeEnabled({ timeout: 10_000 });
  await dictation.click();
  await expect(page.locator("body")).toHaveAttribute("data-local-dictation-starts", "2");
  const completed = await page.request.post(path + "/complete", {
    headers,
    data: { expectedUpdatedAt: consultation.updatedAt },
  });
  expect(completed.ok(), await completed.text()).toBe(true);
  await expect(composer).toBeDisabled({ timeout: 10_000 });
  await expect(page.locator("body")).toHaveAttribute("data-local-dictation-stops", "2");
  await page.goto("/capture/" + consultation.id);
  await expect(
    page.getByText("Este atendimento já foi concluído. Não é possível gravar nesta captura.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
  await page.goto("/chat?new=1");
  await expect(composer).toBeEnabled();
  await expect(dictation).toBeEnabled();
});
