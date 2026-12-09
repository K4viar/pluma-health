import { expect, test } from "@playwright/test";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  signInAsAdmin,
} from "./helpers";

test("complex synthetic chart stays readable and clinically important records remain visible", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Densidade Sintético E2E",
    cpf: syntheticCpf(),
  });
  const patientId = new URL(page.url()).pathname.split("/").at(-1);
  const origin = new URL(page.url()).origin;
  const path = apiBaseUrl + "/api/patients/" + patientId;
  async function seed(endpoint: string, method: "POST" | "PATCH", data: object) {
    const response = await page.request.fetch(endpoint, {
      method,
      headers: { Origin: origin },
      data,
    });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const summary = await (await page.request.get(path + "/clinical-summary")).json();
  const history = [
    "Paciente sintético em acompanhamento longitudinal por condições crônicas, com registros revisados em visitas anteriores.",
    "Há relato de oscilação de sintomas em períodos distintos; não há confirmação de associação causal entre sintomas e medicações.",
    "Os resultados laboratoriais foram coletados em datas diferentes. Os exames devem ser interpretados em relação ao contexto clínico de cada consulta.",
    "Histórico de seguimento com outras equipes e orientações de acompanhamento registradas nas notas anteriores.",
  ].join("\n\n");
  await seed(path + "/clinical-summary", "PATCH", {
    expectedUpdatedAt: summary.clinicalSummary.updatedAt,
    relevantHistory: history.repeat(4),
    importantNotes: history.repeat(2),
  });
  const allergies = ["Dipirona", "Penicilina", "Látex"];
  for (const label of allergies)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "allergy",
      label,
      details: "Registro sintético de reação, conferir relato original.",
    });
  await seed(apiBaseUrl + "/api/patient-safety", "POST", {
    patientId,
    category: "alert",
    label: "Alerta sintético prioritário",
    details: "Verificar antes de qualquer procedimento.",
  });
  const problems = [
    "Hipertensão arterial",
    "Diabetes mellitus tipo 2",
    "Dislipidemia",
    "Hipotireoidismo",
    "Asma",
    "Osteoartrose",
    "Enxaqueca",
    "Refluxo gastroesofágico",
    "Insônia",
    "Anemia em investigação",
  ];
  for (const label of problems)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "problem",
      label,
      details:
        "Registro sintético em acompanhamento; confirmação e evolução nas consultas anteriores.",
    });
  for (let index = 1; index <= 10; index++)
    await seed(apiBaseUrl + "/api/patient-safety", "POST", {
      patientId,
      category: "medication",
      label: "Medicação sintética " + index,
      details: "Uso referido em registro anterior; conferir situação atual.",
    });
  for (let index = 0; index < 24; index++)
    await seed(path + "/labs", "POST", {
      analyte: index % 2 ? "creatinine" : "glucose",
      value: index % 2 ? Number((0.8 + index / 50).toFixed(2)) : 92 + index,
      unit: "mg/dL",
      measuredAt: new Date(Date.UTC(2026, 8, index + 1, 12)).toISOString(),
    });
  await page.reload();
  await expect(page.getByRole("heading", { name: "Segurança clínica", exact: true })).toBeVisible();
  await expect(
    page.getByText("Alerta sintético prioritário", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Resultados laboratoriais", exact: true }),
  ).toBeVisible();
  const historyRegion = page.getByRole("region", { name: "História relevante", exact: true });
  const expand = historyRegion.getByRole("button", { name: "Ler texto completo" });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(historyRegion.getByText(history.repeat(4), { exact: true })).toBeVisible();
  await historyRegion.getByRole("button", { name: "Recolher texto" }).click();
  for (const label of allergies)
    await expect(page.locator("#overview-safety").getByText(label, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Problemas: 10 registros ativos" })).toBeVisible();
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    const shortcuts = page.getByRole("navigation", { name: "Atalhos da visão geral" });
    if (size.width < 1024) await shortcuts.getByText("Ir para seção", { exact: true }).click();
    await shortcuts.getByRole("link", { name: "Resultados", exact: true }).click();
    await expect(page.locator("#overview-labs")).toBeFocused();
    await expect(
      page.getByRole("heading", { name: "Resultados laboratoriais", exact: true }),
    ).toBeInViewport();
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.querySelector("main")?.scrollTo(0, 0);
    });
    const metrics = await page.evaluate(() => {
      const main = document.querySelector("main");
      return {
        width: document.documentElement.scrollWidth,
        height: main?.scrollHeight ?? document.documentElement.scrollHeight,
        viewport: innerHeight,
      };
    });
    expect(metrics.width).toBeLessThanOrEqual(size.width);
    console.log("overview-density", JSON.stringify({ size, ...metrics }));
    await page.screenshot({
      path: testInfo.outputPath("complex-" + size.width + ".png"),
      fullPage: true,
      animations: "disabled",
    });
    await page.screenshot({
      path: testInfo.outputPath("viewport-" + size.width + ".png"),
      animations: "disabled",
    });
    await expectNoSeriousAccessibilityViolations(page);
  }
  const tabs = [
    ["Resumo", "Resumo clínico"],
    ["Linha do tempo", "Linha do tempo"],
    ["Consulta", "Nenhum atendimento em andamento"],
    ["Receitas", "Receitas"],
    ["Exames", "Exames laboratoriais"],
    ["Atestados", "Atestados"],
    ["Revisões", "Revisões clínicas"],
    ["Cadastro", "Cadastro"],
  ] as const;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
    for (const [index, [label, heading]] of tabs.entries()) {
      await page.getByRole("tab", { name: label, exact: true }).click();
      const tablist = page.getByRole("tablist", { name: "Seções do prontuário" });
      expect(await tablist.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
        await tablist.evaluate((element) => element.clientWidth),
      );
      const panel = page.getByRole("tabpanel", { name: label, exact: true });
      await expect(panel.getByRole("heading", { name: heading, exact: true })).toBeVisible();
      await page.evaluate(() => {
        window.scrollTo(0, 0);
        document.querySelector("main")?.scrollTo(0, 0);
      });
      await page.screenshot({
        path: testInfo.outputPath("tab-" + width + "-" + index + ".png"),
        animations: "disabled",
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
      await expectNoSeriousAccessibilityViolations(page);
      if (label === "Linha do tempo") {
        const problemsDisclosure = page
          .locator("summary")
          .filter({ hasText: "Problemas: 10 registros ativos" });
        await expect(problemsDisclosure).toBeVisible();
        await problemsDisclosure.click();
        await expect(
          problemsDisclosure
            .locator("..")
            .getByText("Hipertensão arterial", { exact: false })
            .last(),
        ).toBeVisible();
        await problemsDisclosure.click();
        await panel.getByLabel("Buscar na linha do tempo").fill("sem-correspondencia-sintetica");
        await expect(panel.getByText("Nenhum registro corresponde aos filtros.")).toBeVisible();
        await panel.getByRole("button", { name: "Limpar filtros" }).click();
        await expect(
          panel.getByRole("heading", { name: "Creatinina sérica", exact: true }).first(),
        ).toBeVisible();
      }
      if (label === "Exames") {
        const search = panel.getByLabel("Buscar resultado laboratorial");
        await search.fill("creatinina");
        await expect(panel.getByText("12 de 24 resultados", { exact: true })).toBeVisible();
        await panel.getByRole("button", { name: "Limpar busca de exames" }).click();
        await expect(
          panel.getByRole("button", { name: "Mostrar mais resultados (4)" }),
        ).toBeVisible();
      }
      if (label === "Revisões") {
        await panel.getByLabel("Buscar registro").fill("creatinina");
        await expect(panel.getByText(/registros encontrados/u)).toBeVisible();
        await panel.getByRole("button", { name: "Limpar busca" }).click();
        await expect(panel.getByLabel("Buscar registro")).toHaveValue("");
      }
    }
    await page.getByRole("tab", { name: "Resumo", exact: true }).click();
    await page.getByRole("link", { name: "Ver arquivos", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Documentos arquivados", exact: true }),
    ).toBeInViewport();
    await expect(page.locator("#patient-documents-history")).toBeFocused();
    await page.getByRole("tab", { name: "Resumo", exact: true }).click();
    await page.getByRole("link", { name: "Ver receitas", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Receitas emitidas", exact: true }),
    ).toBeInViewport();
    await expect(page.locator("#prescriptions-history")).toBeFocused();
  }
});
