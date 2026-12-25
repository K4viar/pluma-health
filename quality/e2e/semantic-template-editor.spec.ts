import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { expect, test } from "@playwright/test";
import { apiBaseUrl, openMainNavigation, signInAsAdmin } from "./helpers";

test("author a formatted semantic template and persist the field in a dark mobile editor", async ({
  page,
}, testInfo) => {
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
  await page.screenshot({ path: testInfo.outputPath("template-desktop.png"), fullPage: true });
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
  await page.screenshot({ path: testInfo.outputPath("template-mobile.png"), fullPage: true });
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
