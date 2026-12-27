import { startClinicalAiFixture } from "./clinical-ai-fixture";
import { Schema } from "effect";
import { expect, test } from "./native-fixture";
import { setupFirstAdmin, signInAsAdmin } from "./helpers";
test("corrects a measurement without creating a duplicate and exposes the new version", async ({
  native,
  page,
}) => {
  test.setTimeout(90000);
  await setupFirstAdmin(page, { origin: native.webUrl });
  await signInAsAdmin(page, native.webUrl);
  const patient = await page.request.post(native.apiUrl + "/api/patients", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente Teste Retificação",
        documentId: "52998224725",
        dateOfBirth: "1990-01-01",
        sexGender: "female",
      },
    },
  });
  expect(patient.status()).toBe(201);
  const {
    patient: { id },
  } = Schema.decodeUnknownSync(Schema.Struct({ patient: Schema.Struct({ id: Schema.String }) }))(
    await patient.json(),
  );
  const registered = await page.request.post(native.apiUrl + "/api/vital-signs", {
    headers: { Origin: native.webUrl },
    data: { patientId: id, weightKg: 40, heightCm: 150, notes: "Aferição sintética a retificar" },
  });
  expect(registered.status()).toBe(201);
  const provider = await startClinicalAiFixture();
  try {
    const settings = await page.request.put(native.apiUrl + "/api/settings/ai", {
      headers: { Origin: native.webUrl },
      data: { scribe: { kind: "local", baseUrl: provider.baseUrl, model: "scribe" } },
    });
    expect(settings.status(), await settings.text()).toBe(200);
    let summaries = 0;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/assistant/patients/" + id + "/overview-summary")
        summaries++;
    });
    const summary = page.getByRole("region", { name: "Síntese longitudinal por IA" });
    const oldValue = summary.getByRole("listitem").filter({
      has: page.getByText("Conferir fontes (1)", { exact: true }),
      hasText: "Peso: 40 kg",
    });
    await page.goto(native.webUrl + "/patients/" + id);
    await expect(page.getByRole("heading", { name: "Paciente Teste Retificação" })).toBeVisible({
      timeout: 30000,
    });
    await page.getByRole("button", { name: "Gerar síntese", exact: true }).click();
    await expect(oldValue).toBeVisible();
    await oldValue.getByText("Conferir fontes (1)").click();
    await oldValue.getByRole("button", { name: "Ver versão citada", exact: true }).click();
    await expect(oldValue.getByRole("button", { name: "Fechar versão citada" })).toBeVisible();
    await oldValue
      .locator("details > summary")
      .filter({ hasText: "Sinais vitais registrados" })
      .click();
    await expect(
      oldValue.getByText("Aferição sintética a retificar", { exact: true }),
    ).toBeVisible();
    await page.getByText("Registrar sinais vitais e ver histórico", { exact: true }).click();
    const record = page.locator("article").filter({ hasText: "Aferição sintética a retificar" });
    await record.getByRole("button", { name: "Retificar aferição" }).click();
    await record.getByLabel("Valor corrigido").fill("42,5");
    await record.getByLabel("Motivo da retificação").fill("Conferência sintética do peso");
    await record.getByRole("button", { name: "Confirmar retificação" }).click();
    await expect(record).toContainText("Retificada · versão 2");
    await expect(record).toContainText("Peso 42.5 kg");
    await expect(record).toHaveCount(1);
    await expect(
      page.getByText("Os registros foram alterados. Gere uma nova síntese."),
    ).toBeVisible();
    await expect(oldValue).toHaveCount(0);
    expect(summaries).toBe(1);
  } finally {
    await provider.close();
  }
});
