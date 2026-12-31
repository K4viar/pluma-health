import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { expect, test } from "@playwright/test";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
} from "./helpers";

test("library extracts PDFs locally, saves reviewed text, and preserves drafts for rejected files", async ({
  page,
  context,
}) => {
  const renderer = await context.newPage();
  await renderer.setContent(
    "<h1>Fonte PDF sintetica</h1><p>marcadorbiblioteca: consultar os dados revisados antes de usar.</p>",
  );
  const readable = await renderer.pdf({ format: "A4" });
  await renderer.setContent("<canvas width='300' height='120'></canvas>");
  const scan = await renderer.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (!canvas) throw new Error("Missing fixture canvas");
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("Missing fixture drawing context");
    drawing.fillStyle = "white";
    drawing.fillRect(0, 0, 300, 120);
    drawing.fillStyle = "black";
    drawing.font = "24px sans-serif";
    drawing.fillText("Imagem sintetica", 10, 60);
    return canvas.toDataURL("image/png");
  });
  await renderer.setContent(`<img alt="" src="${scan}">`);
  const imageOnly = await renderer.pdf({ format: "A4" });
  await renderer.close();
  await signInAsAdmin(page);
  await openMainNavigation(page, "Biblioteca");
  await page
    .getByRole("tablist", { name: "Seções da biblioteca" })
    .getByRole("tab", { name: "Bases de conhecimento", exact: true })
    .click();
  await page.getByRole("button", { name: "Adicionar base de conhecimento", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Adicionar base de conhecimento", exact: true });
  const upload = dialog.getByLabel("Arquivo local (PDF, TXT, MD ou CSV)");
  const source = dialog.getByLabel("Texto da fonte");
  let savedSources = 0;
  const workerRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/library/knowledge"))
      savedSources++;
    if (request.url().includes("pdf.worker.min.mjs")) workerRequests.push(request.url());
  });
  const workerGate = Promise.withResolvers<void>();
  const workerStarted = Promise.withResolvers<void>();
  await page.route("**/pdfjs/pdf.worker.min.mjs", async (route) => {
    workerStarted.resolve();
    await workerGate.promise;
    await route.continue();
  });
  await source.fill("Rascunho antes da leitura.");
  try {
    await upload.setInputFiles({
      name: "cancelado.pdf",
      mimeType: "application/pdf",
      buffer: readable,
    });
    await workerStarted.promise;
    await expect(source).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancelar leitura", exact: true }).click();
    await expect(
      dialog.getByText("Leitura cancelada. O texto anterior foi mantido."),
    ).toBeVisible();
    await expect(source).toBeEnabled();
    await expect(source).toHaveValue("Rascunho antes da leitura.");
    expect(savedSources).toBe(0);
  } finally {
    workerGate.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await upload.setInputFiles({
    name: "Fonte PDF sintetica.pdf",
    mimeType: "application/pdf",
    buffer: readable,
  });
  await expect(source).toHaveValue(/marcadorbiblioteca/u);
  await expect(dialog.getByLabel("Título", { exact: true })).toHaveValue("Fonte PDF sintetica");
  await expect(source).toBeEnabled();
  expect(savedSources).toBe(0);
  expect(workerRequests.length).toBeGreaterThan(0);
  expect(workerRequests.every((url) => new URL(url).origin === new URL(page.url()).origin)).toBe(
    true,
  );
  await expectNoSeriousAccessibilityViolations(page);
  await dialog.getByRole("button", { name: "Salvar fonte", exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(savedSources).toBe(1);
  await page.getByLabel("Termo de busca").fill("marcadorbiblioteca");
  await page.getByRole("button", { name: "Buscar na base", exact: true }).click();
  await expect(page.locator("blockquote").filter({ hasText: "marcadorbiblioteca" })).toBeVisible();

  await page.getByRole("button", { name: "Adicionar base de conhecimento", exact: true }).click();
  await source.fill("Rascunho preservado para revisar.");
  await upload.setInputFiles("quality/e2e/fixtures/knowledge-protected.pdf");
  await expect(dialog.getByText(/protegido por senha/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "digitalizado.pdf",
    mimeType: "application/pdf",
    buffer: imageOnly,
  });
  await expect(dialog.getByText(/não contém texto selecionável/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "invalido.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("PDF incompleto"),
  });
  await expect(dialog.getByText(/Não foi possível ler este PDF/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  await upload.setInputFiles({
    name: "grande.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.alloc(2_000_001),
  });
  await expect(dialog.getByText(/até 2 MB com nome/u)).toBeVisible();
  await expect(source).toHaveValue("Rascunho preservado para revisar.");
  expect(savedSources).toBe(1);
});

test("author a formatted semantic template and persist the field in a dark mobile editor", async ({
  page,
}) => {
  await signInAsAdmin(page);
  await openMainNavigation(page, "Biblioteca");
  await page.getByRole("tab", { name: "Modelos", exact: true }).click();
  await page.getByRole("button", { name: "Novo modelo", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Novo modelo", exact: true });
  await dialog.getByLabel("Título", { exact: true }).first().fill("Modelo semântico sintético");
  const editor = dialog.getByRole("textbox", { name: "Conteúdo do modelo" });
  await editor.fill("Texto fixo sintético");
  await editor.press("ControlOrMeta+a");
  await dialog.getByRole("button", { name: "Mais formatação", exact: true }).click();
  await dialog.getByLabel("Fonte", { exact: true }).selectOption("Georgia");
  await expect(editor.locator("span[data-clinical-typography]").first()).toHaveCSS(
    "font-family",
    "Georgia",
  );
  await editor.press("End");
  await editor.press("Enter");
  await dialog.getByLabel("Nome do campo", { exact: true }).fill("História clínica");
  await dialog
    .getByLabel("Como a IA deve preencher", { exact: true })
    .fill("Descreva sintomas relatados sem inventar fatos.");
  await dialog.getByRole("button", { name: "Inserir campo IA", exact: true }).click();
  await expect(editor.locator("[data-clinical-template-field]")).toHaveText("IA: História clínica");
  await expect(dialog.getByRole("button", { name: "Por seções", exact: true })).toBeDisabled();
  const [created] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" && response.url().endsWith("/api/library/templates"),
    ),
    dialog.getByRole("button", { name: "Salvar modelo", exact: true }).click(),
  ]);
  expect(created.ok(), await created.text()).toBe(true);
  await expect(dialog).toBeHidden();
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("tab", { name: "Modelos", exact: true }).click();
  await expect(page.getByText("Modelo semântico sintético", { exact: true })).toBeVisible();
});

test("visit type filters initial templates; chosen revision is previewed and a new consultation is explicit", async ({
  page,
}) => {
  await signInAsAdmin(page);
  const name = "Paciente Retorno Modelo E2E",
    title = "Orientação de retorno E2E",
    note = "Confirmar adaptação ao plano na próxima visita.";
  const headers = { Origin: new URL(page.url()).origin };
  const patientCreated = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: { ...scenario.patient, fullName: name, documentId: syntheticCpf() },
    },
  });
  expect(patientCreated.ok(), await patientCreated.text()).toBe(true);
  const response = await page.request.post(apiBaseUrl + "/api/library/templates", {
    headers,
    data: {
      title,
      isDefault: true,
      workflow: { kind: "evolution", visitTypes: ["follow_up"] },
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: note }] }],
      },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  await page.goto("/encounters");
  await page.getByRole("button", { name: "Novo Atendimento", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Iniciar Atendimento" });
  await dialog.getByText("Opções do atendimento", { exact: true }).click();
  const choose = dialog.getByLabel("Modelo inicial");
  await expect(choose).toHaveValue("");
  await expect(choose.locator("option").filter({ hasText: title })).toHaveCount(0);
  await dialog.getByLabel("Tipo de consulta").selectOption("follow_up");
  const option = choose.locator("option").filter({ hasText: title });
  await expect(option).toHaveCount(1);
  await choose.selectOption({ label: title + " (Padrão)" });
  await expect(dialog.getByText("Conteúdo inicial a conferir: " + note)).toBeVisible();
  await dialog.getByPlaceholder("Nome ou CPF").fill(name);
  await dialog.getByRole("button", { name: new RegExp(name) }).click();
  const [started] = await Promise.all([
    page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/api/consultations/start"),
    ),
    dialog.getByRole("button", { name: "Iniciar atendimento", exact: true }).click(),
  ]);
  expect(started.ok(), await started.text()).toBe(true);
  expect((await started.json()).consultation).toMatchObject({
    visitType: "follow_up",
    richTextContentJson: {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: note }] }],
    },
  });
});

test("the prescription library supports keyboard consultation and pediatric checks in dark mode on mobile", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Sintético Biblioteca Rx",
    cpf: syntheticCpf(),
    dateOfBirth: "2016-05-12",
  });
  const patientId = new URL(page.url()).pathname.split("/").at(-1);
  const vitals = await page.request.post(apiBaseUrl + "/api/vital-signs", {
    headers: { Origin: new URL(page.url()).origin },
    data: { patientId, weightKg: 25 },
  });
  expect(vitals.status(), await vitals.text()).toBe(201);
  const tab = page.getByRole("tab", { name: "Receitas", exact: true });
  await tab.focus();
  await tab.press("Enter");
  const library = page.getByText("Biblioteca de prescrições", { exact: true });
  await library.focus();
  await library.press("Enter");
  const search = page.getByLabel("Buscar protocolo");
  await expect(search).toBeVisible();
  await expect(library).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  await search.fill("anafilaxia");
  await page.getByText("Filtrar", { exact: true }).click();
  await page.getByRole("combobox", { name: "Cenário", exact: true }).selectOption("emergency");
  await page.getByLabel("Especialidade", { exact: true }).selectOption("Alergias e anafilaxia");
  await page.getByLabel("Buscar fármaco").fill("Adrenalina");
  await page.getByLabel("Protocolo", { exact: true }).selectOption("ref-anafilaxia");
  const details = page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: "Anafilaxia" }) });
  await expect(details.getByText(/Auditoria parcial · Somente consulta/)).toBeVisible();
  await expect(details.getByRole("button", { name: /emitir|prescrever/i })).toHaveCount(0);
  await expect(details.getByText("Itens de auditoria")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await details.scrollIntoViewIfNeeded();
  const openCheck = page.getByRole("button", { name: "Conferência pediátrica", exact: true });
  await openCheck.focus();
  await openCheck.press("Enter");
  await expect(page.getByLabel("Peso atual (kg)")).toHaveValue("25");
  await page.getByLabel("Tipo de cálculo").selectOption("volume");
  const fields = [
    ["Idade atual (meses)", "120"],
    ["Idade mínima segundo a fonte (meses)", "24"],
    ["Indicação ou contexto conferido", "Conferência sintética"],
    ["Volume confirmado (mL/kg)", "4"],
    ["Limite por administração (mL)", "100"],
    ["Documento, versão e data", "Documento sintético v1"],
    ["Seção ou página da fonte", "p. 8"],
    ["URL HTTPS da fonte", "https://pediatric.example.invalid/source"],
  ] as const;
  await fields.reduce(async (previous, [label, value]) => {
    await previous;
    await page.getByLabel(label, { exact: true }).fill(value);
  }, Promise.resolve());
  await page.getByRole("button", { name: "Conferir cálculo" }).press("Enter");
  await expect(page.getByText("100 mL de volume teórico.")).toBeVisible();
  const changeWeight = async (weightKg: number) => {
    const response = await page.request.post(apiBaseUrl + "/api/vital-signs", {
      headers: { Origin: new URL(page.url()).origin },
      data: { patientId, weightKg },
    });
    expect(response.status(), await response.text()).toBe(201);
  };
  const weight = page.getByLabel("Peso atual (kg)");
  await changeWeight(20);
  await expect(weight).toHaveValue("20");
  await expect(page.getByText("100 mL de volume teórico.")).toHaveCount(0);
  await weight.fill("25");
  await page.getByRole("button", { name: "Conferir cálculo" }).press("Enter");
  await changeWeight(18);
  await expect(page.getByText(/Peso do prontuário: 18 kg/)).toBeVisible();
  await expect(weight).toHaveValue("25");
  await expect(page.getByText("100 mL de volume teórico.")).toBeVisible();
  await page.getByRole("button", { name: "Usar peso do prontuário" }).click();
  await expect(weight).toHaveValue("18");
  await expect(page.getByText("100 mL de volume teórico.")).toHaveCount(0);
  await weight.fill("25");
  await page.getByLabel("Limite por administração (mL)").fill("99");
  await page.getByRole("button", { name: "Conferir cálculo" }).press("Enter");
  await expect(page.getByText(/Volume superior ao limite/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
