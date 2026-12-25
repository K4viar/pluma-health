import { expect, test } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { sessionStatusSchema } from "@pluma/contracts/auth";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import {
  configureSyntheticProfessional,
  attestSyntheticPatient,
  readActiveSyntheticEditorScope,
  prepareSyntheticDocument,
  requireReviewableDocument,
  confirmSyntheticDocument,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../fixtures/document-review";
import {
  apiBaseUrl,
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
      await phone.getByRole("tab", { name: "Tenho o token" }).click();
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

  test("only reviewed paper can print; internal records cannot enter patient handover on consultation closing", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await signInAsAdmin(page);

    const origin = new URL(page.url()).origin;
    async function send(path: string, method: "GET" | "PATCH" | "POST", body?: unknown) {
      const response = await page.request.fetch(apiBaseUrl + path, {
        method,
        headers: { Origin: origin },
        ...(body === undefined ? {} : { data: body }),
      });
      return new Response(await response.text(), { status: response.status() });
    }
    const original = Schema.decodeUnknownSync(sessionStatusSchema)(
      await (await send("/api/session", "GET")).json(),
    ).user;
    if (!original) throw new Error("Synthetic profile unavailable");
    try {
      await configureSyntheticProfessional(send);
      const patientName = `Paciente Entrega ${Date.now()}`;
      await createPatientAndOpen(page, { name: patientName, cpf: syntheticCpf(), sex: "female" });
      const patientId = new URL(page.url()).pathname.split("/").at(-1)!;
      const patientPath = "/api/patients/" + patientId;
      async function correctAddress(address: string) {
        const {
          patient: {
            id: _id,
            createdAt: _createdAt,
            updatedAt: _updatedAt,
            revision,
            ...demographics
          },
        } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
          await (await send(patientPath, "GET")).json(),
        );
        const corrected = await send(patientPath, "PATCH", {
          requestId: crypto.randomUUID(),
          expectedRevision: revision,
          reason: "Conferência sintética de endereço",
          demographics: { ...demographics, address },
        });
        expect(corrected.ok, await corrected.text()).toBe(true);
      }
      await correctAddress("Endereço residencial sintético da revisão");
      await page.reload();
      await page.getByRole("tab", { name: "Consulta", exact: true }).click();
      const [started] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === "/api/consultations/start" &&
            response.request().method() === "POST",
        ),
        page.getByRole("button", { name: "Iniciar atendimento" }).click(),
      ]);
      const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
        await started.json(),
      );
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
      await tools.getByRole("button", { name: "Condutas", exact: true }).click();
      await tools.getByRole("button", { name: "Receitas", exact: true }).click();
      await page.getByLabel("Medicamento", { exact: true }).fill("Clonazepam 2 mg");
      await page.getByLabel("Dose", { exact: true }).fill("2 mg");
      await page.getByLabel("Via", { exact: true }).fill("Oral");
      await page.getByLabel("Frequência", { exact: true }).fill("Frequência sintética");
      await page.getByLabel("Duração", { exact: true }).fill("3 dias");
      await page.getByLabel("Quantidade", { exact: true }).fill("1 caixa");
      await page.getByRole("button", { name: "Revisar receita" }).click();
      const rxDialog = page.getByRole("dialog", { name: /Revisar e emitir/u });
      await rxDialog.getByRole("button", { name: "Confirmar emissão" }).click();
      await expect(page.getByText("1 receitas", { exact: true })).toBeVisible();

      const scope = await readActiveSyntheticEditorScope(
        send,
        patientId,
        consultation.id,
        "prescription",
      );
      const paperReview = requireReviewableDocument(
        await prepareSyntheticDocument(send, {
          editorScope: scope,
          target: { operation: "create" },
          mode: "paper",
          identityCheck: await attestSyntheticPatient(send, patientId),
          content: syntheticPrescriptionContent({
            medications: [
              {
                medicationName: "Paracetamol 500 mg",
                dosage: "500 mg",
                route: "Oral",
                frequency: "Conforme revisão sintética",
                duration: "1 dia",
                quantity: "1 caixa",
                instructions: "MARCADOR PAPEL REVISADO",
              },
            ],
          }),
        }),
      );
      const warnings = syntheticReviewWarnings(paperReview);
      const paper = await confirmSyntheticDocument(send, paperReview, {
        requestId: crypto.randomUUID(),
        ...(warnings.length && {
          warningOverride: {
            acknowledged: true,
            reviewedWarnings: warnings,
            reason: "Conferência sintética",
          },
        }),
      });
      expect(paper.entity.issue?.mode).toBe("paper");
      await expect(page.getByText("2 receitas", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Revisar e concluir" }).first().click();
      const closeDialog = page.getByRole("dialog", { name: "Concluir atendimento" });
      await expect(closeDialog).toContainText("1 documento disponível para revisão após concluir");
      await closeDialog.getByRole("button", { name: "Confirmar conclusão" }).click();

      const handover = page.getByTestId("signed-documents-handover").first();
      await expect(handover).toBeVisible();
      await expect(handover).toContainText("Revisado para assinatura manuscrita");
      await expect(
        handover.getByRole("link", { name: "Revisar / imprimir original em papel" }),
      ).toHaveCount(1);
      await expect(
        handover.locator('a[href="/print/prescriptions/' + paper.entity.id + '"]'),
      ).toBeVisible();

      await handover.getByTestId("handover-share-all").click();
      const shareDialog = page.getByTestId("share-signed-documents-dialog");
      await expect(shareDialog).toBeVisible();
      await expect(shareDialog.getByTestId("share-download-button")).toHaveCount(0);
      await expect(shareDialog.getByTestId("share-copy-button")).toHaveCount(0);
      await expect(
        shareDialog.getByRole("link", { name: "Revisar / imprimir original em papel" }),
      ).toHaveCount(1);
      await shareDialog.getByRole("button", { name: "Fechar" }).click();

      await handover.getByTestId("handover-print-all").click();
      const modal = page.getByRole("dialog", { name: "Prévia de impressão" });
      await expect(modal.getByTestId("print-modal-share-patient")).toBeVisible();
      await expect(modal.getByTestId("print-reviewed-paper")).toBeDisabled();
      await modal.getByRole("button", { name: "Conferir emissão em papel" }).click();
      const preview = modal.getByRole("region", { name: "Prévia A4" });
      await expect(preview).toContainText("MARCADOR PAPEL REVISADO");
      await expect(preview).toContainText("Endereço residencial sintético da revisão");
      await expect(preview).toContainText("Endereço profissional exclusivamente sintético");
      await expect(preview).not.toContainText("Clonazepam");
      await page.evaluate(() => {
        window.print = () => {
          const surface = document.querySelector('[data-authorized-print="true"]');
          if (surface) document.body.dataset.syntheticPrinted = surface.textContent ?? "";
        };
      });
      await modal.getByTestId("print-reviewed-paper").click();
      await expect(page.locator("body")).toHaveAttribute(
        "data-synthetic-printed",
        /MARCADOR PAPEL REVISADO/u,
      );
      await expect(page.locator("body")).not.toHaveAttribute(
        "data-synthetic-printed",
        /Clonazepam/u,
      );
      // A changed patient head after preview may not reuse the previously authorized bytes.
      await page.evaluate(() => {
        delete document.body.dataset.syntheticPrinted;
      });
      await correctAddress("Endereço sintético alterado após revisão");
      await modal.getByTestId("print-reviewed-paper").click();
      await expect(modal.getByRole("alert")).toContainText("não pode ser impressa");
      await expect(page.locator("body")).not.toHaveAttribute("data-synthetic-printed", /./u);
      await expect(modal.getByTestId("print-reviewed-paper")).toBeDisabled();
      await modal.getByRole("button", { name: "Fechar" }).click();
    } finally {
      const restored = await send("/api/auth/profile", "PATCH", {
        crm: original.crm,
        professionalDocumentProfile: original.professionalDocumentProfile ?? null,
      });
      expect(restored.ok, await restored.text()).toBe(true);
    }
  });
});
