import { startClinicalAiFixture } from "./clinical-ai-fixture";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { expect, test } from "./native-fixture";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  setupFirstAdmin,
  signInAsAdmin,
} from "./helpers";

const startedConsultationSchema = Schema.Struct({
  consultation: Schema.Struct({ id: Schema.String }),
});

test.use({ timezoneId: "America/Sao_Paulo" });

test("inspects clinical trends, corrects a cited vital, and confirms longitudinal care", async ({
  native,
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupFirstAdmin(page, { origin: native.webUrl, auditOnboarding: false });
  await signInAsAdmin(page, native.webUrl);

  await createPatientAndOpen(page, {
    name: "Paciente Evolução Clínica E2E",
    cpf: "529.982.247-25",
    sex: "female",
  });
  const patientId = /\/patients\/([^/?#]+)/u.exec(page.url())?.[1];
  expect(patientId).toBeTruthy();

  const post = async (path: string, data: unknown) => {
    const res = await page.request.post(native.apiUrl + path, {
      headers: { Origin: native.webUrl },
      data,
    });
    expect(res.status(), await res.text()).toBe(201);
    return res.json();
  };

  await page.request.patch(`${native.apiUrl}/api/patients/${patientId}`, {
    headers: { Origin: native.webUrl },
    data: { dateOfBirth: "1982-04-15" },
  });

  const enc1 = Schema.decodeUnknownSync(startedConsultationSchema)(
    await post("/api/consultations/start", {
      patientId,
      title: "Consulta inicial HAS",
      consultationDate: "2026-09-10",
    }),
  );
  const enc2 = Schema.decodeUnknownSync(startedConsultationSchema)(
    await post("/api/consultations/start", {
      patientId,
      title: "Retorno 60 dias",
      consultationDate: "2026-11-10",
    }),
  );

  await post("/api/vital-signs", {
    patientId,
    consultationId: enc1.consultation.id,
    bloodPressure: "148/92",
    heartRateBpm: 84,
    respiratoryRateBpm: 16,
    temperatureC: 36.6,
    oxygenSaturationPercent: 98,
    weightKg: 74,
    heightCm: 165,
    takenAt: "2026-09-10T10:00:00Z",
  });
  await post("/api/vital-signs", {
    patientId,
    bloodPressure: "136/86",
    heartRateBpm: 76,
    respiratoryRateBpm: 15,
    temperatureC: 36.4,
    oxygenSaturationPercent: 99,
    weightKg: 72.5,
    heightCm: 165,
    takenAt: "2026-10-10T10:00:00Z",
  });
  await post("/api/vital-signs", {
    patientId,
    consultationId: enc2.consultation.id,
    bloodPressure: "124/78",
    heartRateBpm: 70,
    respiratoryRateBpm: 14,
    temperatureC: 36.5,
    oxygenSaturationPercent: 99,
    weightKg: 71,
    heightCm: 165,
    takenAt: "2026-11-10T10:00:00Z",
  });

  for (const [analyte, value, unit, measuredAt, consultationId] of [
    ["creatinine", 1.15, "mg/dL", "2026-09-10T08:00:00Z", enc1.consultation.id],
    ["creatinine", 0.92, "mg/dL", "2026-11-10T08:00:00Z", enc2.consultation.id],
    ["hba1c", 7.4, "%", "2026-09-10T08:00:00Z", enc1.consultation.id],
    ["hba1c", 6.6, "%", "2026-11-10T08:00:00Z", enc2.consultation.id],
    ["ldl", 148, "mg/dL", "2026-09-10T08:00:00Z", enc1.consultation.id],
    ["ldl", 104, "mg/dL", "2026-11-10T08:00:00Z", enc2.consultation.id],
    ["hdl", 44, "mg/dL", "2026-09-10T08:00:00Z", enc1.consultation.id],
    ["hdl", 51, "mg/dL", "2026-11-10T08:00:00Z", enc2.consultation.id],
  ] as const) {
    await post(`/api/patients/${patientId}/labs`, {
      requestId: crypto.randomUUID(),
      analyte,
      value,
      unit,
      measuredAt,
      consultationId,
    });
  }

  await page.reload();
  await page.getByText("Evolução dos sinais vitais", { exact: true }).click();
  await page.locator("#overview-vitals figcaption").scrollIntoViewIfNeeded();
  await expect(page.locator("#overview-vitals figcaption")).toContainText(
    "Pressão arterial (PAS / PAD)",
  );
  await expect(page.locator("#overview-vitals [aria-live='polite']")).toContainText("124/78 mmHg");

  const chartSvg = page.locator("#overview-vitals figure button").first();
  await chartSvg.focus();
  await expect(chartSvg).toBeFocused();
  await chartSvg.press("ArrowLeft");
  await expect(page.getByText(/Ponto 2 de 3/u)).toBeVisible();
  await chartSvg.press("Home");
  await expect(page.getByText(/Ponto 1 de 3/u)).toBeVisible();

  await page.getByRole("button", { name: "Comparar medições", exact: true }).click();
  await expect(page.getByLabel("Comparação entre medições")).toBeVisible();
  const baseSelect = page.locator("#overview-vitals").getByLabel("Medição base");
  const compSelect = page.locator("#overview-vitals").getByLabel("Medição comparada");
  const baseOptions = await baseSelect
    .locator("option")
    .evaluateAll((els) => els.map((el) => el.getAttribute("value") ?? ""));
  await baseSelect.selectOption(baseOptions[0]!);
  await compSelect.selectOption(baseOptions[2]!);
  await expect(page.getByText(/61 dias/u)).toBeVisible();

  const refCheckbox = page.locator("#overview-vitals").getByLabel("Faixa de referência");
  if (await refCheckbox.isVisible()) {
    await refCheckbox.uncheck();
    await refCheckbox.check();
  }

  await page.getByRole("button", { name: "Conferir valores (3)", exact: true }).click();
  await expect(page.getByRole("cell", { name: "148/92 mmHg", exact: true })).toBeVisible();

  const vitalToggle = page.getByText("Evolução dos sinais vitais", { exact: true });
  await vitalToggle.click();
  await expect(page.locator("#overview-vitals figure")).toHaveCount(0);
  await vitalToggle.click();
  await expect(page.locator("#overview-vitals figcaption")).toContainText(
    "Pressão arterial (PAS / PAD)",
  );

  await expect(page.locator("#overview-labs")).toContainText(
    "histórico, evolução e registro ficam em Exames",
  );
  const shotDir = process.env.PLUMA_TRENDS_SCREENSHOT_DIR;
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true });
    await page.locator("#overview-vitals figure").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shotDir, "web-vitals-light.png"), fullPage: false });
  }

  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Evolução dos exames laboratoriais", exact: true }),
  ).toBeVisible();
  await expect(page.locator("figcaption").filter({ hasText: "Creatinina sérica" })).toBeVisible();
  const lipids = page.getByRole("button", { name: "Perfil lipídico", exact: true });
  await lipids.click();
  await expect(lipids).toHaveAttribute("aria-pressed", "true");
  const ldlLegend = page.locator("figure").getByRole("button", { name: "Colesterol LDL" });
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "true");
  await ldlLegend.click();
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "false");
  await ldlLegend.click();
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("figcaption")).toContainText("Perfil lipídico · mg/dL");
  await expectNoSeriousAccessibilityViolations(page);

  if (shotDir) {
    await page.locator("figure").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shotDir, "web-labs-light.png"), fullPage: false });
  }
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();

  await page.evaluate(() => {
    localStorage.setItem("theme", "dark");
    localStorage.setItem("pluma-performance-mode", "true");
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByText("Evolução dos sinais vitais", { exact: true }).click();
  await page.locator("#overview-vitals figcaption").scrollIntoViewIfNeeded();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  await expect(page.locator("html")).toHaveClass(/\bperformance-mode\b/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  if (shotDir) {
    await page.screenshot({ path: join(shotDir, "web-vitals-mobile-dark.png"), fullPage: false });
  }

  const patient = await page.request.post(native.apiUrl + "/api/patients", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente Teste Retificação",
        documentId: syntheticCpf(),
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
    data: {
      patientId: id,
      weightKg: 40,
      heightCm: 150,
      takenAt: "2026-12-01T10:00:00Z",
      notes: "Aferição sintética a retificar",
    },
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

  await page.goto(native.webUrl + "/patients/" + id + "?tab=cadastro");
  const req = () =>
    page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/care-plan"),
    );
  await page.getByRole("button", { name: "Adicionar meta", exact: true }).click();
  await page.getByLabel("Título", { exact: true }).fill("Meta sintética");
  await page.getByLabel("Finalidade", { exact: true }).fill("Acompanhar resultado");
  await page.getByLabel("Motivo da alteração", { exact: true }).fill("Confirmado no atendimento");
  const save = page.getByRole("button", { name: "Confirmar alteração", exact: true });
  await save.focus();
  await expect(save).toBeFocused();
  const refreshPending = Promise.withResolvers<void>(),
    releaseRefresh = Promise.withResolvers<void>();
  await page.route("**/care-plan", async (route) => {
    if (route.request().method() === "GET") {
      refreshPending.resolve();
      await releaseRefresh.promise;
    }
    await route.continue();
  });
  try {
    const [first] = await Promise.all([req(), save.press("Enter")]);
    expect(first.status()).toBe(200);
    await refreshPending.promise;
    await expect(
      page.getByRole("button", { name: "Adicionar intervenção", exact: true }),
    ).toBeDisabled();
  } finally {
    releaseRefresh.resolve();
  }
  await page.getByRole("button", { name: "Adicionar intervenção", exact: true }).click();
  await page.getByLabel("Título", { exact: true }).fill("Rever evolução");
  await page
    .getByLabel("Meta vinculada", { exact: true })
    .selectOption({ label: "Meta sintética" });
  await page.getByLabel("Motivo da alteração", { exact: true }).fill("Planejamento manual");
  const [second] = await Promise.all([req(), save.click()]);
  expect(second.status()).toBe(200);
  await page.reload();
  await expect(page.getByText(/Rever evolução · Planejada/u)).toBeVisible();
  await expect(page.getByText(/Meta sintética · Ativa/u)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
