import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import type { BrowserContext } from "@playwright/test";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { LabExtractionProposal } from "@pluma/contracts/ai/ocr";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { VersionedEncounterLabResult } from "@pluma/contracts/realtime/encounter-api";
import { startClinicalAiFixture } from "./clinical-ai-fixture";
import {
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  setupFirstAdmin,
  signInAsAdmin,
} from "./helpers";
import { expect, test } from "./native-fixture";

async function scannedPdf(context: BrowserContext, collectionDate: string) {
  const renderer = await context.newPage();
  try {
    await renderer.setContent('<canvas width="880" height="340"></canvas>');
    const scan = await renderer.evaluate((date) => {
      const canvas = document.querySelector("canvas");
      if (!canvas) throw new Error("Fixture canvas unavailable");
      const drawing = canvas.getContext("2d");
      if (!drawing) throw new Error("Fixture canvas context unavailable");
      drawing.fillStyle = "#fff";
      drawing.fillRect(0, 0, canvas.width, canvas.height);
      drawing.fillStyle = "#000";
      drawing.font = "32px Arial";
      const lines = [
        "LAUDO SINTÉTICO",
        "Data da coleta: " + date,
        "Creatinina: 3,10 mg/dL",
        "Hemoglobina: 13,20",
      ];
      for (const [index, line] of lines.entries()) drawing.fillText(line, 40, 55 + index * 62);
      return canvas.toDataURL("image/png");
    }, collectionDate.split("-").toReversed().join("/"));
    await renderer.setContent(`<img alt="" style="width: 640px" src="${scan}">`);
    return {
      name: "laudo-sintetico.pdf",
      mimeType: "application/pdf",
      buffer: await renderer.pdf({ format: "A4" }),
    };
  } finally {
    await renderer.close();
  }
}

test("reviewed local OCR writes labs shared immediately with the deterministic renal engine", async ({
  browser,
  native,
}, testInfo) => {
  test.setTimeout(120_000);
  const fixture = await startClinicalAiFixture();
  const context = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 1280, height: 800 },
  });
  try {
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await setupFirstAdmin(page, { auditOnboarding: false });
    await signInAsAdmin(page);
    await createPatientAndOpen(page, {
      name: "Paciente Laudo Sintético",
      cpf: "529.982.247-25",
      sex: "female",
      dateOfBirth: "1975-05-12",
    });
    const patient = new URL(page.url());
    const patientId = patient.pathname.split("/").at(-1);
    const api = (path: string) => native.apiUrl + path;
    const headers = { Origin: native.webUrl };
    const settings = await page.request.put(api("/api/settings/ai"), {
      headers,
      data: { rx_selector: { kind: "local", baseUrl: fixture.baseUrl, model: "rx" } },
    });
    expect(settings.status(), await settings.text()).toBe(200);
    const started = await page.request.post(api("/api/consultations/start"), {
      headers,
      data: { patientId, aiPreference: "informed" },
    });
    expect(started.status(), await started.text()).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await started.json(),
    );
    const previousDay = new Date(consultation.consultationDate + "T12:00:00Z");
    previousDay.setUTCDate(previousDay.getUTCDate() - 1);
    const collectionDate = previousDay.toISOString().slice(0, 10);
    const upload = await scannedPdf(context, collectionDate);
    const noted = await page.request.patch(api(`/api/consultations/${consultation.id}`), {
      headers,
      data: {
        expectedUpdatedAt: consultation.updatedAt,
        reasonForEncounter: "Revisão sintética de pneumonia.",
        clinicalReview: {
          pregnancy: "absent",
          unstableCreatinine: "absent",
          kidneyReplacementTherapy: "absent",
        },
      },
    });
    expect(noted.status(), await noted.text()).toBe(200);
    const vitals = await page.request.post(api("/api/vital-signs"), {
      headers,
      data: { patientId, consultationId: consultation.id, heightCm: 165, weightKg: 65 },
    });
    expect(vitals.status(), await vitals.text()).toBe(201);
    const indexedEgfr = await page.request.post(api(`/api/patients/${patientId}/labs`), {
      headers,
      data: {
        requestId: crypto.randomUUID(),
        consultationId: consultation.id,
        analyte: "egfr",
        unit: "mL/min/1.73 m²",
        value: 20,
        measuredAt: new Date().toISOString(),
      },
    });
    expect(indexedEgfr.status(), await indexedEgfr.text()).toBe(201);
    const proposeRx = async () => {
      const result = await page.request.post(api(`/api/encounters/${consultation.id}/rx/propose`), {
        headers,
        data: {},
      });
      expect(result.status(), await result.text()).toBe(200);
      const [rx] = Schema.decodeUnknownSync(Schema.NonEmptyArray(PrescriptionProposal))(
        await result.json(),
      );
      return rx;
    };
    const storedLabs = async () => {
      const response = await page.request.get(api(`/api/patients/${patientId}/labs`));
      expect(response.status(), await response.text()).toBe(200);
      return Schema.decodeUnknownSync(Schema.Array(VersionedEncounterLabResult))(
        await response.json(),
      );
    };
    expect((await proposeRx()).alerts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "renal_data_missing", severity: "blocking" }),
      ]),
    );
    const existingLabs = await storedLabs();
    expect(existingLabs).toMatchObject([{ analyte: "egfr", value: 20 }]);
    await page.getByRole("tab", { name: "Exames", exact: true }).click();
    const trigger = page.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true });
    const dialog = page.getByRole("dialog", { name: "Importar laudo (PDF ou foto)" });
    const file = dialog.getByLabel("Arquivo do laudo");
    const extract = async () => {
      const [response] = await Promise.all([
        page.waitForResponse((res) => res.url().endsWith("/labs/extract-from-file")),
        file.setInputFiles(upload),
      ]);
      expect(response.status(), await response.text()).toBe(200);
      return Schema.decodeUnknownSync(LabExtractionProposal)(await response.json());
    };
    await trigger.click();
    const first = await extract();
    expect(
      first.rows.map(({ analyte, value, unit, collectionDate: collected }) => [
        analyte,
        value,
        unit,
        collected,
      ]),
    ).toEqual([
      ["creatinine", 3.1, "mg/dL", collectionDate],
      ["hemoglobin", 13.2, null, collectionDate],
    ]);
    await expect(dialog.getByText(/Página 1 · Creatinina: 3,10 mg\/dL/u)).toBeVisible();
    expect(await storedLabs()).toEqual(existingLabs);
    await dialog.getByText("Página 1", { exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath("ocr-desktop-review.png") });
    await page.keyboard.press("Escape");
    const discardPrompt = dialog.getByRole("alertdialog", { name: "Descartar alterações?" });
    await expect(discardPrompt).toBeVisible();
    await expect(discardPrompt.getByRole("button", { name: "Continuar editando" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(discardPrompt).toBeHidden();
    await expect(dialog.getByText(/Página 1 · Creatinina: 3,10 mg\/dL/u)).toBeVisible();
    await page.keyboard.press("Escape");
    await discardPrompt.getByRole("button", { name: "Descartar", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await storedLabs()).toEqual(existingLabs);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    const isPatientConsultations = (url: string) => {
      const parsed = new URL(url);
      return (
        parsed.pathname === "/api/consultations" &&
        parsed.searchParams.get("patientId") === patientId
      );
    };
    let delayedConsultations = false;
    await page.route("**/api/consultations*", async (route) => {
      if (!delayedConsultations && isPatientConsultations(route.request().url())) {
        delayedConsultations = true;
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      }
      await route.continue();
    });
    const reloadedConsultations = page.waitForResponse(
      (res) => isPatientConsultations(res.url()) && res.ok(),
    );
    await page.reload();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
    await trigger.focus();
    await reloadedConsultations;
    await page.unroute("**/api/consultations*");
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(dialog.getByLabel("Local do reconhecimento")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(file).toBeFocused();
    const proposal = await extract();
    const creatinine = dialog.getByRole("group", { name: "Creatinina sérica" });
    const hemoglobin = dialog.getByRole("group", { name: "Hemoglobina" });
    const includeHemoglobin = hemoglobin.getByRole("checkbox", { name: "Incluir resultado" });
    await expect(includeHemoglobin).not.toBeChecked();
    await includeHemoglobin.check();
    await expect(hemoglobin.getByLabel("Unidade · ausente no laudo")).toBeVisible();
    const confirm = dialog.getByRole("button", {
      name: "Confirmar e salvar exames no prontuário",
      exact: true,
    });
    await expect(confirm).toBeDisabled();
    await hemoglobin.getByRole("checkbox", { name: "Incluir resultado" }).uncheck();
    await creatinine.getByRole("checkbox", { name: "Incluir resultado" }).check();
    await creatinine.getByLabel("Valor", { exact: true }).fill("3,20");
    await expect(confirm).toBeEnabled();
    const bounds = await dialog.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
    await expectNoSeriousAccessibilityViolations(page);
    await page.screenshot({ path: testInfo.outputPath("ocr-mobile-dark-review.png") });
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("3,2 mg/dL", { exact: true })).toBeVisible();
    const labs = await storedLabs();
    expect(labs).toEqual([
      expect.objectContaining({
        analyte: "creatinine",
        value: 3.2,
        unit: "mg/dL",
        measuredAt: collectionDate,
        revision: 1,
        ocrSource: expect.objectContaining({
          proposalId: proposal.proposalId,
          extracted: { value: 3.1, unit: "mg/dL", collectionDate: collectionDate },
        }),
      }),
      ...existingLabs,
    ]);
    const rx = await proposeRx();
    expect(rx.blocked).toBe(false);
    expect(rx.alerts).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "renal_adjustment" })]),
    );
    expect(rx.alerts.some(({ code }) => code === "renal_data_missing")).toBe(false);
    expect(rx.medications).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          dcb: "amoxicilina",
          dose: { value: 500, unit: "mg" },
          frequency: "a cada 12 horas",
        }),
      ]),
    );

    await openMainNavigation(page, "Biblioteca");
    await page
      .getByRole("tablist", { name: "Seções da biblioteca" })
      .getByRole("tab", { name: "Bases de conhecimento", exact: true })
      .click();
    await page.getByRole("button", { name: "Adicionar base de conhecimento", exact: true }).click();
    const library = page.getByRole("dialog", { name: "Adicionar base de conhecimento" });
    const source = library.getByLabel("Texto da fonte");
    await source.fill("Rascunho anterior.");
    await library.getByLabel("Arquivo local (PDF, TXT, MD ou CSV)").setInputFiles(upload);
    await expect(source).toHaveValue("Rascunho anterior.");
    const recognize = library.getByRole("button", {
      name: "Enviar para OCR no servidor da clínica",
    });
    const extractionRoute = "**/api/ocr/extract";
    await page.route(extractionRoute, (route) =>
      route.request().method() !== "POST"
        ? route.continue()
        : route.fulfill({
            status: 503,
            headers: {
              "Access-Control-Allow-Origin": native.webUrl,
              "Access-Control-Allow-Credentials": "true",
            },
            json: { error: "OCR local indisponível." },
          }),
    );
    await recognize.click();
    await expect(library.getByRole("alert")).toHaveText("OCR local indisponível.");
    await expect(source).toHaveValue("Rascunho anterior.");
    await page.unroute(extractionRoute);
    await recognize.click();
    await expect(source).toHaveValue(/Creatinina: 3,10 mg\/dL/u);
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    await fixture.close();
  }
});

test("an incomplete OCR review starts empty and archives only the explicitly selected result", async ({
  browser,
  native,
}) => {
  const context = await browser.newContext({ baseURL: native.webUrl });
  try {
    const page = await context.newPage();
    await setupFirstAdmin(page, { auditOnboarding: false });
    await signInAsAdmin(page);
    const created = await page.request.post(native.apiUrl + "/api/patients", {
      headers: { Origin: native.webUrl },
      data: {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Revisão Parcial",
          documentId: "52998224725",
          sexGender: "female",
          dateOfBirth: "1975-05-12",
        },
      },
    });
    expect(created.status(), await created.text()).toBe(201);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
    await page.goto(native.webUrl + "/patients/" + patient.id + "?tab=exames");
    await page.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Importar laudo (PDF ou foto)" });
    // Stub recognition only. Real server extracts rows, validates the review
    // lease and archives the uploaded bytes; this is not an OCR accuracy test.
    await page.route("**/labs/extract-from-file", async (route) => {
      await route.continue({
        postData: JSON.stringify({
          ...route.request().postDataJSON(),
          deviceOcrReport: {
            pages: [
              {
                page: 1,
                text: "Coleta: 01/02/2024\nPCR: <0,5 mg/L\nGlicemia: 10 mg/dL - 50 mg/dL\nResultados anteriores\nPCR: 9 mg/L",
                blocks: [],
              },
            ],
          },
        }),
      });
    });
    await dialog.getByLabel("Arquivo do laudo").setInputFiles({
      name: "revisao.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\nSynthetic upload for review UI"),
    });
    const include = dialog.getByRole("checkbox", { name: "Incluir resultado", exact: true });
    const confirm = dialog.getByRole("button", { name: "Confirmar e salvar exames no prontuário" });
    await expect(include).not.toBeChecked();
    await expect(confirm).toBeDisabled();
    await dialog.getByText("Linhas excluídas ou com ressalvas", { exact: false }).click();
    await expect(dialog.getByText(/Anterior ou referência.*PCR: 9 mg\/L/u)).toBeVisible();
    await include.check();
    await expect(dialog.getByRole("textbox", { name: "Valor", exact: true })).toHaveValue("<0,5");
    await expect(confirm).toBeDisabled();
    await dialog
      .getByRole("checkbox", { name: "Conferi a leitura parcial e as omissões no original." })
      .check();
    const saved = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/approve"),
    );
    await confirm.click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(201);
    const records = Schema.decodeUnknownSync(Schema.Array(VersionedEncounterLabResult))(
      await response.json(),
    );
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      analyte: "crp",
      value: { kind: "censored", operator: "<", threshold: 0.5 },
      ocrSource: { line: 2, reviewCoverage: { partialReviewAcknowledged: true } },
    });
    await expect(dialog).toBeHidden();
  } finally {
    await context.close();
  }
});
