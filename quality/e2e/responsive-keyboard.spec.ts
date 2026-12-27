import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signIn,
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

test("keyboard journey goes from dashboard queue through encounter start, save, back and return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Jornada Teclado",
    cpf: "70548445052",
  });

  // Back to dashboard via navigation
  await openMainNavigation(page, "Painel");
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();

  // Open new appointment form on dashboard and schedule for today via keyboard
  await page.getByRole("button", { name: "Novo agendamento" }).focus();
  await page.keyboard.press("Enter");
  const picker = page.getByPlaceholder(/nome|cpf/iu).first();
  await picker.fill("70548445052");
  await page
    .getByRole("button", { name: /Paciente Jornada Teclado/u })
    .first()
    .click();
  const scheduleButton = page.getByRole("button", { name: "Agendar", exact: true });
  await expect(scheduleButton).toBeEnabled();
  await scheduleButton.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("article", { name: "Agendamento de Paciente Jornada Teclado" }),
  ).toBeVisible();

  // Focus queue row and press Enter to open patient chart
  const row = page.getByRole("article", { name: "Agendamento de Paciente Jornada Teclado" });
  await row.focus();
  await expect(row).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Paciente Jornada Teclado" })).toBeVisible();

  // Open encounter via Alt+N shortcut (with no modal open)
  await page.keyboard.press("Alt+n");
  await expect(page).toHaveURL(/tab=consulta/u);
  await expect(page.getByRole("tab", { name: "Consulta", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  // Switch tabs with Alt+P, Alt+E, Alt+A and open global palette with Ctrl+Shift+K
  await page.keyboard.press("Alt+p");
  await expect(page).toHaveURL(/tab=receitas/u);
  await page.keyboard.press("Alt+e");
  await expect(page).toHaveURL(/tab=exames/u);
  await page.keyboard.press("Alt+a");
  await expect(page).toHaveURL(/tab=atestados/u);
  await page.keyboard.press("Control+Shift+K");
  const globalPalette = page.getByRole("dialog", { name: "Busca global" });
  await expect(globalPalette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(globalPalette).toBeHidden();

  // Verify Alt+E does not navigate while Help dialog is open
  await page.getByRole("button", { name: "Ajuda" }).click();
  const helpDialog = page.getByRole("dialog", { name: "Ajuda e atalhos" });
  await expect(helpDialog).toBeVisible();
  await page.keyboard.press("Alt+e");
  await expect(page).toHaveURL(/tab=atestados/u);
  await page.keyboard.press("Escape");
  await expect(helpDialog).toBeHidden();

  // Start encounter, navigate back to dashboard
  await page
    .getByRole("button", { name: /Iniciar consulta|Iniciar atendimento/u })
    .first()
    .focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tab=consulta/u);
  await page.keyboard.press("Control+s");
  await expectNoSeriousAccessibilityViolations(page);

  await openMainNavigation(page, "Painel");
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
});

test("Phase 6 surfaces: CSV import, ZIP chart export, dark/mobile audit, and reception isolation", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 850 });
  await signInAsAdmin(page);

  // 1. Safe CSV import wizard (4 steps: upload -> column mapping -> dry-run preview -> apply)
  const importedCpf = "52998224725";
  await openMainNavigation(page, "Pacientes");
  await page.getByRole("button", { name: "Importar pacientes" }).click();
  const importDialog = page.getByRole("dialog", { name: "Importar pacientes (CSV/JSON)" });
  await expect(importDialog).toBeVisible();
  await importDialog.locator('input[type="file"]').setInputFiles({
    name: "pacientes-sinteticos.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "\uFEFFNome;CPF;Data_Nascimento;Sexo;Telefone\n" +
        `Paciente Importado E2E;${importedCpf};10/04/1988;Feminino;11988881234\n`,
      "utf8",
    ),
  });
  await importDialog.getByRole("button", { name: "Analisar colunas" }).click();
  await expect(importDialog.getByText("Etapa 2 de 4")).toBeVisible();
  await importDialog.getByRole("button", { name: "Gerar pré-visualização" }).click();
  await expect(importDialog.getByText("Etapa 3 de 4")).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  await importDialog.getByRole("button", { name: /Aplicar importação/u }).click();
  await expect(importDialog.getByText("Etapa 4 de 4")).toBeVisible();
  await expect(importDialog.getByText("Criado", { exact: true })).toBeVisible();
  await importDialog.getByRole("button", { name: "Concluir" }).click();
  await expect(importDialog).toBeHidden();

  // 2. Versioned ZIP bundle export with recipient minimization & confirmation guard
  await page.getByLabel("Buscar paciente ou grupo").fill(importedCpf);
  await page.getByRole("link", { name: /Paciente Importado E2E/u }).click();
  await expect(page.getByRole("heading", { name: "Paciente Importado E2E" })).toBeVisible();
  await page.getByRole("button", { name: /Mais ações/u }).click();
  await page.getByRole("menuitem", { name: "Exportar e imprimir", exact: true }).click();
  await page.getByRole("menuitem", { name: "Exportar prontuário", exact: true }).click();
  const exportDialog = page.getByRole("dialog", { name: /Exportar prontuário/u });
  await expect(exportDialog).toBeVisible();
  await expect(
    exportDialog.getByRole("combobox", { name: /Destinatário da exportação/u }),
  ).toHaveValue("patient");
  await expect(exportDialog.getByRole("combobox", { name: /Formato do arquivo/u })).toHaveValue(
    "bundle",
  );
  await exportDialog
    .getByRole("textbox", { name: /Finalidade auditável da exportação/u })
    .fill("Cópia sintética para conferência E2E");
  await exportDialog
    .getByLabel(
      "Conferi a identidade, o destinatário, a finalidade e o destino do arquivo sem criptografia.",
    )
    .check();
  await exportDialog
    .getByLabel("Digite EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA")
    .fill("EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA");
  const [bundleResponse] = await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes("/api/exports/patients/") &&
        res.url().endsWith("/bundle") &&
        res.request().method() === "POST",
    ),
    exportDialog.getByRole("button", { name: "Baixar pacote ZIP" }).click(),
  ]);
  expect(bundleResponse.status()).toBe(200);
  expect(bundleResponse.headers()["content-type"]).toBe("application/zip");
  await expect(exportDialog).toBeHidden();

  // 3. Paginated audit page in dark mode + 390px mobile viewport
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    localStorage.setItem("theme", "dark");
    document.documentElement.classList.add("dark");
  });
  await openMainNavigation(page, "Auditoria");
  await expect(page.getByRole("heading", { name: "Auditoria", exact: true })).toBeVisible();
  await page.getByText("Buscar e filtrar", { exact: true }).click();
  await expect(page.getByLabel("Tipo de registro")).toBeVisible();
  await expect(page.getByRole("button", { name: "Exportar CSV" })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expectNoSeriousAccessibilityViolations(page);

  // 4. Reception role isolation & scheduling workflow
  const receptionCreds = {
    name: "Recepção E2E",
    email: "reception-e2e@example.invalid",
    password: "SYNTHETIC_RECEPTION_E2E_PASSWORD",
  };
  const createUser = await page.request.post(`${apiBaseUrl}/api/users`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { ...receptionCreds, role: "reception" },
  });
  expect(createUser.status(), await createUser.text()).toBe(201);

  await page.setViewportSize({ width: 1280, height: 850 });
  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/u);
  await signIn(page, receptionCreds);
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  // Reception sees no clinical worklist strip, no empty Clínica & IA group, and no clinical nav links
  await expect(page.getByRole("navigation", { name: "Resumo do dia" })).toHaveCount(0);
  await expect(page.getByText("Clínica & IA", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Atendimentos", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Auditoria", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "MedCalc", exact: true })).toHaveCount(0);
  // Reception schedules an appointment targeting a clinical professional
  await page.getByRole("button", { name: "Novo agendamento" }).click();
  await expect(page.getByLabel("Profissional")).toBeVisible();
  await page
    .getByPlaceholder(/nome|cpf/iu)
    .first()
    .fill(importedCpf);
  await page
    .getByRole("button", { name: /Paciente Importado E2E/u })
    .first()
    .click();
  const conflictReason = page.getByLabel("Motivo do encaixe");
  const bookButton = page.getByRole("button", { name: "Agendar", exact: true });
  await expect
    .poll(async () => (await conflictReason.isVisible()) || (await bookButton.isEnabled()))
    .toBe(true);
  if (await conflictReason.isVisible()) {
    await conflictReason.fill("Encaixe autorizado pela recepção");
    await page.getByLabel("Confirmo o encaixe apesar dos conflitos atuais").check();
  }
  await expect(bookButton).toBeEnabled();
  await bookButton.click();
  await expect(
    page.getByRole("article", { name: "Agendamento de Paciente Importado E2E" }),
  ).toBeVisible();
  // Opening the patient shows demographic-only cadastro (no clinical tabs)
  await page.getByRole("article", { name: "Agendamento de Paciente Importado E2E" }).click();
  await expect(page.getByRole("heading", { name: "Paciente Importado E2E" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Consulta", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Receitas", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Salvar cadastro" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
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
    await expect(page.getByText("Cadastro atualizado")).toBeVisible();
  }
  await registrationTab.press("Home");
  await expect(summaryTab).toHaveAttribute("aria-selected", "true");

  const helpButton = page.getByRole("button", { name: "Ajuda" });
  await helpButton.click();
  const helpDialog = page.getByRole("dialog", { name: "Ajuda e atalhos" });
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
    await expect(page.getByRole("heading", { name: "Paciente Responsivo E2E" })).toBeVisible();
  }
}
