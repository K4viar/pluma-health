import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { EncounterTranscript } from "@pluma/contracts/realtime/encounter-api";
import {
  createManualPairingToken,
  createPatientAndOpen,
  installSyntheticMicrophone,
  setupFirstAdmin,
  vaultRecoveryPassphrase,
  signIn,
  signInAsAdmin,
} from "./helpers";
import { test as sharedTest } from "@playwright/test";
import { expect, test } from "./native-fixture";
import { startClinicalAiFixture, transcript } from "./clinical-ai-fixture";

test("phone microphone mode follows open consultations, syncs recording bidirectionally, and blocks unsafe mid-recording switches", async ({
  browser,
  native,
}) => {
  test.setTimeout(75_000);
  const ai = await startClinicalAiFixture();
  const desktopContext = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 1280, height: 800 },
  });
  const phoneContext = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 390, height: 844 },
  });
  try {
    desktopContext.setDefaultTimeout(12_000);
    phoneContext.setDefaultTimeout(12_000);

    const desktop = await desktopContext.newPage();
    await installSyntheticMicrophone(desktop);
    const api = (path: string) => native.apiUrl + path;
    const headers = { Origin: native.webUrl };

    await setupFirstAdmin(desktop, { auditOnboarding: false });
    await signInAsAdmin(desktop);

    const clinician = {
      name: "Dra. Sincronia Mic",
      email: "remote-mic-e2e@example.invalid",
      password: "synthetic-remote-mic-password",
      role: "clinician",
    };
    const invite = await desktop.request.post(api("/api/users"), { headers, data: clinician });
    expect(invite.status(), await invite.text()).toBe(201);
    await desktop.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
    await expect(desktop).toHaveURL(/\/login$/u);
    await signIn(desktop, clinician);

    const phone = await phoneContext.newPage();
    await installSyntheticMicrophone(phone);
    await expect(
      desktop.getByTestId("header-status-dot").locator("[data-mic-state='idle']"),
    ).toBeVisible();

    await phone.goto("/login");
    await signIn(phone, clinician);
    await phone.getByTestId("header-status-dot").click();
    await phone.getByTestId("header-open-microphone-mode").click();
    await expect(phone).toHaveURL(/\/microphone$/u);
    await expect(phone.getByText("Aguardando consulta aberta")).toBeVisible();

    await createPatientAndOpen(desktop, {
      name: "Paciente Alfa Mic",
      cpf: "529.982.247-25",
      dateOfBirth: "1980-05-10",
    });
    const patientAUrl = new URL(desktop.url());
    patientAUrl.searchParams.set("tab", "consulta");
    await desktop.goto(patientAUrl.href);
    const [startARes] = await Promise.all([
      desktop.waitForResponse(api("/api/consultations/start")),
      desktop.getByRole("button", { name: "Iniciar atendimento" }).click(),
    ]);
    expect(startARes.status()).toBe(201);
    await desktop.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    await desktop.getByLabel("Escolha sobre IA neste atendimento").selectOption("informed");
    await expect(
      desktop.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
    ).toBeVisible();
    const { consultation: consultA } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await startARes.json(),
    );

    await expect(phone.getByTestId("microphone-active-patient")).toHaveText("Paciente Alfa Mic");
    await expect(
      phone.getByText("Seguindo consulta aberta no computador", { exact: true }),
    ).toBeVisible();
    await expect(phone.getByText("Sincronizado", { exact: true })).toBeVisible();

    const remoteStrip = desktop.getByTestId("desktop-remote-mic-strip");
    await expect(remoteStrip).toBeVisible();
    const startOnDesktop = desktop.getByRole("button", { name: "Iniciar gravação", exact: true });
    const startOnPhone = phone.getByTestId("microphone-primary-toggle");
    const startRemotely = desktop.getByTestId("desktop-remote-mic-start");
    await expect(startOnDesktop).toBeDisabled();
    await expect(startRemotely).toBeDisabled();
    await expect(startOnPhone).toBeDisabled();
    await expect(phone.getByTestId("microphone-status")).toContainText("Configure a transcrição");
    await expect(phone.getByRole("link", { name: "Configurar transcrição" })).toHaveAttribute(
      "href",
      "/settings?section=ai",
    );

    const localModel = (model: string) => ({ kind: "local", baseUrl: ai.baseUrl, model });
    const aiCfg = await desktop.request.put(api("/api/settings/ai"), {
      headers,
      data: {
        stt: localModel("whisper"),
        scribe: localModel("scribe"),
        score_extractor: { ...localModel("score"), calculatorTools: "structured" },
        rx_selector: localModel("rx"),
      },
    });
    expect(aiCfg.status(), await aiCfg.text()).toBe(200);
    await expect(startOnDesktop).toBeEnabled();
    await expect(startRemotely).toBeEnabled();
    await expect(startOnPhone).toBeEnabled();
    await expect(remoteStrip).toContainText("Celular pronto como microfone");
    await expect(
      desktop.getByTestId("header-status-dot").locator("[data-mic-state='connected']"),
    ).toBeVisible();

    await createPatientAndOpen(desktop, {
      name: "Paciente Beta Mic",
      cpf: "111.444.777-35",
      dateOfBirth: "1990-08-22",
    });
    const patientBUrl = new URL(desktop.url());
    patientBUrl.searchParams.set("tab", "consulta");
    await desktop.goto(patientBUrl.href);
    const [startBRes] = await Promise.all([
      desktop.waitForResponse(api("/api/consultations/start")),
      desktop.getByRole("button", { name: "Iniciar atendimento" }).click(),
    ]);
    expect(startBRes.status()).toBe(201);
    await desktop.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
    await desktop.getByLabel("Escolha sobre IA neste atendimento").selectOption("informed");
    await expect(
      desktop.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
    ).toBeVisible();
    const { consultation: consultB } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await startBRes.json(),
    );

    await expect(phone.getByTestId("microphone-active-patient")).toHaveText("Paciente Beta Mic");
    await expect(desktop.getByTestId("desktop-remote-mic-start")).toBeVisible();

    await desktop.getByTestId("desktop-remote-mic-start").click();
    await expect(desktop.getByTestId("live-recording-indicator")).toHaveAttribute(
      "data-recording",
      "true",
    );
    await expect(desktop.getByTestId("desktop-remote-mic-strip")).toContainText(
      "Gravando pelo celular",
    );
    await expect(
      desktop.getByTestId("header-status-dot").locator("[data-mic-state='recording']"),
    ).toBeVisible();
    await expect(phone.getByTestId("microphone-status")).toContainText(
      "Gravando e sincronizando ao vivo",
    );
    await expect(desktop.getByTestId("live-transcript-feed")).toContainText(transcript);
    await expect(phone.getByTestId("microphone-transcript-feed")).toContainText(transcript);
    await expect(
      desktop.getByRole("button", { name: "Revisar e concluir" }).first(),
    ).toBeDisabled();

    await desktop.goto(patientAUrl.href);
    await expect(phone.getByTestId("microphone-active-patient")).toHaveText("Paciente Beta Mic");
    await expect(phone.getByTestId("microphone-pending-switch")).toContainText(
      "Outra consulta foi aberta: Paciente Alfa Mic",
    );

    await phone.getByRole("button", { name: "Parar e trocar" }).click();
    await expect(phone.getByTestId("microphone-active-patient")).toHaveText("Paciente Alfa Mic");
    await expect(phone.getByTestId("microphone-pending-switch")).toBeHidden();
    await expect(desktop.getByTestId("desktop-remote-mic-strip")).toContainText(
      "Celular pronto como microfone",
    );

    const transcriptsBRes = await desktop.request.get(
      api(`/api/encounters/${consultB.id}/transcripts`),
    );
    expect(transcriptsBRes.status()).toBe(200);
    const transcriptsB = Schema.decodeUnknownSync(Schema.Array(EncounterTranscript))(
      await transcriptsBRes.json(),
    );
    expect(transcriptsB).toMatchObject([
      { factType: "transcript_final", text: transcript, encounterId: consultB.id },
    ]);

    const transcriptsARes = await desktop.request.get(
      api(`/api/encounters/${consultA.id}/transcripts`),
    );
    expect(transcriptsARes.status()).toBe(200);
    expect(await transcriptsARes.json()).toEqual([]);

    await desktop.getByRole("button", { name: "Iniciar gravação", exact: true }).click();
    const stop = desktop.getByRole("button", { name: "Parar gravação", exact: true });
    await expect(stop).toBeVisible();
    await expect(desktop.getByTestId("live-transcript-feed")).toContainText(transcript);
    const summary = desktop.getByRole("tab", { name: "Resumo", exact: true });
    await summary.click();
    const leave = desktop.getByRole("dialog", { name: "Encerrar a gravação e sair?" });
    await expect(leave).toBeVisible();
    await desktop.keyboard.press("Escape");
    await expect(leave).toBeHidden();
    await expect(stop).toBeVisible();
    await summary.click();
    await leave.getByRole("button", { name: "Encerrar e sair" }).click();
    await expect(summary).toHaveAttribute("aria-selected", "true");
    await expect(phone.getByTestId("microphone-remote-recording-banner")).toBeHidden();
    const saved = await desktop.request.get(api(`/api/encounters/${consultA.id}/transcripts`));
    expect(saved.status()).toBe(200);
    expect(await saved.json()).toMatchObject([{ encounterId: consultA.id, text: transcript }]);
    await expect(phone.getByText("Escolha uma consulta", { exact: true })).toBeVisible();
    await expect(phone.getByText("Aguardando consulta aberta")).toBeHidden();
    await phone
      .getByRole("listitem")
      .filter({ hasText: "Paciente Alfa Mic" })
      .getByRole("button", { name: "Usar aqui" })
      .click();
    await expect(phone.getByTestId("microphone-active-patient")).toHaveText("Paciente Alfa Mic");
    await expect(startOnPhone).toBeEnabled();
    const removed = await desktop.request.put(api("/api/settings/ai"), { headers, data: {} });
    expect(removed.status(), await removed.text()).toBe(200);
    await expect(phone.getByRole("link", { name: "Configurar transcrição" })).toBeVisible();
    await expect(startOnPhone).toBeDisabled();
  } finally {
    await Promise.allSettled([desktopContext.close(), phoneContext.close(), ai.close()]);
  }
});

sharedTest(
  "blocks phone QR on loopback and opens Microphone Mode after manual pairing",
  async ({ browser, page, baseURL }) => {
    await signInAsAdmin(page);

    const status = page.getByTestId("header-status-dot");
    const connectDialog = page.getByRole("dialog", { name: "Conectar celular ao servidor" });
    await status.click();
    await page.getByRole("button", { name: "Conectar celular (QR)", exact: true }).click();
    await expect(connectDialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(connectDialog).toBeHidden();
    await expect(status).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await status.scrollIntoViewIfNeeded();
    await status.press("Enter");
    await page.getByRole("button", { name: "Conectar celular (QR)", exact: true }).press("Enter");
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
  },
);
