import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
  apiBaseUrl,
} from "./helpers";

const responsivePatientCpf = "83176045271";

test("critical navigation works by keyboard at 390, 768 and 1440 pixels", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Responsivo E2E",
    cpf: responsivePatientCpf,
  });

  await openMainNavigation(page, "Pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  await page.getByLabel("Nome completo").fill("Paciente Responsivo E2E");
  await page.getByLabel("Nascimento", { exact: true }).fill("12/05/1980");
  await page.getByLabel("CPF").fill(responsivePatientCpf);
  await expect(page.getByText("Paciente possivelmente já cadastrado.")).toBeVisible();
  await expect(page.getByRole("link", { name: /Abrir Paciente Responsivo E2E/u })).toBeVisible();
  await expect(page.getByRole("button", { name: "Criar e abrir prontuário" })).toBeDisabled();

  const searchLatencies = orderNumbers(await measureSearchLatencies(page, 20));
  const p95SearchLatency =
    searchLatencies[Math.ceil(searchLatencies.length * 0.95) - 1] ?? Infinity;
  expect(p95SearchLatency).toBeLessThan(300);

  await exerciseResponsiveFlow(page, 390);
  await exerciseResponsiveFlow(page, 768);
  await exerciseResponsiveFlow(page, 1440);
});

test("a profile update from another tab preserves the unsaved clinical draft", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInAsAdmin(page);
  await createPatientAndOpen(page, { name: "Paciente Perfil Concorrente", cpf: "16899535009" });
  await page.getByRole("tab", { name: "Cadastro", exact: true }).click();
  const familyHistory = page.getByRole("textbox", { name: "Histórico familiar" });
  await familyHistory.fill("Anotação em edição");
  const colleague = await context.newPage();
  await colleague.goto(page.url());
  await colleague.getByRole("textbox", { name: "Histórico familiar" }).fill("Registro conferido");
  await colleague.getByRole("button", { name: "Salvar perfil clínico" }).click();
  const reload = page.getByRole("button", { name: "Recarregar perfil" });
  await expect(reload).toBeVisible();
  await expect(familyHistory).toHaveValue("Anotação em edição");
  await expect(page.getByRole("button", { name: "Salvar perfil clínico" })).toBeDisabled();
  await reload.focus();
  await reload.press("Enter");
  await expect(familyHistory).toHaveValue("Registro conferido");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await colleague.close();
});

async function measureSearchLatencies(
  page: Page,
  attemptsRemaining: number,
  samples: number[] = [],
): Promise<number[]> {
  if (attemptsRemaining === 0) {
    return samples;
  }

  const startedAt = performance.now();
  const response = await page.request.get(
    `${apiBaseUrl}/api/patients?search=${responsivePatientCpf}&limit=50&offset=0`,
  );
  expect(response.ok()).toBe(true);
  samples.push(performance.now() - startedAt);
  return measureSearchLatencies(page, attemptsRemaining - 1, samples);
}

function orderNumbers(values: readonly number[]): number[] {
  return values.reduce<number[]>((ordered, value) => {
    const index = ordered.findIndex((current) => current > value);
    ordered.splice(index === -1 ? ordered.length : index, 0, value);
    return ordered;
  }, []);
}

async function exerciseResponsiveFlow(page: Page, width: 390 | 768 | 1440): Promise<void> {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/");
  await openMainNavigation(page, "Pacientes");
  await page.getByLabel("Buscar paciente ou grupo").fill(responsivePatientCpf);
  await page.getByRole("link", { name: /Paciente Responsivo E2E/u }).click();
  await expect(page.getByRole("heading", { name: "Paciente Responsivo E2E" })).toBeVisible();

  const summaryTab = page.getByRole("tab", { name: "Resumo", exact: true });
  await summaryTab.focus();
  await summaryTab.press("End");
  const registrationTab = page.getByRole("tab", { name: "Cadastro", exact: true });
  await expect(registrationTab).toHaveAttribute("aria-selected", "true");
  await expect(registrationTab).toBeFocused();
  await expect(page).toHaveURL(/tab=cadastro/u);
  if (width === 390) {
    await page.getByLabel("Telefone", { exact: true }).fill("(11) 98888-1111");
    await page.getByRole("button", { name: "Salvar cadastro" }).press("Enter");
    await expect(page.getByText("Cadastro salvo e revisão registrada.")).toBeVisible();
  }
  await registrationTab.press("Home");
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");

  const helpButton = page.getByRole("button", { name: "Ajuda" });
  await helpButton.click();
  const helpDialog = page.getByRole("dialog", { name: "Ajuda rápida" });
  await expect(helpDialog).toBeVisible();
  await page.keyboard.press("Shift+Tab");
  await expect(helpDialog.getByRole("button", { name: "Fechar" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(helpDialog).toBeHidden();
  await expect(helpButton).toBeFocused();
  await expectNoSeriousAccessibilityViolations(page);

  if (width === 390) {
    await page.getByRole("tab", { name: "Receitas", exact: true }).click();
    const title = page.getByRole("heading", { name: "Receitas", exact: true });
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        title.evaluate((heading) => {
          const { x, y, width: widthLocal, height } = heading.getBoundingClientRect();
          return heading.contains(document.elementFromPoint(x + widthLocal / 2, y + height / 2));
        }),
      )
      .toBe(true);
    await expect(
      page.getByRole("heading", { name: "Paciente Responsivo E2E" }),
    ).not.toBeInViewport();
  }
}
