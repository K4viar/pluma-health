import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { expect, test } from "./native-fixture";
import { setupFirstAdmin, signInAsAdmin } from "./helpers";

test("an invalidated outside encounter blocks manual labs, OCR and attachments until its new link is confirmed", async ({
  native,
  page,
}) => {
  test.setTimeout(90_000);
  await setupFirstAdmin(page, { origin: native.webUrl });
  await signInAsAdmin(page, native.webUrl);
  const headers = { Origin: native.webUrl };
  const created = await page.request.post(native.apiUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético contexto laboratorial",
        documentId: "52998224725",
        dateOfBirth: "1987-01-01",
        sexGender: "female",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto(native.webUrl + "/patients/" + patient.id + "?tab=exames");
  const labs = page.locator("#patient-lab-results");
  const value = labs.getByLabel("Valor", { exact: true });
  await labs.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await value.fill("1.2");
  const documents = page.locator("#patient-exam-requests");
  const picker = documents.getByRole("button", { name: "Arquivo", exact: true });
  await picker.setInputFiles({
    name: "contexto-anexo.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Anexo sintético"),
  });
  // Delay the actual read, not the server response: the mutation must recheck
  // context after asynchronous file conversion before any HTTP data is sent.
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    window.FileReader = class extends OriginalReader {
      override readAsDataURL(file: Blob) {
        if (file instanceof File && file.name === "contexto-anexo.txt") {
          window.FileReader = OriginalReader;
          document.documentElement.dataset.pendingSyntheticFile = "true";
          window.addEventListener("release-synthetic-file", () => super.readAsDataURL(file), {
            once: true,
          });
        } else super.readAsDataURL(file);
      }
    };
  });
  const writes: unknown[] = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      (new URL(r.url()).pathname.startsWith(`/api/patients/${patient.id}/labs`) ||
        new URL(r.url()).pathname === "/api/patient-documents")
    )
      writes.push(r.postDataJSON());
  });
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === "/api/consultations" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      await route.continue();
    },
  );
  let encounterId: string;
  try {
    await documents.getByRole("button", { name: "Arquivar documento", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-pending-synthetic-file", "true");
    const start = await page.request.post(native.apiUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, appointmentId: null },
    });
    expect(start.ok(), await start.text()).toBe(true);
    encounterId = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json())
      .consultation.id;
    await requested.promise;
    await page.evaluate(() => window.dispatchEvent(new Event("release-synthetic-file")));
    await expect(
      documents.getByText("O contexto do atendimento mudou", { exact: false }),
    ).toBeVisible();
    await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
    await expect(labs.getByRole("alert")).toContainText("O contexto do atendimento mudou");
    await labs.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Importar laudo (PDF ou foto)" });
    await dialog.getByLabel("Arquivo do laudo").setInputFiles({
      name: "sintetico.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\n"),
    });
    await expect(
      dialog.getByText("O contexto do atendimento mudou", { exact: false }),
    ).toBeVisible();
    expect(writes).toEqual([]);
  } finally {
    release.resolve();
    await page.evaluate(() => window.dispatchEvent(new Event("release-synthetic-file")));
  }
  await expect(value).toHaveValue("");
  // The new encounter still has no documented choice about AI. Manual registration remains available.
  await expect(
    labs.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }),
  ).toHaveCount(0);
  await labs.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await value.fill("1.2");
  const registered = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === `/api/patients/${patient.id}/labs`,
  );
  await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
  const response = await registered;
  expect(response.ok(), await response.text()).toBe(true);
  await picker.setInputFiles({
    name: "anexo-confirmado.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Anexo sintético confirmado"),
  });
  const archived = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && new URL(r.url()).pathname === "/api/patient-documents",
  );
  await documents.getByRole("button", { name: "Arquivar documento", exact: true }).click();
  const documentResponse = await archived;
  expect(documentResponse.ok(), await documentResponse.text()).toBe(true);
  expect(writes).toEqual([
    expect.objectContaining({ consultationId: encounterId }),
    expect.objectContaining({ consultationId: encounterId }),
  ]);
});

test("manual lab editor keeps detection limits and qualitative results out of the numeric field", async ({
  native,
  page,
}) => {
  test.setTimeout(90000);
  await setupFirstAdmin(page, { origin: native.webUrl });
  await signInAsAdmin(page, native.webUrl);
  const created = await page.request.post(native.apiUrl + "/api/patients", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintética valores laboratoriais",
        documentId: "52998224725",
        dateOfBirth: "1987-01-01",
        sexGender: "female",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto(native.webUrl + "/patients/" + patient.id + "?tab=exames");
  const labs = page.locator("#patient-lab-results");
  await labs.getByRole("button", { name: "INR", exact: true }).click();
  await labs.getByLabel("Tipo de valor", { exact: true }).selectOption("censored");
  await labs.getByLabel("Comparador").selectOption("≤");
  await labs.getByLabel("Valor", { exact: true }).fill("1,25");
  await labs.getByLabel("Data da coleta", { exact: true }).fill("01/03/2025");
  await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
  const row = labs.getByRole("listitem").filter({ hasText: "INR" });
  await expect(row).toContainText("≤1,25");
  await expect(row).toContainText("01/03/2025");
  await row.getByRole("button", { name: "Ações do resultado de INR", exact: true }).click();
  await page.getByRole("menuitem", { name: "Corrigir resultado", exact: true }).click();
  await row.getByLabel("Tipo de valor").selectOption("qualitative");
  await row.getByLabel("Valor", { exact: true }).fill("Não detectado");
  await row.getByLabel("Motivo da correção").fill("Conferência sintética da classificação");
  await row.getByRole("button", { name: "Salvar correção", exact: true }).click();
  await expect(row).toContainText("Não detectado");
  await expect(row).toContainText("01/03/2025");
  const history = await page.request.get(native.apiUrl + "/api/patients/" + patient.id + "/labs");
  expect(await history.json()).toEqual([
    expect.objectContaining({
      revision: 2,
      analyte: "inr",
      value: { kind: "qualitative", text: "Não detectado" },
      unit: null,
      measuredAt: "2025-03-01",
    }),
  ]);
});
