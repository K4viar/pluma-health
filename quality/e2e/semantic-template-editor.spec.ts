import { expect, test } from "@playwright/test";
import { openMainNavigation, signInAsAdmin } from "./helpers";

test("author a formatted semantic template and persist the field in a dark mobile editor", async ({
  page,
}, testInfo) => {
  await signInAsAdmin(page);
  await openMainNavigation(page, "Biblioteca");
  await page.getByRole("button", { name: "Modelos", exact: true }).click();
  await page.getByRole("button", { name: "Novo modelo", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Novo modelo", exact: true });
  await dialog.getByLabel("Título", { exact: true }).first().fill("Modelo semântico sintético");
  const editor = dialog.getByRole("textbox", { name: "Conteúdo do modelo" });
  await editor.fill("Texto fixo sintético");
  await editor.press("ControlOrMeta+a");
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
  await page.getByRole("button", { name: "Modelos", exact: true }).click();
  await expect(page.getByText("Modelo semântico sintético", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("template-mobile.png"), fullPage: true });
});
