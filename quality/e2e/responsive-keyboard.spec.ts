import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signIn,
  signInAsAdmin,
} from "./helpers";

const responsivePatientCpf = "83176045271";

test("vault discovery gates the dashboard until the local environment is known", async ({
  page,
  context,
}) => {
  await signInAsAdmin(page);
  const dashboard = await context.newPage();
  const discoveryRequested = Promise.withResolvers<void>();
  const allowDiscovery = Promise.withResolvers<void>();
  await dashboard.route("**/api/environment", async (route) => {
    discoveryRequested.resolve();
    await allowDiscovery.promise;
    await route.continue();
  });
  try {
    await dashboard.goto("/");
    await discoveryRequested.promise;
    await expect(dashboard.getByText("Conferindo o cofre local...")).toBeVisible();
    await expect(dashboard.getByRole("heading", { name: "Painel do dia" })).toHaveCount(0);
  } finally {
    allowDiscovery.resolve();
  }

  await expect(dashboard.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(dashboard);
});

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
  const startsAt = page.getByLabel("Data e hora", { exact: true });
  await startsAt.fill((await startsAt.inputValue()).slice(0, 10) + " 14:00");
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

  await openMainNavigation(page, "Painel");
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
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

test("complex synthetic chart stays readable and clinically important records remain visible", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Densidade Sintético E2E",
    cpf: syntheticCpf(),
  });
  const patientId = new URL(page.url()).pathname.split("/").at(-1);
  const origin = new URL(page.url()).origin;
  const path = apiBaseUrl + "/api/patients/" + patientId;
  async function seed(endpoint: string, method: "POST" | "PATCH", data: object) {
    const response = await page.request.fetch(endpoint, {
      method,
      headers: { Origin: origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const summary = await (await page.request.get(path + "/clinical-summary")).json();
  const history = [
    "Paciente sintético em acompanhamento longitudinal por condições crônicas, com registros revisados em visitas anteriores.",
    "Há relato de oscilação de sintomas em períodos distintos; não há confirmação de associação causal entre sintomas e medicações.",
    "Os resultados laboratoriais foram coletados em datas diferentes. Os exames devem ser interpretados em relação ao contexto clínico de cada consulta.",
    "Histórico de seguimento com outras equipes e orientações de acompanhamento registradas nas notas anteriores.",
  ].join("\n\n");
  await seed(path + "/clinical-summary", "PATCH", {
    expectedUpdatedAt: summary.clinicalSummary.updatedAt,
    relevantHistory: history.repeat(4),
    importantNotes: history.repeat(2),
  });
  const allergies = ["Dipirona", "Penicilina", "Látex"];
  for (const label of allergies)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "allergy",
      label,
      details: "Registro sintético de reação, conferir relato original.",
    });
  await seed(apiBaseUrl + "/api/patient-safety", "POST", {
    patientId,
    category: "alert",
    label: "Alerta sintético prioritário",
    details: "Verificar antes de qualquer procedimento.",
  });
  const problems = [
    "Hipertensão arterial",
    "Diabetes mellitus tipo 2",
    "Dislipidemia",
    "Hipotireoidismo",
    "Asma",
    "Osteoartrose",
    "Enxaqueca",
    "Refluxo gastroesofágico",
    "Insônia",
    "Anemia em investigação",
  ];
  for (const label of problems)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "problem",
      label,
      details:
        "Registro sintético em acompanhamento; confirmação e evolução nas consultas anteriores.",
    });
  for (let index = 1; index <= 10; index++)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "medication",
      label: "Medicação sintética " + index,
      details: "Uso referido em registro anterior; conferir situação atual.",
    });
  for (let index = 0; index < 24; index++)
    await seed(path + "/labs", "POST", {
      analyte: index % 2 ? "creatinine" : "glucose",
      value: index % 2 ? Number((0.8 + index / 50).toFixed(2)) : 92 + index,
      unit: "mg/dL",
      measuredAt: new Date(Date.UTC(2026, 8, index + 1, 12)).toISOString(),
    });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Segurança clínica", exact: true })).toBeVisible();
  await expect(
    page.getByText("Alerta sintético prioritário", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Resultados laboratoriais", exact: true }),
  ).toBeVisible();
  const historyRegion = page.getByRole("region", { name: "História relevante", exact: true });
  const expand = historyRegion.getByRole("button", { name: "Ler texto completo" });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(historyRegion.getByText(history.repeat(4), { exact: true })).toBeVisible();
  await historyRegion.getByRole("button", { name: "Recolher texto" }).click();
  for (const label of allergies)
    await expect(page.locator("#overview-safety").getByText(label, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Problemas: 10 registros ativos" })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#overview-labs").scrollIntoViewIfNeeded();
  await expect(
    page.getByRole("heading", { name: "Resultados laboratoriais", exact: true }),
  ).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole("tab", { name: "Linha do tempo", exact: true }).click();
  const timeline = page.getByRole("tabpanel", { name: "Linha do tempo", exact: true });
  const problemsDisclosure = page
    .locator("summary")
    .filter({ hasText: "Problemas: 10 registros ativos" });
  await expect(problemsDisclosure).toBeVisible();
  await problemsDisclosure.click();
  await expect(
    problemsDisclosure.locator("..").getByText("Hipertensão arterial", { exact: false }).last(),
  ).toBeVisible();
  await problemsDisclosure.click();
  await timeline.getByLabel("Buscar na linha do tempo").fill("sem-correspondencia-sintetica");
  await expect(timeline.getByText("Nenhum registro corresponde aos filtros.")).toBeVisible();
  await timeline.getByRole("button", { name: "Limpar filtros" }).click();
  await expect(
    timeline.getByRole("heading", { name: "Creatinina sérica", exact: true }).first(),
  ).toBeVisible();

  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  const labs = page.getByRole("tabpanel", { name: "Exames", exact: true });
  await labs.getByLabel("Buscar resultado laboratorial").fill("creatinina");
  await expect(labs.getByText("12 de 24 resultados", { exact: true })).toBeVisible();
  await labs.getByRole("button", { name: "Limpar busca de exames" }).click();
  await expect(labs.getByRole("button", { name: "Mostrar mais resultados (4)" })).toBeVisible();

  await page.getByRole("tab", { name: "Revisões", exact: true }).click();
  const revisions = page.getByRole("tabpanel", { name: "Revisões", exact: true });
  const search = revisions.getByLabel("Buscar registro");
  await search.fill("creatinina");
  await expect(revisions.getByText(/registros encontrados/u)).toBeVisible();
  await revisions.getByRole("button", { name: "Limpar busca" }).click();
  await expect(search).toHaveValue("");

  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await page.getByRole("link", { name: "Ver arquivos", exact: true }).click();
  await expect(page.locator("#patient-documents-history")).toBeFocused();
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await page.getByRole("link", { name: "Ver receitas", exact: true }).click();
  await expect(page.locator("#prescriptions-history")).toBeFocused();
});

test("clinical forms preserve keyboard order and recover an unprotected draft", async ({
  page,
}) => {
  test.setTimeout(70_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Ergonomia Sintético",
    cpf: syntheticCpf(),
  });
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  await page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click();
  const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  const conduct = async (name: string) => {
    await tools.getByRole("button", { name, exact: true }).click();
  };
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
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
  await expect(page.getByText("Salvo no prontuário", { exact: true })).toBeHidden();
  await conduct("Receitas");
  await expect(tools.getByRole("textbox", { name: "Medicamento", exact: true })).toBeVisible();
  await tools
    .getByRole("textbox", { name: "Medicamento", exact: true })
    .fill("Medicamento sintético");
  await tools.getByRole("button", { name: "Adicionar medicamento", exact: true }).press("Enter");
  const second = tools.getByRole("textbox", { name: "Medicamento 2", exact: true });
  await expect(second).toBeVisible();
  await expect(second).toBeFocused();
  await tools.getByRole("button", { name: "Remover medicamento 2" }).click();
  await expect(tools.getByRole("textbox", { name: "Medicamento", exact: true })).toHaveValue(
    "Medicamento sintético",
  );
  await conduct("Exames");
  const group = tools.getByRole("button", { name: "Check-up", exact: true });
  await group.press("Enter");
  const indication = tools.getByRole("textbox", { name: "Indicação clínica", exact: true });
  await page.keyboard.press("Tab");
  await expect(indication).toBeFocused();
  await indication.fill("Indicação sintética.");
  await conduct("Atestados");
  const type = tools.getByRole("combobox", { name: "Tipo", exact: true });
  await type.selectOption("medical_leave");
  await tools.getByLabel("Data inicial", { exact: true }).fill("2025-01-10");
  await expect(tools.getByText("Afastamento exige data inicial e período.")).toBeVisible();
  await expect(tools.getByRole("button", { name: "Revisar atestado" })).toBeDisabled();
  await conduct("Sinais");
  const vitals = tools.locator("[data-conduct-active='true']");
  const fr = tools.getByRole("spinbutton", { name: "FR (irpm)", exact: true });
  await fr.fill("2");
  await expect(tools.getByRole("button", { name: "Salvar sinais", exact: true })).toBeDisabled();
  const respiratoryError = await tools
    .getByText("Informe uma frequência respiratória inteira entre 4 e 120 irpm.", { exact: true })
    .isVisible();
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
  await page.unroute(patchPattern);
  await retry.click();
  await expect(
    vitals.getByText("Rascunho protegido no servidor criptografado", { exact: true }),
  ).toBeVisible();
  await expect(tools.getByRole("spinbutton", { name: "FC", exact: true })).toHaveValue("77");
  await expect(fr).toHaveValue("16");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
  expect(respiratoryError).toBe(true);
});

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
