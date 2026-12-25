import { test, expect } from "./native-fixture";
import { setupFirstAdmin, signInAsAdmin, openMainNavigation } from "./helpers";

test("administrator can independently enable and revoke technical telemetry", async ({
  browser,
  native,
}) => {
  test.setTimeout(60_000);
  const context = await browser.newContext({ baseURL: native.webUrl });
  try {
    const page = await context.newPage();
    await setupFirstAdmin(page);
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
    await page.getByRole("checkbox", { name: /Diagnósticos locais/ }).click();
    await expect(page.getByRole("heading", { name: "Histórico local (30 dias)" })).toHaveCount(0);
  } finally {
    await context.close();
  }
});
