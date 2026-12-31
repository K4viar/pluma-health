import { Schema } from "effect";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import type { LocalResourcesStatus, StrataModelCatalog } from "@pluma/contracts/ai/local-resources";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  apiBaseUrl,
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
  const medicoRow = usersPanel.getByRole("listitem").filter({ hasText: "Médico E2E" });
  await medicoRow.getByLabel("Perfil de Médico E2E").selectOption("viewer");
  await expect(page.getByRole("status").filter({ hasText: "Perfil atualizado" })).toBeVisible();
  await medicoRow.getByRole("button", { name: "Redefinir senha" }).click();
  await medicoRow.getByLabel("Nova senha temporária").fill("reset-password-e2e");
  await medicoRow.getByLabel("Confirmar nova senha").fill("reset-password-e2e");
  await medicoRow.getByLabel("Motivo auditável").fill("Solicitação do usuário no teste E2E");
  await medicoRow.getByRole("button", { name: "Confirmar redefinição" }).click();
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
  const deltaPanel = page.getByTestId("vault-delta-panel");
  await expect(deltaPanel).toBeVisible();
  await expect(deltaPanel.getByText(/Sequência local/u)).toBeVisible();

  const deltaDownload = page.waitForEvent("download");
  await page.getByTestId("delta-export-button").click();
  const artifact = await deltaDownload;
  expect(artifact.suggestedFilename().endsWith(".plumadelta")).toBe(true);
  await expect(page.getByTestId("delta-export-receipt")).toContainText("SHA-256:");

  const downloadedPath = await artifact.path();
  await page.getByTestId("delta-file-input").setInputFiles(downloadedPath);
  await page.getByTestId("delta-preflight-button").click();
  await expect(page.getByTestId("delta-preflight-preview")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("delta-preflight-preview")).toContainText("Prévia autenticada");
  await page.getByRole("button", { name: "Descartar prévia" }).click();
  await expect(page.getByTestId("delta-preflight-preview")).toBeHidden();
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
    cpf: "731.482.956-09",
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

  dropWrites = false;
  await page.getByRole("button", { name: "Reconectar", exact: true }).click();
  const dismissNotice = page.getByRole("button", { name: "Entendi, conferir prontuário" });
  await expect(dismissNotice).toBeVisible();
  expect(patientCreateAttempts).toBe(1);
  await expect(
    page.getByText(/A conexão anterior caiu durante um envio não confirmado/u),
  ).toBeVisible();
  await dismissNotice.click();
  await expect(dismissNotice).toBeHidden();
});

test("local resource installation shows progress, cancellation, and the hardware catalog", async ({
  page,
}) => {
  test.setTimeout(45_000);
  await signInAsAdmin(page);
  const initial: LocalResourcesStatus = {
    supported: true,
    installingAll: false,
    directory: "C:/Pluma Health/data",
    availableDiskBytes: 100_000_000_000,
    resources: [
      {
        id: "ocr",
        installed: false,
        enabled: false,
        version: null,
        update: null,
        rollback: null,
        occupiedBytes: 0,
        downloadBytes: 100_000_000,
        requiredFreeBytes: 300_000_000,
        hardwareWarning: null,
        verification: null,
        job: null,
      },
    ],
  };
  const [ocr] = initial.resources;
  if (!ocr) throw new Error("Recurso OCR ausente no cenário de teste.");
  let resources = initial;
  let progressPolled = false;
  await page.route("**/api/settings/local-resources", async (route) => {
    if (route.request().method() === "POST") {
      const command: unknown = route.request().postDataJSON();
      if (JSON.stringify(command) === JSON.stringify({ kind: "installAll", ids: ["ocr"] })) {
        resources = {
          ...initial,
          installingAll: true,
          resources: [
            {
              ...ocr,
              job: {
                action: "install",
                phase: "downloading",
                completedBytes: 25_000_000,
                totalBytes: ocr.downloadBytes,
                bytesPerSecond: 2_000_000,
                message: "",
              },
            },
          ],
        };
      } else {
        expect(command).toEqual({ kind: "cancel", id: "ocr" });
        resources = initial;
      }
    } else if (resources.installingAll) {
      progressPolled = true;
    }
    await route.fulfill({ json: resources });
  });
  await page.goto("/");
  const setup = page.getByRole("heading", { name: "Prepare os recursos locais" });
  await expect(setup).toBeVisible();
  await page.getByRole("link", { name: "Preparar recursos locais" }).focus();
  await expect(page.getByRole("link", { name: "Preparar recursos locais" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/settings\?section=resources$/u);
  await page.getByRole("button", { name: "Baixar e instalar selecionados" }).click();
  await expect(page.getByRole("progressbar", { name: "Progresso do download" })).toBeVisible();
  await expect(page.getByText("25 MB de 100 MB (25%)")).toBeVisible();
  await expect(page.getByText(/16 Mbps/u)).toBeVisible();
  await expect.poll(() => progressPolled).toBe(true);
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  await expect(page.getByRole("button", { name: "Cancelar download e fila" })).toBeVisible();
  await page.getByText("Catálogo Strata", { exact: true }).click();
  await page.getByRole("button", { name: "Consultar catálogo do Strata" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("progressbar", { name: "Progresso do download" })).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Cancelar download e fila" }).click();
  await expect(page.getByRole("button", { name: "Baixar e instalar selecionados" })).toBeEnabled();

  const strata: StrataModelCatalog = {
    hardware: { kind: "nvidia", vramGiB: 12 },
    models: [
      {
        id: "SQ-10",
        downloadBytes: 10_471_526_400,
        recommendedVramGiB: 12,
      },
    ],
    recommendedModel: "SQ-10",
  };
  await page.route("**/api/settings/local-resources/strata-catalog", (route) =>
    route.fulfill({ json: strata }),
  );
  await page.getByRole("button", { name: "Consultar catálogo do Strata" }).click();
  await expect(page.getByText("Sugerido para este computador")).toBeVisible();
  await expect(page.getByText("Inkling 2 Mini SQ-10")).toBeVisible();
  await expect(page.getByRole("link", { name: "Conectar modelo em Preparar IA" })).toBeVisible();

  await page.goto("/");
  await page.getByRole("button", { name: "Agora não" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await expect(setup).toBeHidden();
});

test("professional identity is explicitly entered and persisted through the actual profile settings", async ({
  page,
}) => {
  test.setTimeout(75_000);
  await signInAsAdmin(page);
  const readSession = async () =>
    Schema.decodeUnknownSync(sessionStatusSchema)(
      await (await page.request.get(apiBaseUrl + "/api/session")).json(),
    );
  const original = (await readSession()).user;
  if (!original) throw new Error("Synthetic profile unavailable");
  try {
    await openMainNavigation(page, "Configurações");
    await page.getByRole("button", { name: "Perfil", exact: true }).click();
    const check = page.getByRole("checkbox", {
      name: "Informar e confirmar meu perfil profissional",
    });
    await check.check();
    await expect(page.getByText(/Dados autodeclarados/u)).toBeVisible();
    await page.getByLabel("Número do CRM", { exact: true }).fill("123456");
    const uf = page.getByRole("combobox", { name: "UF do CRM", exact: true });
    await uf.selectOption({ label: "SP" });
    await expect(uf).toHaveValue("SP");
    const rqe = page.getByRole("combobox", { name: "RQE", exact: true });
    await rqe.selectOption({ label: "Não possuo RQE para informar" });
    await expect(rqe).toHaveValue("none_declared");
    await page.getByLabel("Telefone profissional", { exact: true }).fill("11999999999");
    await page
      .getByLabel("E-mail profissional", { exact: true })
      .fill("synthetic-profile@example.invalid");
    await page
      .getByLabel("Endereço profissional", { exact: true })
      .fill("Endereço sintético do consultório");
    await page.getByRole("button", { name: "Salvar perfil", exact: true }).click();
    await expect(page.getByText("Perfil atualizado.", { exact: true })).toBeVisible();
    const saved = (await readSession()).user;
    expect(saved?.professionalDocumentProfile).toEqual({
      crmNumber: "123456",
      crmUf: "SP",
      rqe: { kind: "none_declared" },
      phone: "11999999999",
      email: "synthetic-profile@example.invalid",
      address: "Endereço sintético do consultório",
    });
    expect(saved?.documentProfileRevision).not.toBe(original.documentProfileRevision);
    await page.reload();
    await expect(check).toBeChecked();
    await expect(page.getByLabel("Número do CRM", { exact: true })).toHaveValue("123456");
    await expect(uf).toHaveValue("SP");
    await expect(rqe).toHaveValue("none_declared");
  } finally {
    const restored = await page.request.patch(apiBaseUrl + "/api/auth/profile", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        crm: original.crm,
        professionalDocumentProfile: original.professionalDocumentProfile ?? null,
      },
    });
    expect(restored.ok()).toBe(true);
  }
});

test("administrator can independently enable and revoke technical telemetry", async ({ page }) => {
  await signInAsAdmin(page);
  await openMainNavigation(page, "Configurações");
  await page.getByRole("button", { name: "Privacidade e diagnósticos" }).click();
  const usage = page.getByRole("checkbox", { name: /Estatísticas de utilização/ });
  const performance = page.getByRole("checkbox", { name: /Desempenho e IA/ });
  await expect(usage).not.toBeChecked();
  await usage.click();
  await expect(usage).toBeChecked();
  await expect(performance).not.toBeChecked();
  await page.reload();
  await expect(usage).toBeChecked();
  await page.getByRole("button", { name: "Desativar compartilhamento externo" }).click();
  await expect(usage).not.toBeChecked();
  await expect(page.getByText("Detalhes técnicos desta sessão")).toBeVisible();
  await page.getByText("Detalhes técnicos desta sessão", { exact: true }).click();
  await expect(page.getByRole("heading", { name: "Histórico local (30 dias)" })).toBeVisible();
  const diagnostics = page.getByRole("checkbox", { name: /Diagnósticos locais/ });
  await expect(diagnostics).toBeChecked();
  await diagnostics.click();
  await expect(diagnostics).not.toBeChecked();
  await expect(page.getByRole("heading", { name: "Histórico local (30 dias)" })).toHaveCount(0);
  await diagnostics.click();
  await expect(diagnostics).toBeChecked();
});

test("Settings test signature downloads the returned bytes and does not write clinical records", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAsAdmin(page);
  const fingerprint = "b".repeat(64);
  const pdf = Buffer.from(
    "%PDF-1.7\nSynthetic transport fixture; real PAdES checked in server tests.\n%%EOF",
  );
  const sha256 = createHash("sha256").update(pdf).digest("hex");
  const writes: string[] = [];
  let submission: unknown;
  const origin = new URL(page.url()).origin;
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
  };
  await page.route("**/api/vidaas/status", (route) =>
    route.fulfill({ headers, json: { available: false, windows: true, bound: false } }),
  );
  await page.route("**/api/vidaas/certificates", (route) =>
    route.fulfill({
      headers,
      json: {
        certificates: [
          { fingerprint, subject: "Certificado sintético", expiresAt: "2030-01-01T00:00:00.000Z" },
        ],
      },
    }),
  );
  await page.route("**/api/vidaas/smoke-local", async (route) => {
    submission = route.request().postDataJSON();
    await route.fulfill({ headers, json: { pdfBase64: pdf.toString("base64"), sha256 } });
  });
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      ["POST", "PATCH", "PUT", "DELETE"].includes(request.method()) &&
      /^\/api\/(patients|patient-documents|consultations|encounters|prescriptions|certificates|exam-requests|users)(\/|$)/u.test(
        path,
      )
    )
      writes.push(path);
  });
  await openMainNavigation(page, "Configurações");
  const group = page.getByRole("group", { name: "Testar assinatura (documento fictício)" });
  const action = group.getByRole("button", { name: "Autorizar teste e baixar PDF" });
  await expect(group).toBeVisible();
  await expect(action).toBeDisabled();
  const cpf = group.getByLabel("CPF do titular");
  await cpf.fill("12345678909");
  await cpf.focus();
  await expect(cpf).toBeFocused();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  await group.getByRole("combobox", { name: "Certificado", exact: true }).selectOption(fingerprint);
  expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const downloadEvent = page.waitForEvent("download");
  await action.click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe("pluma-teste-assinatura.pdf");
  expect(await readFile(await download.path())).toEqual(pdf);
  await expect(group.getByText(/PDF de teste assinado e verificado localmente/u)).toBeVisible();
  await expect(group.getByText(/validar\.iti\.gov\.br/u)).toBeVisible();
  expect(submission).toEqual({
    cpf: "12345678909",
    method: { provider: "windows", reviewed: true, fingerprint },
  });
  expect(writes).toEqual([]);
});
