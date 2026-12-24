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
  let summaries = 0;
  const summaryText = "Peso registrado no atendimento antes da retificação: 40 kg (sintético).";
  await page.route("**/api/settings/ai", (route) =>
    route.fulfill({
      json: {
        scribe: {
          kind: "local",
          baseUrl: "http://127.0.0.1:12345/v1",
          model: "synthetic",
          hasApiKey: false,
        },
      },
    }),
  );
  await page.route(`**/api/assistant/patients/${id}/overview-summary`, (route) => {
    summaries++;
    return route.fulfill({
      json: {
        snapshot: "a".repeat(64),
        generatedAt: new Date().toISOString(),
        includedSources: 1,
        omittedSources: 0,
        truncatedSources: 0,
        items: [
          {
            text: summaryText,
            citations: [
              { sourceKind: "chart", sourceId: id, title: "Sinais vitais", excerpt: "Peso 40 kg" },
            ],
          },
        ],
      },
    });
  });
  await page.goto(native.webUrl + "/patients/" + id);
  await expect(page.getByRole("heading", { name: "Paciente Teste Retificação" })).toBeVisible({
    timeout: 30000,
  });
  await page.getByRole("button", { name: "Gerar síntese", exact: true }).click();
  await expect(page.getByText(summaryText, { exact: true })).toBeVisible();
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
  await expect(page.getByText(summaryText, { exact: true })).toHaveCount(0);
  expect(summaries).toBe(1);
});
