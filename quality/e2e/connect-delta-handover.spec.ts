import { expect, test } from "@playwright/test";
import {
  createManualPairingToken,
  createPatientAndOpen,
  openMainNavigation,
  signInAsAdmin,
  vaultRecoveryPassphrase,
} from "./helpers";

test.describe("One-time QR connect, voice meter, delta sync UI, and post-signing patient handover", () => {
  test("blocks phone QR on loopback and opens Microphone Mode after manual pairing", async ({
    browser,
    page,
    baseURL,
  }) => {
    await signInAsAdmin(page);

    const status = page.getByTestId("header-status-dot");
    const connectDialog = page.getByRole("dialog", { name: "Conectar celular ao servidor" });
    await status.click();
    await page.getByRole("button", { name: "Conectar celular (QR)", exact: true }).click();
    await expect(connectDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(connectDialog).toBeHidden();
    await expect(status).toBeFocused();
    await openMainNavigation(page, "Configurações");
    await page.getByRole("group", { name: "Tema" }).getByRole("button", { name: "Escuro" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await status.press("Enter");
    await page.getByRole("button", { name: "Conectar celular (QR)", exact: true }).press("Enter");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
    await expect(connectDialog.getByTestId("generate-connect-qr")).toHaveCount(0);
    await expect(connectDialog.getByTestId("server-connect-link")).toHaveCount(0);
    await connectDialog.getByRole("link", { name: "Configurar acesso local e Tailscale" }).click();
    await expect(connectDialog).toBeHidden();
    await expect(page).toHaveURL(/\/settings\?section=access$/u);
    await expect(
      page.getByText("Acesso restrito a este computador", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("open-server-connect-qr")).toHaveCount(0);
    const tailscale = page.getByRole("region", { name: "Configurar Tailscale HTTPS" });
    await tailscale.getByLabel("Porta HTTPS no Tailscale").fill("4443");
    await expect(tailscale).toContainText(
      /tailscale serve --bg --https=4443 http:\/\/127\.0\.0\.1:\d+/u,
    );

    const token = await createManualPairingToken(page, "Celular E2E");

    const phoneContext = await browser.newContext({
      ...(baseURL ? { baseURL } : {}),
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    try {
      const phone = await phoneContext.newPage();
      await phone.goto("/pairing");
      await expect(phone.getByTestId("pairing-page")).toBeVisible();
      await expect(phone).toHaveURL(/\/pairing$/u);
      await phone.getByLabel("Token de pareamento").fill(token);
      await phone.getByRole("button", { name: "Validar e conectar" }).click();
      await expect(phone.getByTestId("pairing-success")).toBeVisible();

      await phone.getByRole("link", { name: /Entrar e usar como microfone/u }).click();
      await expect(phone).toHaveURL(/\/login\?next=%2Fmicrophone/u);
      const profileGroup = phone.getByRole("radiogroup", { name: "Perfis locais" });
      if (await profileGroup.isVisible().catch(() => false)) {
        await profileGroup.getByRole("radio", { name: /Dra\. E2E/u }).click();
      }
      await phone.getByLabel("Senha do perfil", { exact: true }).fill(vaultRecoveryPassphrase);
      await phone.getByRole("button", { name: "Entrar", exact: true }).click();
      await expect(phone.getByTestId("microphone-mode-page")).toBeVisible({ timeout: 15_000 });
    } finally {
      await phoneContext.close();
    }
  });

  test("exports and preflights a signed .plumadelta file from the graphical sync panel", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    await openMainNavigation(page, "Configurações");
    await page.getByRole("button", { name: "Backup e dados", exact: true }).click();
    const deltaPanel = page.getByTestId("vault-delta-panel");
    await expect(deltaPanel).toBeVisible();
    await expect(deltaPanel.getByText(/Sequência local/u)).toBeVisible();

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("delta-export-button").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename().endsWith(".plumadelta")).toBe(true);
    await expect(page.getByTestId("delta-export-receipt")).toContainText("SHA-256:");

    const downloadedPath = await download.path();
    expect(downloadedPath).toBeTruthy();
    await page.getByTestId("delta-file-input").setInputFiles(downloadedPath);
    await page.getByTestId("delta-preflight-button").click();
    await expect(page.getByTestId("delta-preflight-preview")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("delta-preflight-preview")).toContainText("Prévia autenticada");
    await page.getByRole("button", { name: "Descartar prévia" }).click();
  });

  test("offers post-signing share with patient and print handover on consultation closing", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    const patientName = `Paciente Entrega ${Date.now()}`;
    await createPatientAndOpen(page, {
      name: patientName,
      cpf: "52998224725",
      sex: "female",
    });

    await page.getByRole("tab", { name: "Consulta", exact: true }).click();
    await page.getByRole("button", { name: "Iniciar atendimento" }).click();
    const qr = page.getByTestId("open-server-connect-qr");
    const aiChoice = page.getByLabel("Escolha sobre IA neste atendimento");
    await expect(
      page.getByText("Uso de IA · Escolha não registrada", { exact: true }),
    ).toBeVisible();
    await expect(qr).toHaveCount(0);
    await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    await aiChoice.selectOption("informed");
    await expect(
      page.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
    ).toBeVisible();
    await expect(qr).toBeVisible();
    await aiChoice.selectOption("declined");
    await expect(
      page.getByText("Uso de IA · Paciente recusou o uso de IA", { exact: true }),
    ).toBeVisible();
    await expect(qr).toHaveCount(0);

    await page.getByLabel("Motivo do atendimento").fill("Cefaleia tensional");
    await page
      .getByLabel("Avaliação", { exact: true })
      .fill("Cefaleia primária sem sinais de alarme");
    await page.getByLabel("Conduta", { exact: true }).fill("Analgesia sintomática e hidratação");

    const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
    await tools.getByRole("button", { name: "Condutas rápidas", exact: true }).click();
    await tools.getByRole("button", { name: "Receitas", exact: true }).click();
    await page.getByLabel("Medicamento", { exact: true }).fill("Dipirona 500 mg");
    await page.getByLabel("Dose", { exact: true }).fill("500 mg");
    await page.getByLabel("Via", { exact: true }).fill("Oral");
    await page.getByLabel("Frequência", { exact: true }).fill("6/6h se dor");
    await page.getByLabel("Duração", { exact: true }).fill("3 dias");
    await page.getByLabel("Quantidade", { exact: true }).fill("1 caixa");
    await page.getByRole("button", { name: "Revisar receita" }).click();
    const rxDialog = page.getByRole("dialog", { name: /Revisar e emitir/u });
    await rxDialog.getByRole("button", { name: "Confirmar emissão" }).click();
    await expect(page.getByText("1 receitas", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Revisar e concluir" }).first().click();
    const closeDialog = page.getByRole("dialog", { name: "Concluir atendimento" });
    await expect(closeDialog).toContainText("1 documento disponível para revisão após concluir");
    await closeDialog.getByRole("button", { name: "Confirmar conclusão" }).click();

    const handover = page.getByTestId("signed-documents-handover").first();
    await expect(handover).toBeVisible();
    await expect(handover).toContainText("Receita 1");
    await expect(handover).toContainText("Sem assinatura ICP-Brasil");

    await handover.getByTestId("handover-share-all").click();
    const shareDialog = page.getByTestId("share-signed-documents-dialog");
    await expect(shareDialog).toBeVisible();
    const downloadShareBtn = shareDialog.getByTestId("share-download-button");
    await expect(downloadShareBtn).toBeDisabled();
    await shareDialog.getByTestId("share-plaintext-confirm").check();
    await expect(downloadShareBtn).toBeEnabled();
    await downloadShareBtn.click();
    await expect(shareDialog.getByTestId("share-documents-feedback")).toContainText(
      "Arquivo pronto",
    );
    await shareDialog.getByRole("button", { name: "Fechar" }).click();

    await handover.getByTestId("handover-print-all").click();
    await expect(page.getByTestId("print-modal-share-patient")).toBeVisible();
    await page.getByRole("button", { name: "Fechar" }).click();
  });
});
