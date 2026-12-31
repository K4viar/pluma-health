import { test as sharedTest, type Locator } from "@playwright/test";
import { clinicLocalDateTime } from "../../packages/shared/src/agenda-calendar";
import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
} from "@pluma/contracts/clinical/document-review";
import {
  prepareSyntheticDocument,
  confirmSyntheticDocument,
  syntheticExamRequestContent,
  requireReviewableDocument,
  syntheticReviewWarnings,
} from "../fixtures/document-review";
import { startClinicalAiFixture } from "./clinical-ai-fixture";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  setupFirstAdmin,
  signIn,
  signInAsAdmin,
} from "./helpers";
import { freePort } from "./local-process";
import { expect, test as nativeTest } from "./native-fixture";

const test = nativeTest.extend<{ checkPageErrors: void }>({
  baseURL: async ({ native }, use) => {
    await use(native.webUrl);
  },
  checkPageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await setupFirstAdmin(page, { auditOnboarding: false });
      await use();
      expect(errors, "Uncaught browser errors").toEqual([]);
    },
    { auto: true },
  ],
});

sharedTest(
  "managed assistant credentials stay out of personal provider edits",
  async ({ page }) => {
    await signInAsAdmin(page);
    const managed = {
      managedRoles: ["scribe", "score_extractor"],
      scribe: {
        kind: "local",
        baseUrl: "http://127.0.0.1:12345/v1",
        model: "inkling",
        hasApiKey: false,
      },
      score_extractor: {
        kind: "local",
        baseUrl: "http://127.0.0.1:12345/v1",
        model: "inkling",
        hasApiKey: false,
      },
    };
    const writes: unknown[] = [];
    await page.route("**/api/settings/ai", (route) => {
      if (route.request().method() === "PUT") writes.push(route.request().postDataJSON());
      return route.fulfill({ json: managed });
    });
    await page.goto("/settings?section=ai");
    const providers = page.getByTestId("ai-settings-section");
    const scribe = providers.getByRole("group", { name: "Rascunho clínico" });
    await expect(scribe).toContainText("Gerenciado pelo servidor");
    await expect(scribe.getByRole("textbox")).toHaveCount(0);
    const stt = providers.getByRole("group", { name: "Transcrição de áudio" });
    await stt.getByLabel("Provedor", { exact: true }).selectOption("nemotron");
    await providers.getByRole("button", { name: "Salvar provedores de IA" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Configurações de IA atualizadas" }),
    ).toBeVisible();
    expect(writes).toEqual([{ stt: { kind: "nemotron" } }]);
  },
);

sharedTest(
  "Bhutani keeps the confirmed predischarge serum sample when the trend changes",
  async ({ page, context }) => {
    await signInAsAdmin(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await page.goto("/calculators/neonatal-bilirubin?tool=bhutani");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
    await page.locator("#bhutani-ga").fill("38");
    await page.locator("#bhutani-weight").fill("3200");
    const add = async (days: string, hours: string, value: string) => {
      await page.getByTestId("days-input").fill(days);
      await page.getByTestId("hours-input").fill(hours);
      await page.getByTestId("bilirubin-value-input").fill(value);
      await page.getByTestId("add-measurement-button").click();
    };
    const confirm = page.locator("#bhutani-cohort");
    await add("0", "12", "3");
    await page.getByRole("button", { name: "BTc (Bilirrubina Transcutânea)" }).click();
    await add("1", "0", "4");
    await expect(confirm).toBeDisabled();
    await page.getByRole("button", { name: "BST (Bilirrubina Sérica Total)" }).click();
    await add("1", "12", "14");
    await confirm.focus();
    await expect(confirm).toBeFocused();
    await confirm.press("Space");
    const result = page.locator("#bhutani-result");
    await expect(result).toContainText("Zona de Alto Risco");
    await add("2", "0", "5");
    await expect(confirm).toBeChecked();
    await expect(result).toContainText("Zona de Alto Risco");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copiar Resumo" }).click();
    const summary = await page.evaluate(() => navigator.clipboard.readText());
    expect(summary).toContain("Primeira BST pré-alta: 14 mg/dL");
    expect(summary).toContain("14 (36h) → 5 (48h)");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.getByRole("button", { name: "Remover medição 14.0 mg/dL em 36 horas" }).click();
    await expect(confirm).not.toBeChecked();
    await expect(result).toHaveAttribute("data-calculator-result", "incomplete");
  },
);

sharedTest(
  "MedCalc finds and favorites CAGE, evaluates via native Lean API, and disconnects offline",
  async ({ page, context }) => {
    const consoleErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(message.text());
    });

    await signInAsAdmin(page);
    await page.getByTestId("header-status-dot").click();
    await expect(page.getByText("Conexão em tempo real")).toBeVisible();
    await expect(page.getByText("Conectado", { exact: true })).toBeVisible();
    await expect(page.getByText("connected", { exact: true })).toHaveCount(0);

    const root = page.locator("html");
    await expect(
      page.locator("#app-header").getByRole("button", { name: "Escuro", exact: true }),
    ).toHaveCount(0);
    await openMainNavigation(page, "Configurações");
    const appearance = page.getByTestId("appearance-settings-panel");
    await expect(appearance).toBeVisible();
    await appearance.getByRole("button", { name: "Escuro", exact: true }).click();
    await expect(root).toHaveClass(/\bdark\b/u);

    await openMainNavigation(page, "MedCalc");
    await expect(page).toHaveURL(/\/calculators$/u);
    await expect(
      page.locator("header").getByRole("button", { name: "Escuro", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: /^[1-9]\d* resultados$/u }),
    ).toBeVisible();
    await page.getByRole("searchbox", { name: "Buscar calculadoras" }).fill("CAGE");

    const favorite = page.getByRole("button", { name: "Favoritar CAGE", exact: true });
    await expect(favorite).toHaveAttribute("aria-pressed", "false");
    await favorite.click();
    await expect(favorite).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Favoritas", exact: true }).click();
    const cage = page.getByRole("link", { name: "CAGE", exact: true });
    await expect(cage).toBeVisible();

    await expect(root).toHaveClass(/\bdark\b/u);

    await cage.click();
    await expect(page).toHaveURL(/\/calculators\/cage$/u);
    await expect(page.getByRole("heading", { name: "CAGE", exact: true, level: 1 })).toBeVisible();
    await expect(favorite).toHaveAttribute("aria-pressed", "true");

    const answers = page.getByRole("button", { name: "Sim", exact: true });
    await expect(answers).toHaveCount(4);
    for (const answer of await answers.all()) await answer.click();
    const evaluateResponsePromise = context.waitForEvent("response", {
      predicate: (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/medcalc/calculators/cage/evaluate",
    });
    await page.getByRole("button", { name: "Confirmar respostas", exact: true }).click();
    const evaluateResponse = await evaluateResponsePromise;
    expect(evaluateResponse.ok()).toBe(true);
    expect(await evaluateResponse.json()).toMatchObject({
      ok: true,
      calculatorId: "cage",
      engineRuntime: "lean-native",
    });
    const result = page.getByRole("status", { name: "CAGE", exact: true });
    await expect(result).toContainText(/4\s*pontos/u);
    await expect(result).toContainText("CAGE positivo (≥2/4)");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(root).toHaveClass(/\bdark\b/u);
    await expectNoSeriousAccessibilityViolations(page);
    await page.getByRole("link", { name: "Voltar ao prontuário", exact: true }).click();
    await openMainNavigation(page, "Configurações");
    await page
      .getByTestId("appearance-settings-panel")
      .getByRole("button", { name: "Claro", exact: true })
      .click();
    await expect(root).not.toHaveClass(/\bdark\b/u);
    expect(consoleErrors, "Browser console errors").toEqual([]);

    await openMainNavigation(page, "MedCalc");
    await expect(page).toHaveURL(/\/calculators$/u);

    await context.setOffline(true);
    try {
      await expect(
        page.getByRole("heading", { name: "Conexão protegida interrompida" }),
      ).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  },
);

test("Login recovery, local deidentifier settings, and Audit use the Brazilian Portuguese UI", async ({
  page,
}) => {
  await expect(page).toHaveURL(/\/login$/u);
  await page.getByText("Esqueci minha senha", { exact: true }).click();
  await page.getByText("Instruções para o administrador", { exact: true }).click();
  const recovery = page.locator("details").locator("code");
  await expect(recovery).toBeVisible();
  await expect(recovery).toContainText("bun run recover:admin");
  await expect(recovery).not.toContainText("pnpm");

  await signInAsAdmin(page);
  await openMainNavigation(page, "Configurações");
  await expect(page).toHaveURL(/\/settings$/u);
  await page.getByRole("button", { name: "Preparar IA", exact: true }).click();
  const providers = page.getByTestId("ai-settings-section");
  const deidentifier = providers.getByRole("group", {
    name: "Pseudonimização local (quando necessária)",
  });
  await expect(deidentifier).toBeVisible();
  await expect(deidentifier.getByRole("option", { name: "Cloud ZDR" })).toHaveAttribute(
    "disabled",
    "",
  );
  const scribe = providers.getByRole("group", { name: "Rascunho clínico" });
  const scribeProvider = scribe.getByLabel("Provedor", { exact: true });
  await scribeProvider.selectOption("cloud_zdr");
  await scribe.getByLabel("URL do provedor").fill("https://zdr.example.invalid/v1");
  await scribe.getByLabel("Modelo").fill("test-scribe");
  await scribe.getByLabel("Identificador do provedor").fill("test-provider");
  await scribe.getByLabel("Referência da chave no servidor").fill("TEST_ZDR_KEY");
  await scribe.getByLabel("Identificador da lista autorizada").fill("test-allowlist");
  const save = providers.getByRole("button", { name: "Salvar provedores de IA" });
  await save.click();
  await expect(providers.getByRole("alert")).toHaveText(
    "Cloud ZDR exige um modelo local de desidentificação configurado.",
  );

  const protection = scribe.getByLabel("Proteção de texto clínico");
  await expect(protection).toHaveValue("redact");
  await protection.selectOption("direct");
  await save.click();
  await expect(providers.getByRole("alert")).toContainText(
    "Provedor, endpoint ou modelo fora da política ZDR",
  );

  await scribeProvider.selectOption("disabled");
  const localUrl = `http://127.0.0.1:${await freePort()}/v1`;
  await setLocalModel(deidentifier, localUrl, "test-deidentifier");
  await save.click();
  await expect(
    page.getByRole("status").filter({ hasText: "Configurações de IA atualizadas" }),
  ).toBeVisible();
  await expect(providers.getByRole("alert")).toHaveCount(0);
  await page.reload();
  await expect(deidentifier.getByLabel("Provedor", { exact: true })).toHaveValue("local");
  await expect(deidentifier.getByLabel("URL do provedor")).toHaveValue(localUrl);
  await expect(deidentifier.getByLabel("Modelo")).toHaveValue("test-deidentifier");

  await page.getByRole("button", { name: "Buscar Ctrl+K", exact: true }).click();
  const paletteSearch = page.getByRole("combobox", {
    name: "Buscar páginas, pacientes, calculadoras e ações",
  });
  await paletteSearch.fill("Auditoria");
  await page.getByRole("option", { name: "Auditoria", exact: true }).click();
  await expect(page).toHaveURL(/\/audit$/u);
  const recentEvents = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Eventos recentes" }),
  });
  await expect(recentEvents.getByText("Cofre inicializado", { exact: true })).toBeVisible();
  await expect(recentEvents.getByText("Entrada no sistema", { exact: true }).first()).toBeVisible();
  await expect(recentEvents).not.toContainText(/\b(?:user\.created|[A-Za-z][\w.]*\.v1)\b/u);
});

test("Admin pairs mobile capture and approves Rx after labs, while viewer can read and calculate", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  await openMainNavigation(page, "Configurações");
  await page.getByRole("button", { name: "Preparar IA", exact: true }).click();
  const providers = page.getByTestId("ai-settings-section");
  const rxProvider = providers.getByRole("group", { name: "Seleção de prescrições" });
  const saveProviders = providers.getByRole("button", { name: "Salvar provedores de IA" });
  const savedProviders = page
    .getByRole("status")
    .filter({ hasText: "Configurações de IA atualizadas" });
  await setLocalModel(rxProvider, `http://127.0.0.1:${await freePort()}/v1`, "rx");
  await saveProviders.click();
  await expect(savedProviders).toBeVisible();

  const patientName = "Paciente Renal E2E";
  await createPatientAndOpen(page, {
    name: patientName,
    cpf: "529.982.247-25",
    sex: "male",
  });
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  const [started] = await Promise.all([
    page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/consultations/start",
    ),
    page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click(),
  ]);
  expect(started.status()).toBe(201);
  await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
  await page.getByLabel("Escolha sobre IA neste atendimento").selectOption("informed");
  await expect(
    page.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
  ).toBeVisible();
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const encounterUrl = page.url();
  await page.getByLabel("Motivo do atendimento").fill("Pneumonia adquirida na comunidade.");
  await page.getByRole("tab", { name: "Informações", exact: true }).click();
  for (const label of [
    "Gestação",
    "Creatinina instável ou lesão renal aguda",
    "Diálise ou terapia renal substitutiva",
  ]) {
    await page.getByRole("combobox", { name: label, exact: true }).selectOption("absent");
  }
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname === `/api/consultations/${consultation.id}`,
    ),
    page.getByRole("button", { name: "Salvar atendimento", exact: true }).click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  const encounterTools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  await encounterTools.getByRole("button", { name: "Condutas", exact: true }).click();
  await page.getByLabel("PA", { exact: true }).fill("120/80");
  await page.getByLabel("FC", { exact: true }).fill("78");
  await page.getByLabel("FR (irpm)", { exact: true }).fill("22");
  await page.getByLabel("Peso kg", { exact: true }).fill("70");
  await page.getByLabel("Altura cm", { exact: true }).fill("170");
  await page.getByRole("button", { name: "Salvar sinais" }).click();
  await expect(page.getByText("1 sinal vital", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Conectar celular (QR)" }).click();
  await page.getByRole("button", { name: "Microfone desta consulta" }).click();
  await expect(page.getByRole("region", { name: "Pareamento do celular" })).toContainText(
    "configure um endereço HTTPS",
  );
  const remoteOrigin = "https://clinica.example.ts.net";
  await page.route("**/api/environment", async (route) => {
    const response = await route.fetch();
    const environment = await response.json();
    await route.fulfill({
      response,
      json: {
        ...environment,
        endpoints: [
          ...environment.endpoints,
          {
            id: "synthetic-tailnet",
            label: "Tailscale HTTPS",
            provider: "tailscale",
            httpBaseUrl: remoteOrigin,
            wsBaseUrl: remoteOrigin.replace("https:", "wss:"),
            reachability: "tailnet",
            status: "available",
          },
        ],
      },
    });
  });
  await page.getByRole("button", { name: "Tentar novamente" }).click();
  const qr = page.getByTestId("mobile-capture-qr").and(page.locator("svg"));
  await expect(qr).toBeVisible();
  await expect(qr.locator("path")).toHaveAttribute("d", /\S/u);
  const captureLink = page.getByLabel("Link de captura", { exact: true });
  await expect(captureLink).toHaveValue(/\?captureToken=[^&\s]+/u);
  const capture = new URL(await captureLink.inputValue());
  expect(capture.origin).toBe(remoteOrigin);
  expect(capture.pathname).toBe(`/capture/${consultation.id}`);
  expect(capture.searchParams.get("captureToken")).toBeTruthy();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("region", { name: "Pareamento do celular" })).toBeHidden();
  await page.unroute("**/api/environment");

  await encounterTools.getByRole("button", { name: "Revisar propostas", exact: true }).click();
  const aiSidebar = page.getByRole("complementary", { name: "Propostas de IA" });
  const suggest = aiSidebar.getByRole("button", { name: "Sugerir prescrições" });
  await suggest.click();
  await expect(aiSidebar.getByRole("alert")).toHaveText(/\S/u);
  await expect(suggest).toBeEnabled();
  await expect(page.getByText("Conexão protegida interrompida")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Bloquear sessão", exact: true })).toBeVisible();
  await expect(page).toHaveURL(encounterUrl);

  const ai = await startClinicalAiFixture();
  try {
    await openMainNavigation(page, "Configurações");
    await page.getByRole("button", { name: "Preparar IA", exact: true }).click();
    await setLocalModel(rxProvider, ai.baseUrl, "rx");
    await saveProviders.click();
    await expect(savedProviders).toBeVisible();
    await page.goto(encounterUrl);
    await expect(page.getByLabel("Motivo do atendimento")).toHaveValue(/Pneumonia/u);

    await encounterTools.getByRole("button", { name: "Revisar propostas", exact: true }).click();
    await suggest.click();
    await expect(aiSidebar.getByTestId("rx-blocked-banner")).toContainText(
      "Confirme TFG absoluta em mL/min atual para amoxicilina.",
    );
    await expect(
      aiSidebar.getByRole("button", { name: "Revisar emissão proposta", exact: true }),
    ).toHaveCount(0);

    await encounterTools.getByRole("button", { name: "Condutas", exact: true }).click();
    await encounterTools.getByRole("button", { name: "Labs", exact: true }).click();
    const labs = page
      .locator("section")
      .filter({
        has: page.getByRole("heading", { name: "Exames laboratoriais" }),
      })
      .filter({ has: page.getByRole("button", { name: "Creatinina sérica", exact: true }) });
    // Both results came from one collection. Date-only rows cannot establish this for renal dosing.
    const collectedAt = clinicLocalDateTime(new Date(consultation.startedAt)).slice(0, 16);
    const setCollectionInstant = async () => {
      await labs.getByLabel("Precisão da coleta").selectOption("datetime");
      await labs
        .getByLabel("Data e hora da medição (São Paulo)", { exact: true })
        .fill(collectedAt);
    };
    await labs.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
    await setCollectionInstant();
    await expect(labs.getByLabel("Unidade", { exact: true })).toHaveValue("mg/dL");
    await labs.getByLabel("Valor", { exact: true }).fill("1.0");
    await labs.getByRole("button", { name: "Registrar resultado" }).click();
    const creatinine = labs.getByRole("listitem").filter({ hasText: "Creatinina sérica" });
    await expect(creatinine).toContainText("1 mg/dL");
    await expect(creatinine).toContainText("Creatinina mais recente");
    await labs.getByRole("button", { name: "TFGe", exact: true }).click();
    await setCollectionInstant();
    await labs.getByLabel("Valor", { exact: true }).fill("90");
    await labs.getByRole("button", { name: "Registrar resultado" }).click();
    await expect(labs.getByRole("listitem").filter({ hasText: "TFGe" })).toContainText("90 mL/min");

    await encounterTools.getByRole("button", { name: "Revisar propostas", exact: true }).click();
    await suggest.click();
    const readyProposal = aiSidebar.getByRole("article").filter({
      has: page.getByRole("button", { name: "Revisar emissão proposta", exact: true }),
    });
    await expect(readyProposal.getByRole("heading", { name: /pneumonia/iu })).toBeVisible();
    await expect(
      readyProposal.getByText(/TFG absoluta \(superfície corporal\) estimada em/u),
    ).toBeVisible();
    await expect(readyProposal.getByTestId("rx-blocked-banner")).toHaveCount(0);

    const conditional = aiSidebar.getByRole("checkbox", { name: /\(condicional\)/u });
    for (const medication of await conditional.all()) await expect(medication).not.toBeChecked();
    await expect(aiSidebar.getByLabel("Quantidade · azitromicina")).toHaveCount(0);
    await expect(aiSidebar.getByRole("checkbox", { name: "Incluir amoxicilina" })).toBeChecked();
    await aiSidebar.getByLabel("Quantidade · amoxicilina").fill("15 cápsulas");
    const [prepared] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/encounters/${consultation.id}/rx/preview`,
      ),
      readyProposal.getByRole("button", { name: "Revisar emissão proposta", exact: true }).click(),
    ]);
    expect(prepared.ok(), await prepared.text()).toBe(true);
    expect(prepared.request().postDataJSON()).toMatchObject({
      selectedMedications: ["amoxicilina"],
      quantities: ["15 cápsulas"],
    });
    const review = requireReviewableDocument(
      Schema.decodeUnknownSync(documentReviewResultSchema)(await prepared.json()),
    );
    expect(review.snapshot).toMatchObject({
      kind: "prescription",
      target: { operation: "create" },
      editorScope: { kind: "active", consultationId: consultation.id },
      provenance: { kind: "ai_proposal" },
      content: {
        kind: "prescription",
        medications: [{ medicationName: "amoxicilina", quantity: "15 cápsulas" }],
      },
    });
    expect(
      review.snapshot.content.kind === "prescription" && review.snapshot.content.medications,
    ).toHaveLength(1);
    const warnings = syntheticReviewWarnings(review);
    expect(warnings.length).toBeGreaterThan(0);
    const dialog = page.getByRole("dialog", { name: "Conferir emissão proposta", exact: true });
    await expect(dialog).toContainText("15 cápsulas");
    const confirm = dialog.getByRole("button", { name: "Confirmar emissão", exact: true });
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("checkbox", { name: /Revisei os alertas/u }).check();
    const decision = "Função renal revisada no caso sintético E2E.";
    await dialog.getByLabel("Motivo da decisão clínica").fill(decision);
    const [confirmed] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.request().method() === "POST" &&
          new URL(response.url()).pathname === "/api/document-reviews/confirm",
      ),
      confirm.click(),
    ]);
    expect(confirmed.ok(), await confirmed.text()).toBe(true);
    expect(confirmed.request().postDataJSON()).toEqual({
      kind: "prescription",
      reviewId: review.reviewId,
      requestId: expect.any(String),
      approved: true,
      warningOverride: { acknowledged: true, reviewedWarnings: warnings, reason: decision },
    });
    const result = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await confirmed.json(),
    );
    expect(result).toMatchObject({
      kind: "prescription",
      entity: {
        consultationId: consultation.id,
        medications: [{ medicationName: "amoxicilina", quantity: "15 cápsulas" }],
        warningAcknowledgementReason: decision,
      },
    });
    await expect(dialog).toBeHidden();

    const count = page.getByLabel("Registros vinculados");
    await expect(count).toContainText("1 receita");
    await page.reload();
    await expect(count).toContainText("1 receita");
    await page.getByRole("tab", { name: "Receitas", exact: true }).click();
    const prescription = page.getByRole("article").filter({ hasText: "amoxicilina" });
    await expect(prescription).toContainText("15 cápsulas");
    await expect(
      prescription.getByRole("heading", { level: 4, name: "amoxicilina", exact: true }),
    ).toBeVisible();
    await expect(prescription).toContainText("Decisão registrada: Função renal revisada");
  } finally {
    await ai.close();
  }

  await openMainNavigation(page, "Painel");
  await page.getByRole("button", { name: "Novo agendamento", exact: true }).click();
  await page.getByLabel("Paciente cadastrado").fill(patientName);
  await page.getByRole("button", { name: new RegExp(patientName, "u") }).click();
  await page.getByRole("button", { name: "Agendar", exact: true }).click();
  const appointment = page.getByRole("article", { name: `Agendamento de ${patientName}` });
  await expect(
    appointment.getByRole("button", { name: "Iniciar consulta", exact: true }),
  ).toBeVisible();

  await openMainNavigation(page, "Configurações");
  await page.getByRole("button", { name: "Equipe e pareamento", exact: true }).click();
  const users = page.locator("section").filter({
    has: page.getByRole("heading", { name: "Usuários e sessões" }),
  });
  const viewer = {
    name: "Leitor E2E",
    email: "viewer-e2e@example.invalid",
    password: "synthetic-viewer-password",
  };
  await users.getByLabel("Nome", { exact: true }).fill(viewer.name);
  await users.getByLabel("E-mail (opcional)", { exact: true }).fill(viewer.email);
  await users.getByRole("combobox", { name: "Perfil", exact: true }).selectOption("viewer");
  await users.getByLabel("Senha inicial", { exact: true }).fill(viewer.password);
  await users.getByLabel("Confirmar senha inicial").fill(viewer.password);
  await users.getByRole("button", { name: "Criar usuário" }).click();
  await expect(users.getByLabel(`Perfil de ${viewer.name}`)).toHaveValue("viewer");

  const unauthorizedConsoleErrors: string[] = [];
  const unauthorizedResponses: string[] = [];
  const forbiddenResponses: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" && /\b401\b/u.test(message.text())) {
      unauthorizedConsoleErrors.push(message.text());
    }
  });
  page.on("response", (response) => {
    if (response.status() === 401) unauthorizedResponses.push(response.url());
    if (response.status() === 403) forbiddenResponses.push(response.url());
  });
  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(page).toHaveURL(/\/login$/u);
  await signIn(page, viewer);
  await expect(page.getByText("Somente leitura", { exact: true })).toBeVisible();
  await expect(appointment).toBeVisible();
  await expect(page.getByRole("heading", { name: "Novo agendamento" })).toHaveCount(0);
  await expect(
    appointment.getByRole("button", { name: "Iniciar consulta", exact: true }),
  ).toHaveCount(0);

  await openMainNavigation(page, "Pacientes");
  const patient = page.getByRole("link", { name: new RegExp(patientName, "u") });
  await expect(patient).toBeVisible();
  await expect(page.getByRole("heading", { name: "Cadastrar paciente" })).toHaveCount(0);
  await patient.click();
  await expect(page.getByRole("heading", { name: patientName, exact: true })).toBeVisible();
  for (const name of ["Iniciar consulta", "Retomar consulta", "Adicionar alergia/alerta"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await page.getByRole("tab", { name: "Receitas", exact: true }).click();
  await expect(page.getByRole("article").filter({ hasText: "amoxicilina" })).toBeVisible();

  await openMainNavigation(page, "MedCalc");
  await expect(page.getByRole("heading", { name: "MedCalc", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "CAGE", exact: true }).click();
  await expect(page).toHaveURL(/\/calculators\/cage$/u);
  await expect(page.getByRole("button", { name: "Sim", exact: true })).toHaveCount(4);
  expect(unauthorizedResponses, "HTTP 401 responses after logout").toEqual([]);
  expect(unauthorizedConsoleErrors, "HTTP 401 console errors after logout").toEqual([]);
  expect(forbiddenResponses, "HTTP 403 responses after switching to viewer").toEqual([]);
});

async function setLocalModel(provider: Locator, url: string, model: string) {
  await provider.getByLabel("Provedor", { exact: true }).selectOption("local");
  await provider.getByLabel("URL do provedor").fill(url);
  await provider.getByLabel("Modelo").fill(model);
}

sharedTest(
  "tracked exam opens an explicit result review without closing the identically named sibling",
  async ({ page }) => {
    sharedTest.setTimeout(115_000);
    await signInAsAdmin(page);
    const create = await page.request.post(apiBaseUrl + "/api/patients", {
      headers: { Origin: new URL(page.url()).origin },
      data: {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente fictício de acompanhamento",
          documentId: "93541134780",
          dateOfBirth: "1990-01-01",
          sexGender: "not_disclosed",
        },
      },
    });
    expect(create.status(), await create.text()).toBe(201);
    const { patient } = Schema.decodeUnknownSync(
      Schema.Struct({ patient: Schema.Struct({ id: Schema.String }) }),
    )(await create.json());
    const send = async (path: string, method: "POST", body: unknown) => {
      const res = await page.request.fetch(apiBaseUrl + path, {
        headers: { Origin: new URL(page.url()).origin },
        method,
        data: body,
      });
      return new Response(await res.text(), { status: res.status() });
    };
    const reviewed = requireReviewableDocument(
      await prepareSyntheticDocument(send, {
        target: { operation: "create" },
        editorScope: { kind: "outside", patientId: patient.id, consultationId: null },
        mode: "clinical_record",
        content: syntheticExamRequestContent({
          requestedExams: ["Painel fictício", "Painel fictício"],
          minimumNecessaryConfirmed: true,
          clinicalIndication: "Indicação sintética de verificação",
          outsideEncounterReason: "Fora de consulta por solicitação sintética",
        }),
      }),
    );
    const warnings = syntheticReviewWarnings(reviewed);
    await confirmSyntheticDocument(send, reviewed, {
      requestId: crypto.randomUUID(),
      ...(warnings.length
        ? {
            warningOverride: {
              reviewedWarnings: warnings,
              acknowledged: true,
              reason: "Revisão do exemplo sintético.",
            },
          }
        : {}),
    });
    const lab = await send("/api/patients/" + patient.id + "/labs", "POST", {
      requestId: crypto.randomUUID(),
      analyte: "creatinine",
      unit: "mg/dL",
      value: 1.5,
      measuredAt: "2020-01-02T10:00:00Z",
    });
    expect(lab.status, await lab.text()).toBe(201);
    const visit = await send("/api/consultations/start", "POST", {
      patientId: patient.id,
      appointmentId: null,
    });
    expect(visit.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await visit.json());
    await page.goto("/patients/" + patient.id);
    await page.getByRole("tab", { name: "Exames", exact: true }).click();
    const panel = page.getByRole("region", { name: "Acompanhamento de exames" }),
      order = panel.locator("details").first();
    await order.locator(":scope > summary").click();
    const first = order
      .locator("details")
      .filter({ has: page.locator("summary").filter({ hasText: "1. Painel fictício" }) });
    await first.locator("summary").focus();
    await page.keyboard.press("Enter");
    await first.getByRole("checkbox", { name: /Creatinina.*1,5/iu }).check();
    await first.getByLabel("Nota clínica ou motivo").fill("Laudo sintético recebido.");
    await first
      .getByRole("button", { name: "Registrar recebimento completo", exact: true })
      .click();
    await expect(first.locator("summary")).toContainText("Aguardando revisão");
    await first.locator("summary").click();
    await first.getByLabel("Retorno vinculado à revisão").selectOption(consultation.id);
    await first
      .getByLabel("Nota clínica ou motivo")
      .fill("Revisão concluída no retorno sintético.");
    await first.getByRole("button", { name: "Confirmar revisão e encerrar", exact: true }).click();
    await expect(first.locator("summary")).toContainText("Encerrado");
    await first.locator("summary").click();
    await expect(first.getByLabel("Retorno vinculado à revisão")).toHaveValue(consultation.id);
    await expect(first.getByText(/^Retorno vinculado: /u)).toContainText(
      consultation.id.slice(0, 8),
    );
    await first
      .getByLabel("Nota clínica ou motivo")
      .fill("Registro complementar, sem mudança do retorno.");
    const [saved] = await Promise.all([
      page.waitForResponse(
        (r) => r.request().method() === "POST" && r.url().includes("/exam-tracking/items/"),
      ),
      first.getByRole("button", { name: "Confirmar revisão e encerrar", exact: true }).click(),
    ]);
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON().returnConsultationId).toBe(consultation.id);
    await expect(order.locator("summary").filter({ hasText: "2. Painel fictício" })).toContainText(
      "Aguardando resultado",
    );
  },
);

test("Phase 5 contracts: pediatric BMI measurement date, bilirubin bounds, and versioned clinical library review", async ({
  page,
}) => {
  await signInAsAdmin(page);

  // 1. Pediatric BMI uses explicit measurement date and rejects ambiguous thousands grouping
  await page.goto("/calculators/bmi-universal");
  await page.getByRole("button", { name: "Pediátrico", exact: true }).click();
  await page.getByLabel("Data de Nascimento", { exact: true }).fill("2024-01-15");
  const measurementDate = page.getByLabel("Data da medida", { exact: true });
  await measurementDate.fill("2024-07-15");
  await page.locator("#growth-weight").fill("3.200");
  await page.locator("#growth-weight").blur();
  await expect(
    page.getByText(/Use vírgula para decimais e retire o separador de milhar\./u),
  ).toBeVisible();
  await page.locator("#growth-weight").fill("7.9");
  await page.locator("#growth-height").fill("67.6");
  await page.getByRole("button", { name: "Masculino", exact: true }).click();
  await expect(page.getByText("0-23 meses (WHO) • IMC (kg/m²)")).toBeVisible();
  await page.getByText("Entradas utilizadas", { exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Entradas utilizadas" }).getByText("6 meses", { exact: true }),
  ).toBeVisible();
  await measurementDate.fill("2023-12-01");
  await measurementDate.blur();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: "A data da medida não pode anteceder a data de nascimento." }),
  ).toBeVisible();

  // 2. Neonatal bilirubin rejects ambiguous thousands and >60 mg/dL, while accepting 0 mg/dL
  await page.goto("/calculators/neonatal-bilirubin?tool=bhutani");
  await page.getByTestId("days-input").fill("1");
  await page.getByTestId("hours-input").fill("0");
  const bilirubinInput = page.getByTestId("bilirubin-value-input");
  const addBilirubinButton = page.getByTestId("add-measurement-button");
  await bilirubinInput.fill("1.200");
  await bilirubinInput.blur();
  await expect(addBilirubinButton).toBeDisabled();
  await expect(
    page
      .getByRole("alert")
      .filter({ hasText: /Use vírgula para decimais e retire o separador de milhar\./u }),
  ).toBeVisible();
  await bilirubinInput.fill("61");
  await bilirubinInput.blur();
  await expect(addBilirubinButton).toBeDisabled();
  await expect(page.getByRole("alert").filter({ hasText: /entre 0 e 60 mg\/dL/u })).toBeVisible();
  await bilirubinInput.fill("0");
  await expect(addBilirubinButton).toBeEnabled();
  await addBilirubinButton.click();
  await expect(
    page.getByRole("button", { name: "Remover medição 0.0 mg/dL em 24 horas" }),
  ).toBeVisible();

  // 3. Versioned clinical review on MedCalc QTc: requires explicit human confirmation, persists across reload, dark+mobile+a11y
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await page.goto("/calculators/qtc-arrhythmia-risk");
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  const reviewPanel = page.getByTestId("clinical-library-review-panel");
  await expect(reviewPanel).toBeVisible();
  await expect(reviewPanel).toContainText("Revisão pendente");
  const openBtn = reviewPanel.getByRole("button", { name: "Registrar revisão", exact: true });
  await openBtn.focus();
  await expect(openBtn).toBeFocused();
  await openBtn.click();
  await reviewPanel.getByLabel("Estado da revisão", { exact: true }).selectOption("approved");
  await reviewPanel.getByRole("button", { name: "Salvar revisão da versão", exact: true }).click();
  await expect(
    reviewPanel.getByRole("alert").filter({ hasText: "Confirme explicitamente" }),
  ).toBeVisible();
  await reviewPanel.getByRole("checkbox").check();
  await reviewPanel.getByLabel("Data da conferência da fonte", { exact: true }).fill("2026-12-20");
  await reviewPanel.getByRole("button", { name: "Salvar revisão da versão", exact: true }).click();
  await expect(reviewPanel).toContainText("Revisão humana registrada");
  await page.reload();
  await expect(page.getByTestId("clinical-library-review-panel")).toContainText(
    "Revisão humana registrada",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
