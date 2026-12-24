import { expect, test } from "@playwright/test";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { createPatientAndOpen, signInAsAdmin } from "./helpers";
import type { MedicationPresentation } from "@pluma/contracts/rx/prescription-safety";

function presentation(label: string, id: string): MedicationPresentation {
  const source = {
    title: "Referência sintética para teste de identidade de linha",
    url: "https://example.invalid/catalog",
    section: "Cenário sintético",
    verifiedOn: "2026-12-01",
  };
  return {
    name: label,
    presentationId: id,
    catalogVersion: "synthetic-v1",
    route: "VO",
    normalizedRoute: "oral",
    form: "tablet",
    aliases: [],
    ingredients: [
      {
        ingredientId: "synthetic",
        dcb: "Ingrediente sintético",
        source,
        strength: { value: "10", unit: "mg", per: "tablet", basis: "label" },
      },
    ],
    source,
  };
}

test("Rx editor keeps three row identities through delayed lookup, focus and removal", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente sintético identidade de receita",
    cpf: syntheticCpf(),
  });
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  await page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click();
  const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  await tools.getByRole("button", { name: "Receitas", exact: true }).click();
  const row = (index: number) =>
    tools.getByRole("group", { name: `Medicamento ${index}`, exact: true });
  const name = (index: number) =>
    row(index).getByRole("textbox", {
      name: index === 1 ? "Medicamento" : `Medicamento ${index}`,
      exact: true,
    });
  const add = tools.getByRole("button", { name: "Adicionar medicamento" });
  const delayed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const handled = Promise.withResolvers<void>();
  const lookupPath = "**/api/clinical-references/medications/search";
  await page.route(lookupPath, async (route) => {
    const body: unknown = route.request().postDataJSON();
    if (
      typeof body !== "object" ||
      body === null ||
      !("search" in body) ||
      typeof body.search !== "string"
    )
      throw new Error("Lookup request invalid");
    if (body.search === "Alfa atraso") {
      delayed.resolve();
      await release.promise;
      try {
        await route.fulfill({
          json: { items: [presentation("Alfa antiga 10 mg", "old-alpha")], source: "Sintético" },
        });
      } catch (error) {
        // A canceled request cannot apply its result after focus changes.
        if (
          !(error instanceof Error) ||
          !/aborted|canceled|cancelled|interception|network/u.test(error.message.toLowerCase())
        )
          throw error;
      } finally {
        handled.resolve();
      }
      return;
    }
    const items =
      body.search === "Alfa atual"
        ? [presentation("Alfa selecionada 10 mg", "alpha")]
        : body.search === "Gama"
          ? [presentation("Gama selecionada 10 mg", "gamma")]
          : [];
    await route.fulfill({ json: { items, source: "Sintético" } });
  });
  try {
    await name(1).fill("Alfa");
    await row(1).getByRole("textbox", { name: "Dose", exact: true }).fill("Dose alfa");
    await add.click();
    await name(2).fill("Beta");
    await row(2).getByRole("textbox", { name: "Dose", exact: true }).fill("Dose beta");
    await add.click();
    await name(3).fill("Gama");
    await row(3).getByRole("textbox", { name: "Dose", exact: true }).fill("Dose gama");

    await name(1).fill("Alfa atraso");
    await delayed.promise;
    await name(3).click();
    await expect(row(3).getByRole("button", { name: /Gama selecionada 10 mg/u })).toBeVisible();
    release.resolve();
    await handled.promise;
    await expect(tools.getByRole("button", { name: /Alfa antiga 10 mg/u })).toHaveCount(0);

    await name(1).fill("Alfa atual");
    await row(1)
      .getByRole("button", { name: /Alfa selecionada 10 mg/u })
      .click();
    await expect(name(1)).toHaveValue("Alfa selecionada 10 mg");
    await expect(row(1).getByRole("textbox", { name: "Dose", exact: true })).toHaveValue(
      "Dose alfa",
    );
    await expect(name(2)).toHaveValue("Beta");
    await expect(name(3)).toHaveValue("Gama");
    await expect(row(3).getByRole("textbox", { name: "Dose", exact: true })).toHaveValue(
      "Dose gama",
    );

    await name(3).click();
    await expect(row(3).getByRole("button", { name: /Gama selecionada 10 mg/u })).toBeVisible();
    await row(2).getByRole("button", { name: "Remover medicamento 2", exact: true }).click();
    await expect(row(3)).toHaveCount(0);
    await expect(name(2)).toHaveValue("Gama");
    await row(2)
      .getByRole("button", { name: /Gama selecionada 10 mg/u })
      .click();
    await expect(name(2)).toHaveValue("Gama selecionada 10 mg");
    await expect(row(2).getByRole("textbox", { name: "Dose", exact: true })).toHaveValue(
      "Dose gama",
    );
    await expect(name(1)).toHaveValue("Alfa selecionada 10 mg");
    await expect(row(1).getByRole("textbox", { name: "Dose", exact: true })).toHaveValue(
      "Dose alfa",
    );
    await expect(
      tools
        .locator("[data-conduct-active='true']")
        .getByText("Rascunho protegido no servidor criptografado", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await page.getByRole("tab", { name: "Receitas", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Medicamento", exact: true })).toHaveValue(
      "Alfa selecionada 10 mg",
    );
    await expect(page.getByRole("textbox", { name: "Medicamento 2", exact: true })).toHaveValue(
      "Gama selecionada 10 mg",
    );
    await expect(
      page.getByText("Apresentação selecionada no catálogo. Revise a via e os demais campos."),
    ).toHaveCount(2);
  } finally {
    release.resolve();
    await page.unroute(lookupPath);
  }
});

test("Rx canonical review shows complete instructions and notes and commits only the review token", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente sintético revisão canônica",
    cpf: syntheticCpf(),
  });
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  await page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click();
  const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  await tools.getByRole("button", { name: "Receitas", exact: true }).click();
  const row = tools.getByRole("group", { name: "Medicamento 1", exact: true });
  await row.getByRole("textbox", { name: "Medicamento", exact: true }).fill("Paracetamol 500 mg");
  await row.getByRole("textbox", { name: "Dose", exact: true }).fill("500 mg");
  await row.getByRole("textbox", { name: "Via", exact: true }).fill("VO");
  await row
    .getByRole("textbox", { name: "Frequência", exact: true })
    .fill("Se dor, até 3 vezes ao dia");
  await row.getByRole("textbox", { name: "Duração", exact: true }).fill("3 dias");
  await row.getByRole("textbox", { name: "Quantidade", exact: true }).fill("9 comprimidos");
  await row
    .getByRole("textbox", { name: "Orientações do medicamento 1", exact: true })
    .fill("Orientação sintética principal\nSegunda linha sintética");
  await tools
    .getByRole("textbox", { name: "Notas da receita", exact: true })
    .fill("Nota sintética única\nSegunda nota");
  const prepare = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/document-reviews/prepare" &&
      response.request().method() === "POST",
  );
  await tools.getByRole("button", { name: "Revisar receita", exact: true }).click();
  const prepared = await prepare;
  expect(prepared.ok(), await prepared.text()).toBe(true);
  const canonical: unknown = await prepared.json();
  expect(canonical).toMatchObject({
    status: "reviewable",
    snapshot: {
      content: {
        kind: "prescription",
        medications: [
          {
            medicationName: "Paracetamol 500 mg",
            instructions: "Orientação sintética principal\nSegunda linha sintética",
            quantity: "9 comprimidos",
          },
        ],
        notes: "Nota sintética única\nSegunda nota",
      },
    },
  });
  const dialog = page.getByRole("dialog", { name: "Revisar e emitir receita" });
  await expect(dialog).toContainText("Orientação sintética principal");
  await expect(dialog).toContainText("Segunda linha sintética");
  await expect(dialog).toContainText("Nota sintética única");
  await expect(dialog).toContainText("Segunda nota");
  const checkbox = dialog.getByRole("checkbox", { name: /Revisei os alertas/u });
  if (await checkbox.isVisible()) {
    await checkbox.check();
    await dialog
      .getByRole("textbox", { name: "Motivo da decisão clínica" })
      .fill("Justificativa sintética de revisão por teste");
  }
  const confirmed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/document-reviews/confirm" &&
      response.request().method() === "POST",
  );
  await dialog.getByRole("button", { name: "Confirmar emissão" }).click();
  const commit = await confirmed;
  expect(commit.ok(), await commit.text()).toBe(true);
  expect(commit.request().postDataJSON()).toMatchObject({ kind: "prescription", approved: true });
  expect(commit.request().postDataJSON()).not.toHaveProperty("medications");
  expect(commit.request().postDataJSON()).not.toHaveProperty("notes");
  expect(await commit.json()).toMatchObject({
    kind: "prescription",
    entity: {
      notes: "Nota sintética única\nSegunda nota",
      medications: [{ instructions: "Orientação sintética principal\nSegunda linha sintética" }],
    },
  });
  await expect(dialog).toBeHidden();
});
