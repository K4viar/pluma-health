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

test("renders vital and lab evolution charts with keyboard inspection, comparison, dark mode, performance mode, and mobile layout", async ({
  native,
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await setupFirstAdmin(page, { origin: native.webUrl });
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

  await page.getByText("Evolução dos exames laboratoriais", { exact: true }).click();
  await expect(page.locator("#overview-labs figcaption")).toContainText("Creatinina sérica");
  await page
    .locator("#overview-labs")
    .getByRole("combobox", { name: /Parâmetro/u })
    .selectOption({
      label: "Perfil lipídico (mg/dL)",
    });
  const ldlLegend = page
    .locator("#overview-labs figure")
    .getByRole("button", { name: "Colesterol LDL" });
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "true");
  await ldlLegend.click();
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "false");
  await ldlLegend.click();
  await expect(ldlLegend).toHaveAttribute("aria-pressed", "true");

  const labToggle = page.getByText("Evolução dos exames laboratoriais", { exact: true });
  await labToggle.click();
  await expect(page.locator("#overview-labs figure")).toHaveCount(0);
  await labToggle.click();
  await expect(page.locator("#overview-labs figcaption")).toContainText("Perfil lipídico");
  await expectNoSeriousAccessibilityViolations(page);

  const shotDir = process.env.PLUMA_TRENDS_SCREENSHOT_DIR;
  if (shotDir) {
    mkdirSync(shotDir, { recursive: true });
    await page.locator("#overview-vitals figure").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shotDir, "web-vitals-light.png"), fullPage: false });
    await page.locator("#overview-labs figure").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(shotDir, "web-labs-light.png"), fullPage: false });
  }

  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  await expect(page.getByText("Evolução dos exames laboratoriais", { exact: true })).toBeVisible();
  await page.getByText("Evolução dos exames laboratoriais", { exact: true }).click();
  await expect(page.locator("figcaption").filter({ hasText: "Creatinina sérica" })).toBeVisible();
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
});
