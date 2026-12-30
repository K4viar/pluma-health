import { createPatientAndOpen, setupFirstAdmin, signInAsAdmin } from "./helpers";
import { expect, test } from "./native-fixture";

test("the prescription library supports keyboard consultation and pediatric checks in dark mode on mobile", async ({
  browser,
  native,
}, testInfo) => {
  const context = await browser.newContext({
    baseURL: native.webUrl,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    await setupFirstAdmin(page);
    await signInAsAdmin(page);
    await createPatientAndOpen(page, {
      name: "Paciente Sintético Biblioteca Rx",
      cpf: "529.982.247-25",
      dateOfBirth: "2016-05-12",
    });
    const patientId = new URL(page.url()).pathname.split("/").at(-1);
    const vitals = await page.request.post(native.apiUrl + "/api/vital-signs", {
      headers: { Origin: native.webUrl },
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
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await details.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("rx-library-mobile-dark.png") });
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
      const response = await page.request.post(native.apiUrl + "/api/vital-signs", {
        headers: { Origin: native.webUrl },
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
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
});
