import { test } from "bun:test";
import { expect } from "@playwright/test";
import { calculatorBrowser } from "../test/browser";

const fixture = calculatorBrowser("score-card");

test("the evidence and pending inputs use the same clinical labels and keep unreported findings blank", async () => {
  const page = await fixture.page("#renal", { viewport: { width: 390, height: 844 } });
  try {
    const card = page.getByTestId("embedded-score-card");
    const evidence = card.getByRole("region", { name: "Evidências dos campos" });
    const pending = card.getByRole("region", { name: "Dados pendentes" });
    for (const label of ["Creatinina sérica (mg/dL)", "Gestação", "Creatinina instável"]) {
      await expect(evidence.getByText(label, { exact: true })).toBeVisible({ timeout: 5000 });
      await expect(pending.getByLabel(label, { exact: true })).toHaveValue("");
    }
    await expect(card.getByTestId("score-insert-button")).toHaveCount(0);
  } finally {
    await page.close();
  }
}, 30_000);

test("reviews computable evidence, opens the prefilled calculator and inserts only on click", async () => {
  const page = await fixture.page("", { viewport: { width: 390, height: 844 } });
  try {
    page.setDefaultTimeout(5_000);
    const card = page.getByTestId("embedded-score-card");
    await expect(card).toHaveAttribute("data-card-kind", "computable");
    await expect(card).toHaveAttribute("data-calculator-id", "heart-score");
    await expect(card.getByText("2 pontos", { exact: true })).toBeVisible();
    await expect(card.getByText("Baixa", { exact: true })).toBeVisible();
    await expect(card.getByText("Baixo risco", { exact: true })).toBeVisible();
    await expect(card.getByText("Motor medcalc-lean", { exact: false })).toBeVisible();
    await card.getByText("Referências", { exact: true }).click();
    await expect(card.getByText("Six AJ", { exact: false }).first()).toBeVisible();
    const evidence = card
      .locator("details")
      .filter({ has: page.getByText("ECG", { exact: true }) });
    await expect(evidence.getByText("ECG normal")).toBeHidden();
    await evidence.locator("summary").press("Enter");
    await expect(evidence.getByText("ECG normal")).toBeVisible();
    await expect(evidence.getByText("Transcrição de áudio")).toBeVisible();
    await expect(evidence.getByText("transcript-1", { exact: true })).toBeVisible();
    await expect(evidence.getByText("manual-1, transcript-1")).toBeVisible();
    await expect(evidence.getByText("0 ms", { exact: true })).toBeVisible();

    const open = card.getByTestId("score-open-full-drawer");
    await open.click();
    const dialog = page.getByRole("dialog", { name: "HEART Score" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("2 de 5 domínios respondidos")).toBeVisible();
    await expect(dialog.getByRole("button", { name: /Altamente suspeita/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(open).toBeFocused();
    await open.click();
    await dialog.getByRole("button", { name: "Fechar calculadora" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("insertions")).toHaveText("0");
    await card.getByTestId("score-insert-button").click();
    await expect(page.getByTestId("insertions")).toHaveText("1");
  } finally {
    await page.close();
  }
}, 30_000);

test("keeps missing values unanswered and recalculates with real Lean after explicit answers", async () => {
  const page = await fixture.page("#partial");
  try {
    page.setDefaultTimeout(5_000);
    const card = page.getByTestId("embedded-score-card");
    await expect(card).toHaveAttribute("data-card-kind", "partial");
    const pending = card.getByRole("region", { name: "Dados pendentes" });
    const confusion = pending.getByLabel("Confusão", { exact: true });
    const age = pending.getByLabel("Idade (anos)", { exact: true });
    await expect(confusion).toHaveValue("");
    await expect(age).toHaveValue("");
    await expect(card.getByLabel("Frequência respiratória", { exact: true })).toHaveCount(0);
    await expect(card.getByTestId("score-insert-button")).toHaveCount(0);
    await card.getByTestId("score-open-full-drawer").click();
    const dialog = page.getByRole("dialog", { name: "CURB-65 / CRB-65" });
    await expect(
      dialog.getByRole("textbox", { name: "Frequência respiratória (irpm)" }),
    ).toHaveValue("18");
    await expect(
      dialog.getByRole("group", { name: "Confusão" }).getByText("Sem resposta"),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Fechar calculadora" }).click();
    await expect(dialog).toBeHidden();
    await age.fill("70");
    await expect(card).toHaveAttribute("data-card-kind", "partial");
    await expect(page.getByTestId("recalculated")).toBeEmpty();
    await confusion.selectOption({ label: "Não" });
    await expect(card).toHaveAttribute("data-card-kind", "computable");
    await expect(card.getByText("1", { exact: true })).toBeVisible();
    await expect(page.getByTestId("recalculated")).toContainText('"numericScore":1');
    await expect(page.getByTestId("recalculated")).toContainText('"state":"ExplicitlyDenied"');
    await expect(card.getByText("Negado explicitamente", { exact: false })).toBeVisible();
    await expect(card.getByTestId("score-insert-button")).toBeEnabled();
    await expect(page.getByTestId("insertions")).toHaveText("0");
    await card.getByTestId("score-insert-button").click();
    await expect(page.getByTestId("insertions")).toHaveText("1");
  } finally {
    await page.close();
  }
}, 30_000);

test("reviews all CAGE answers in the drawer and evaluates the deeply sedated CAM-ICU branch", async () => {
  const cage = await fixture.page("#cage", {
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  try {
    await cage.getByTestId("score-open-full-drawer").press("Enter");
    const dialog = cage.getByRole("dialog", { name: "CAGE" });
    await expect(dialog.locator("select option:checked")).toHaveText(["Sim", "Não", "Sim", "Não"]);
    await dialog.getByRole("button", { name: "Calcular", exact: true }).click();
    await expect(dialog.getByText("2 pontos", { exact: true })).toBeVisible();
    await dialog
      .getByLabel("Reduzir o consumo de bebida", { exact: true })
      .selectOption({ label: "Sem resposta" });
    await expect(dialog.getByRole("button", { name: "Calcular", exact: true })).toBeDisabled();
    await expect(dialog.getByText("2 pontos", { exact: true })).toHaveCount(0);
    await cage.keyboard.press("Escape");
    await expect(cage.getByTestId("score-open-full-drawer")).toBeFocused();
  } finally {
    await cage.close();
  }
  const cam = await fixture.page("#cam");
  try {
    const rass = cam.getByLabel("Pontuação RASS", { exact: true });
    await rass.selectOption({ label: "-3" });
    await expect(cam.getByTestId("score-insert-button")).toHaveCount(0);
    await rass.selectOption({ label: "-5" });
    await expect(cam.getByText("não avaliável", { exact: true })).toBeVisible();
    await expect(cam.getByTestId("score-insert-button")).toBeEnabled();
    await expect(cam.getByTestId("recalculated")).toContainText(
      '"hasAcuteChangeOrFluctuation":{"state":"Missing"',
    );
  } finally {
    await cam.close();
  }
}, 30_000);
