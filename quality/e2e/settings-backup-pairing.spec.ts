import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  createManualPairingToken,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
  vaultMasterPassphrase,
} from "./helpers";

test("settings preserve document headers, encrypted backup preflight, and pairing", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signInAsAdmin(page);
  await openMainNavigation(page, "Configurações");
  await expect(page.getByRole("heading", { name: "Configurações" })).toBeVisible();
  await page.getByRole("button", { name: "Acesso local e Tailscale", exact: true }).click();
  await page.getByRole("button", { name: "Testar conexão" }).click();
  await expect(page.getByText("Servidor disponível.")).toBeVisible();
  await page.getByRole("button", { name: "Documentos", exact: true }).click();
  await page.getByLabel("Médico/profissional").fill("Dra. E2E");
  await page.getByLabel("CRM/UF").fill("CRM-SP 123456");
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByText("Configurações salvas.")).toBeVisible();

  await page.getByRole("button", { name: "Equipe e pareamento", exact: true }).click();
  const usersPanel = page
    .getByRole("heading", { name: "Usuários e sessões" })
    .locator("xpath=ancestor::section");
  await usersPanel.getByLabel("Nome", { exact: true }).fill("Médico E2E");
  await usersPanel.getByLabel("E-mail (opcional)", { exact: true }).fill("medico-e2e@example.com");
  await usersPanel.getByLabel("Senha inicial", { exact: true }).fill("temporary-password");
  await usersPanel.getByLabel("Confirmar senha inicial").fill("temporary-password");
  await usersPanel.getByRole("button", { name: "Criar usuário" }).click();
  await expect(usersPanel.getByText("Médico E2E")).toBeVisible();
  await usersPanel.getByLabel("Perfil de Médico E2E").selectOption("viewer");
  await expect(page.getByRole("status").filter({ hasText: "Perfil atualizado" })).toBeVisible();
  await usersPanel.getByRole("button", { name: "Redefinir senha" }).click();
  await usersPanel.getByLabel("Nova senha temporária").fill("reset-password-e2e");
  await usersPanel.getByLabel("Confirmar nova senha").fill("reset-password-e2e");
  await usersPanel.getByLabel("Motivo auditável").fill("Solicitação do usuário no teste E2E");
  await usersPanel.getByRole("button", { name: "Confirmar redefinição" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Senha redefinida" })).toBeVisible();

  await usersPanel.getByLabel("Nome", { exact: true }).fill("Clínico E2E");
  await usersPanel.getByLabel("E-mail (opcional)", { exact: true }).fill("clinico-e2e@example.com");
  await usersPanel.getByLabel("Senha inicial", { exact: true }).fill("clinician-password-e2e");
  await usersPanel.getByLabel("Confirmar senha inicial").fill("clinician-password-e2e");
  await usersPanel.getByRole("button", { name: "Criar usuário" }).click();
  await expect(usersPanel.getByText("Clínico E2E")).toBeVisible();

  await expect(
    page.getByRole("link", { name: "Configurar acesso local e Tailscale" }),
  ).toBeVisible();
  const token = await createManualPairingToken(page, "Tablet E2E");

  await page.getByRole("button", { name: "Backup e dados", exact: true }).click();
  await page.getByRole("button", { name: "Criar cópia completa agora" }).click();
  const backupLink = page.getByRole("link", { name: "Baixar .plumavault", exact: true }).first();
  await expect(backupLink).toBeVisible();
  const downloadPromise = page.waitForEvent("download");
  await backupLink.click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/\.plumavault$/u);
  const downloadPath = await download.path();
  expect(downloadPath).toBeTruthy();
  if (!downloadPath) throw new Error("Native backup download missing");
  await page.getByLabel("Arquivo de recuperação (.plumavault)").setInputFiles(downloadPath);
  await page.getByRole("button", { name: "Enviar arquivo criptografado" }).click();
  await expect(page.getByText("Arquivo recebido em área temporária criptografada.")).toBeVisible();
  await page.getByLabel("Senha de recuperação da cópia").fill(vaultMasterPassphrase);
  await page.getByRole("button", { name: "Validar cópia antes de restaurar" }).click();
  await expect(page.getByText(/Prévia validada:/u)).toBeVisible();
  await page.getByLabel("Digite RESTAURAR para confirmar").fill("RESTAURAR");
  await page.getByRole("button", { name: "Usar na restauração", exact: true }).first().click();
  await expect(page.getByText(/Prévia validada:/u)).toHaveCount(0);
  await expect(page.getByText("Cópia do servidor selecionada para restauração.")).toBeVisible();
  await page.getByLabel("Senha de recuperação da cópia").fill(vaultMasterPassphrase);
  await page.getByRole("button", { name: "Validar cópia antes de restaurar" }).click();
  await expect(page.getByText(/Prévia validada:/u)).toBeVisible();
  await expect(page.getByLabel("Digite RESTAURAR para confirmar")).toBeEmpty();
  const verificationCard = page.getByRole("region", { name: "Estado de recuperação verificada" });
  await expect(verificationCard).toBeVisible();
  await expect(verificationCard.getByText("Arquivo verificado em disco")).toBeVisible();
  await expect(
    verificationCard.getByText("Nenhuma restauração aplicada registrada neste cofre"),
  ).toBeVisible();
  await expect(
    verificationCard.getByText("Última prévia verificada (isolada, sem substituir o cofre)"),
  ).toBeVisible();
  await expect(
    verificationCard.getByText(
      "Pastas distintas neste computador não garantem discos físicos separados.",
    ),
  ).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("html").evaluate((element) => element.classList.add("dark"));
  await expect(verificationCard).toBeVisible();
  const createBackupButton = page.getByRole("button", { name: "Criar cópia completa agora" });
  await createBackupButton.focus();
  await expect(createBackupButton).toBeFocused();
  expect(
    await verificationCard.evaluate(
      (node) => node.getBoundingClientRect().right <= window.innerWidth + 1,
    ),
  ).toBe(true);
  await page.locator("html").evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().iterations !== Infinity) animation.finish();
    }
  });
  await expectNoSeriousAccessibilityViolations(page);
  await page.locator("html").evaluate((element) => element.classList.remove("dark"));
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/u);
  await page.goto("/pairing");
  await expect(page).toHaveURL(/\/pairing$/u);
  await page.getByRole("tab", { name: "Tenho o token" }).click();
  await page.getByLabel("Token de pareamento").fill(token);
  await page.getByLabel("Nome deste dispositivo").fill("Tablet E2E");
  await page.getByRole("button", { name: "Validar e conectar" }).click();
  await expect(page.getByText("Token validado para este acesso inicial")).toBeVisible();
  await expect(page.getByRole("link", { name: "Entrar no prontuário" })).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  const forbiddenUrls: string[] = [];
  page.on("response", (response) => {
    if (response.status() === 403) {
      forbiddenUrls.push(response.url());
    }
  });
  await assertRestrictedAccount(page, {
    name: "Clínico E2E",
    password: "clinician-password-e2e",
    roleLabel: "Médico/Clínico",
  });
  await assertRestrictedAccount(page, {
    name: "Médico E2E",
    password: "reset-password-e2e",
    roleLabel: "Somente leitura",
  });
  expect(forbiddenUrls).toEqual([]);
});

async function assertRestrictedAccount(
  page: Page,
  account: { name: string; password: string; roleLabel: string },
): Promise<void> {
  await page.goto("/login");
  await page.getByRole("radio", { name: new RegExp(account.name, "u") }).click();
  await page.getByLabel("Senha do perfil", { exact: true }).fill(account.password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expect(page.getByText(account.roleLabel, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Auditoria", exact: true })).toHaveCount(0);
  await openMainNavigation(page, "Configurações");
  await expect(page.getByRole("button", { name: "Equipe e pareamento", exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole("button", { name: "Documentos", exact: true })).toHaveCount(0);
  await page.goto("/settings?section=team");
  await expect(
    page.getByRole("heading", { name: "Seção restrita ao administrador" }),
  ).toBeVisible();
  await page.goto("/settings?section=documents");
  await expect(
    page.getByRole("heading", { name: "Seção restrita ao administrador" }),
  ).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
}

test("offline password login and manual encounter run without third-party origins, and disconnect flags unconfirmed writes without auto-retry", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const externalRequests: string[] = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      externalRequests.push(route.request().url());
      return route.abort("blockedbyclient");
    }
    return route.continue();
  });

  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Offline E2E",
    cpf: "390.533.447-05",
  });
  await page.getByRole("button", { name: "Iniciar consulta", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Registro do atendimento" })).toBeVisible();
  await page.getByLabel("Motivo do atendimento").fill("Revisão clínica totalmente offline");
  await page.getByLabel("Avaliação", { exact: true }).fill("Evolução estável sem sinais de alarme");
  await page.getByLabel("Conduta", { exact: true }).fill("Manter acompanhamento ambulatorial");
  await page.getByRole("button", { name: "Revisar e concluir" }).first().click();
  const completionDialog = page.getByRole("dialog", { name: "Concluir atendimento" });
  await expect(completionDialog).toBeVisible();
  await completionDialog.getByRole("button", { name: "Confirmar conclusão" }).click();
  await expect(completionDialog).toBeHidden();
  expect(externalRequests).toEqual([]);

  // Simulate a transport drop during an active write and confirm zero automatic retry.
  let patientCreateAttempts = 0;
  let dropWrites = true;
  await page.route("**/api/patients", (route) => {
    if (route.request().method() === "POST" && dropWrites) {
      patientCreateAttempts += 1;
      return route.abort("failed");
    }
    return route.continue();
  });
  await openMainNavigation(page, "Pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  const drawer = page.getByRole("dialog", { name: "Novo paciente" });
  await drawer.getByLabel("Nome completo").fill("Paciente Interrompido E2E");
  await drawer.getByLabel("Nascimento", { exact: true }).fill("10/03/1988");
  await drawer.getByLabel("CPF").fill("456.789.123-64");
  await drawer.getByRole("button", { name: "Criar e abrir prontuário" }).click();

  await expect(
    page.getByRole("heading", { name: "Conexão interrompida com envio pendente" }),
  ).toBeVisible();
  await expect(page.getByText("Envio pendente — não confirmado")).toBeVisible();
  await expect(page.getByText(/não repete escritas automaticamente/u)).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);

  dropWrites = false;
  await page.getByRole("button", { name: "Reconectar", exact: true }).click();
  const dismissNotice = page.getByRole("button", { name: "Entendi, conferir prontuário" });
  await expect(dismissNotice).toBeVisible();
  expect(patientCreateAttempts).toBe(1);
  await expect(
    page.getByText(/A conexão anterior caiu durante um envio não confirmado/u),
  ).toBeVisible();
  await expectNoSeriousAccessibilityViolations(page);
  await dismissNotice.click();
  await expect(dismissNotice).toBeHidden();
});
