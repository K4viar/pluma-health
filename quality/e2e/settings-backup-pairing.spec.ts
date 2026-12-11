import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
  vaultRecoveryPassphrase,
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
  await expect(usersPanel.getByText("Perfil atualizado")).toBeVisible();
  await usersPanel.getByRole("button", { name: "Redefinir senha" }).click();
  await usersPanel.getByLabel("Nova senha temporária").fill("reset-password-e2e");
  await usersPanel.getByLabel("Confirmar nova senha").fill("reset-password-e2e");
  await usersPanel.getByLabel("Motivo auditável").fill("Solicitação do usuário no teste E2E");
  await usersPanel.getByRole("button", { name: "Confirmar redefinição" }).click();
  await expect(usersPanel.getByText("Senha redefinida")).toBeVisible();

  await usersPanel.getByLabel("Nome", { exact: true }).fill("Clínico E2E");
  await usersPanel.getByLabel("E-mail (opcional)", { exact: true }).fill("clinico-e2e@example.com");
  await usersPanel.getByLabel("Senha inicial", { exact: true }).fill("clinician-password-e2e");
  await usersPanel.getByLabel("Confirmar senha inicial").fill("clinician-password-e2e");
  await usersPanel.getByRole("button", { name: "Criar usuário" }).click();
  await expect(usersPanel.getByText("Clínico E2E")).toBeVisible();

  await page.getByLabel("Nome do celular (opcional)", { exact: true }).fill("Tablet E2E");
  await page.getByRole("button", { name: "Gerar QR Code de conexão", exact: true }).click();
  await expect(page.getByTestId("server-connect-qr")).toBeVisible();
  const connectLink = page.getByLabel("Link de conexão única", { exact: true });
  await expect(connectLink).toHaveValue(/\/pairing#connect=/u);
  const connectUrl = await connectLink.inputValue();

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
  await page.getByLabel("Senha de recuperação da cópia").fill(vaultRecoveryPassphrase);
  await page.getByRole("button", { name: "Validar cópia antes de restaurar" }).click();
  await expect(page.getByText(/Prévia validada:/u)).toBeVisible();
  await page.getByLabel("Digite RESTAURAR para confirmar").fill("RESTAURAR");
  await page.getByRole("button", { name: "Usar na restauração", exact: true }).first().click();
  await expect(page.getByText(/Prévia validada:/u)).toHaveCount(0);
  await expect(page.getByText("Cópia do servidor selecionada para restauração.")).toBeVisible();
  await page.getByLabel("Senha de recuperação da cópia").fill(vaultRecoveryPassphrase);
  await page.getByRole("button", { name: "Validar cópia antes de restaurar" }).click();
  await expect(page.getByText(/Prévia validada:/u)).toBeVisible();
  await expect(page.getByLabel("Digite RESTAURAR para confirmar")).toBeEmpty();
  await expectNoSeriousAccessibilityViolations(page);

  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/u);
  await page.goto(connectUrl);
  await expect(page).toHaveURL(/\/pairing$/u);
  await expect(page.getByLabel("Token de pareamento")).toHaveValue(/^pluma-/u);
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
