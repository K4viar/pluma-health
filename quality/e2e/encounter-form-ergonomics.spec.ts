import { expect, test, type Locator } from "@playwright/test";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import {
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  signInAsAdmin,
} from "./helpers";

for (const theme of ["light", "dark"] as const) {
  test("clinical form ergonomics at notebook resolution: " + theme, async ({ page }, testInfo) => {
    test.setTimeout(70_000);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await signInAsAdmin(page);
    await createPatientAndOpen(page, {
      name: "Paciente Ergonomia Sintético " + theme,
      cpf: syntheticCpf(),
    });
    await page.getByRole("tab", { name: "Consulta", exact: true }).click();
    await page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click();
    const capture = async (name: string) =>
      page.screenshot({
        path: testInfo.outputPath(theme + "-" + name + ".png"),
        animations: "disabled",
      });
    const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
    const conduct = async (name: string) => {
      await tools.getByRole("button", { name, exact: true }).click();
    };
    const tabsTo = async (target: Locator, key: "Tab" | "Shift+Tab") => {
      for (let count = 0; count <= 20; count++) {
        // eslint-disable-next-line no-await-in-loop -- Measure consecutive native keyboard focus transitions.
        if (await target.evaluate((el) => document.activeElement === el)) return count;
        // eslint-disable-next-line no-await-in-loop -- Measure consecutive native keyboard focus transitions.
        await page.keyboard.press(key);
      }
      return null;
    };
    if (theme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
    else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/u);
    const reason = page.getByRole("textbox", { name: "Motivo do atendimento", exact: true });
    const assessment = page.getByRole("textbox", { name: "Avaliação", exact: true });
    const plan = page.getByRole("textbox", { name: "Conduta", exact: true });
    await expect(reason).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("navigation", { name: "Etapas do atendimento" })).toHaveCount(0);
    const steps = page.getByLabel("Ferramentas do atendimento");
    const transcription = page.getByRole("link", { name: "Configurar transcrição" });
    await expect(transcription).toHaveCount(0);
    await expect(steps.getByRole("button", { name: "Revisar propostas" })).toHaveCount(0);
    await expect(steps.getByRole("button", { name: "Condutas" })).toBeVisible();
    await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    await page.getByLabel("Escolha sobre IA neste atendimento").selectOption("informed");
    const informed = page.getByText("Uso de IA · Paciente informado sobre o uso de IA", {
      exact: true,
    });
    await expect(informed).toBeVisible();
    await informed.click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(reason).toBeInViewport({ ratio: 1 });
    await expect(transcription).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 500));
    await expect(steps.getByRole("button", { name: "Revisar propostas" })).toBeInViewport();
    await steps.getByRole("button", { name: "Revisar propostas" }).click();
    await expect(page.getByTestId("scribe-merge-button")).toBeInViewport({ ratio: 1 });
    await page.getByRole("tab", { name: /Evolução/u }).click();
    await reason.fill("Consulta sintética");
    await reason.press("Tab");
    await expect(assessment).toBeFocused();
    await assessment.fill("Avaliação sintética.");
    await assessment.press("Tab");
    await expect(plan).toBeFocused();
    await plan.fill("Conduta sintética.");
    await page.getByRole("button", { name: "Salvar atendimento", exact: true }).click();
    await expect(page.getByText("Salvo no prontuário", { exact: true })).toBeVisible();
    await plan.fill("Conduta sintética atualizada.");
    const staleSaved = await page.getByText("Salvo no prontuário", { exact: true }).isVisible();
    await capture("evolution-edited");
    await conduct("Receitas");
    await expect(tools.getByRole("textbox", { name: "Medicamento", exact: true })).toBeVisible();
    await tools
      .getByRole("textbox", { name: "Medicamento", exact: true })
      .fill("Medicamento sintético");
    await tools.getByRole("button", { name: "Adicionar medicamento", exact: true }).press("Enter");
    const second = tools.getByRole("textbox", { name: "Medicamento 2", exact: true });
    await expect(second).toBeVisible();
    const addFocusKeys = await tabsTo(second, "Shift+Tab");
    await capture("prescription-second-medication");
    await tools.getByRole("button", { name: "Remover medicamento 2" }).click();
    await expect(tools.getByRole("textbox", { name: "Medicamento", exact: true })).toHaveValue(
      "Medicamento sintético",
    );
    await conduct("Exames");
    const group = tools.getByRole("button", { name: "Check-up", exact: true });
    await group.press("Enter");
    const indication = tools.getByRole("textbox", { name: "Indicação clínica", exact: true });
    const examFocusKeys = await tabsTo(indication, "Tab");
    await indication.fill("Indicação sintética.");
    await capture("exam-form");
    await conduct("Atestados");
    const type = tools.getByRole("combobox", { name: "Tipo", exact: true });
    await type.selectOption("medical_leave");
    await tools.getByLabel("Data inicial", { exact: true }).fill("2025-01-10");
    await expect(tools.getByText("Afastamento exige data inicial e período.")).toBeVisible();
    await expect(tools.getByRole("button", { name: "Revisar atestado" })).toBeDisabled();
    await capture("certificate-validation");
    await conduct("Sinais");
    const vitals = tools.locator("[data-conduct-active='true']");
    const fr = tools.getByRole("spinbutton", { name: "FR (irpm)", exact: true });
    await fr.fill("2");
    await expect(tools.getByRole("button", { name: "Salvar sinais", exact: true })).toBeDisabled();
    const respiratoryError = await tools
      .getByText("Informe uma frequência respiratória inteira entre 4 e 120 irpm.", { exact: true })
      .isVisible();
    await capture("vitals-validation");
    await fr.fill("16");
    const patchPattern = "**/api/consultations/*/form-drafts/vitals";
    await page.route(patchPattern, async (route) => {
      if (route.request().method() === "PATCH") await route.abort("failed");
      else await route.continue();
    });
    await tools.getByRole("spinbutton", { name: "FC", exact: true }).fill("77");
    await expect(tools.getByText("Rascunho ainda não protegido", { exact: true })).toBeVisible();
    await expect(tools.getByRole("spinbutton", { name: "FC", exact: true })).toHaveValue("77");
    const retry = vitals.getByRole("button", { name: "Tentar proteger novamente", exact: true });
    const directRetry = await retry.isVisible();
    await capture("draft-error");
    await page.unroute(patchPattern);
    expect(directRetry).toBe(true);
    await retry.click();
    await expect(
      vitals.getByText("Rascunho protegido no servidor criptografado", { exact: true }),
    ).toBeVisible();
    await expect(tools.getByRole("spinbutton", { name: "FC", exact: true })).toHaveValue("77");
    await expect(fr).toHaveValue("16");
    await capture("draft-recovered");
    const metrics = {
      theme,
      addFocusKeys,
      examFocusKeys,
      staleSaved,
      respiratoryError,
      directRetry,
    };
    console.log("form-ergonomics", JSON.stringify(metrics));
    await testInfo.attach("form-ergonomics", {
      body: JSON.stringify(metrics),
      contentType: "application/json",
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      1366,
    );
    await expectNoSeriousAccessibilityViolations(page);
    expect(addFocusKeys).toBe(0);
    expect(examFocusKeys).toBe(1);
    expect(staleSaved).toBe(false);
    expect(respiratoryError).toBe(true);
  });
}

test("outside-encounter form requires deliberate discard before navigating away", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente sintético sem consulta",
    cpf: syntheticCpf(),
  });
  await page.getByRole("tab", { name: "Atestados", exact: true }).click();
  const date = page.getByLabel("Data de comparecimento", { exact: true });
  await date.fill("2025-01-10");
  const leave = page.getByRole("tab", { name: "Receitas", exact: true });
  await leave.click();
  await page.getByRole("button", { name: "Continuar editando" }).click();
  await expect(date).toHaveValue("2025-01-10");
  await leave.click();
  await page.getByRole("button", { name: "Descartar e sair" }).click();
  await expect(leave).toHaveAttribute("aria-selected", "true");
});
