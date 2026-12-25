import { expect, type Page } from "@playwright/test";
import * as fc from "fast-check";
import { Schema } from "effect";
import { PatientLongitudinalContext } from "@pluma/contracts/realtime/encounter-api";
import { openMainNavigation } from "../e2e/helpers";
import type { ChaoticClinicManifest } from "../seed/contract";
import { formattedCpf, inspectLayout, inspectPatient } from "./oracle";

export interface Model {
  patient: number | null;
  tab: string;
  dark: boolean;
}

export interface BrowserClinic {
  page: Page;
  manifest: ChaoticClinicManifest;
  errors: string[];
  steps: string[];
  routes: Set<string>;
}

const editorOf = (page: Page) =>
  page.getByTestId("clinical-editor-yjs").locator("[contenteditable=true]");
const tabNames = ["Resumo", "Cadastro", "Consulta", "Exames", "Receitas"] as const;

async function selectPatient(model: Model, real: BrowserClinic, index: number) {
  const { page, manifest } = real;
  const patient = manifest.patients[index]!;
  if (page.url() === "about:blank") {
    await page.goto("/patients/" + patient.id);
  } else {
    if (model.patient === null)
      await page.getByRole("link", { name: "Voltar ao prontuário", exact: true }).click();
    await openMainNavigation(page, "Pacientes");
    await page.getByLabel("Buscar paciente ou grupo").fill(patient.cpf);
    await page
      .locator(`a[href="/patients/${patient.id}"]`)
      .filter({ visible: true })
      .first()
      .click();
    await expect(page).toHaveURL(new RegExp("/patients/" + patient.id + "(?:\\?|$)", "u"));
  }
  model.patient = index;
  model.tab = "Resumo";
}

async function readLongitudinal(page: Page, id: string) {
  const response = await page.request.get("/api/patients/" + id + "/longitudinal");
  expect(response.ok()).toBe(true);
  return Schema.decodeUnknownSync(PatientLongitudinalContext)(await response.json());
}

async function inspect(model: Model, real: BrowserClinic) {
  await inspectPatient(real.page, real.manifest, model.patient);
  await inspectLayout(real.page);
  expect(real.errors).toEqual([]);
  expect(await real.page.locator("html").evaluate((root) => root.classList.contains("dark"))).toBe(
    model.dark,
  );
  real.routes.add(new URL(real.page.url()).pathname);
}

async function openOmni(real: BrowserClinic, model: Model) {
  const button = real.page.getByRole("button", { name: "Comando rápido", exact: true });
  await button.click();
  const dialog = real.page.getByRole("dialog", { name: "Omni local" });
  const patient = real.manifest.patients[model.patient!]!;
  await expect(dialog).toContainText(patient.fullName);
  await expect(dialog).toContainText(formattedCpf(patient.cpf));
  await inspectLayout(real.page);
  return { button, dialog, patient };
}

const commands = {
  async abrirPaciente(model, real, value) {
    await selectPatient(model, real, value % real.manifest.patients.length);
  },
  async trocarAba(model, { page }, value) {
    const tab = tabNames[value % tabNames.length]!;
    const button = page.getByRole("tab", { name: tab, exact: true });
    await button.click();
    await expect(button).toHaveAttribute("aria-selected", "true");
    model.tab = tab;
  },
  async iniciarOuRetomarConsulta(model, { page }) {
    const editor = editorOf(page);
    if (!(await editor.isVisible())) {
      await page
        .getByRole("button", { name: /^(Atender|Retomar)$/u })
        .first()
        .click();
    }
    await expect(editor).toBeEditable();
    model.tab = "Consulta";
  },
  async digitarOuColarTextoSujoNoYjs(model, real, value) {
    const { page } = real;
    await commands.iniciarOuRetomarConsulta(model, real);
    const editor = editorOf(page);
    const marker = `Laudo simulado ${value} · revisão á`;
    await editor.focus();
    await page.keyboard.press("Control+End");
    await editor.evaluate((node, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", `<table><tr><td><b>${text}</b><td>Obs.&nbsp;Á</table>`);
      node.dispatchEvent(
        new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
      );
    }, marker);
    await expect(editor).toContainText(marker);
    const [snapshot] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url().endsWith("/yjs/snapshot") && response.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Salvar atendimento", exact: true }).click(),
    ]);
    expect(snapshot.status()).toBe(201);
    await expect(page.getByText("Salvo no prontuário", { exact: true })).toBeVisible();
    await page.reload();
    await expect(editorOf(page)).toContainText(marker);
  },
  async abrirEFecharOmni(model, real) {
    const { page } = real;
    const url = page.url();
    const { button, dialog, patient } = await openOmni(real, model);
    const before = await readLongitudinal(page, patient.id);
    await dialog.getByLabel("Comando").fill("fr 18");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(button).toBeFocused();
    expect(page.url()).toBe(url);
    expect(await readLongitudinal(page, patient.id)).toEqual(before);
  },
  async executarComandoOmniSeguro(model, real, value) {
    const { page } = real;
    const { dialog, patient } = await openOmni(real, model);
    const rate = 12 + (value % 12);
    const before = await readLongitudinal(page, patient.id);
    await dialog.getByLabel("Comando").fill("fr " + rate);
    await dialog.getByRole("button", { name: "Confirmar criação" }).click();
    await expect(dialog).toBeHidden();
    const after = await readLongitudinal(page, patient.id);
    expect(
      after.vitals.filter((item) => !before.vitals.some((old) => old.id === item.id)),
    ).toMatchObject([{ patientId: patient.id, respiratoryRateBpm: rate }]);
  },
  async abrirCalculadoraMedCalc(model, { page }) {
    await page.goto("/calculators");
    await page.getByRole("searchbox", { name: "Buscar calculadoras" }).fill("CAGE");
    await page.getByRole("link", { name: "CAGE", exact: true }).click();
    await expect(page.getByRole("heading", { name: "CAGE", exact: true, level: 1 })).toBeVisible();
    model.patient = null;
    model.tab = "";
  },
  async alternarTemaClaroEscuro(model, { page }) {
    const current = page.url();
    await page.goto("/settings");
    const appearance = page.getByTestId("appearance-settings-panel");
    await expect(appearance).toBeVisible();
    await appearance
      .getByRole("button", { name: model.dark ? "Claro" : "Escuro", exact: true })
      .click();
    model.dark = !model.dark;
    await page.goto(current);
  },
  async navegarVoltarAvancar(model, { page }) {
    const before = page.url();
    await page.goto("/agenda");
    await expect(page.getByRole("heading", { name: /agenda/iu }).first()).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(before);
    await page.goForward();
    await expect(page).toHaveURL(/\/agenda$/u);
    await page.goBack();
    await expect(page).toHaveURL(before);
    if (model.patient === null) await expect(page.locator("main h1").first()).toBeVisible();
  },
  async recarregarPagina(model, { page }) {
    const before = page.url();
    await page.reload();
    await expect(page).toHaveURL(before);
    if (model.patient !== null)
      await expect(page.getByRole("tab", { name: model.tab, exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    else await expect(page.locator("main h1").first()).toBeVisible();
  },
  async atrasarProximoGetDePaciente(model, real, value) {
    const { page, manifest } = real;
    const index = value % manifest.patients.length;
    const path = "/api/patients/" + manifest.patients[index]!.id;
    const delay = 800 + (value % 701);
    let delayed = 0;
    await page.route(
      (url) => url.pathname === path,
      async (route) => {
        expect(route.request().method()).toBe("GET");
        delayed++;
        await new Promise((resolve) => setTimeout(resolve, delay));
        await route.continue();
      },
      { times: 1 },
    );
    await selectPatient(model, real, index);
    await inspectPatient(page, manifest, index);
    expect(delayed).toBe(1);
  },
  async cliqueDuploEmAcaoAtual(model, { page }) {
    if (model.patient === null) {
      const search = page
        .getByRole("banner")
        .getByRole("button", { name: /^Buscar(?: Ctrl\+K)?$/u });
      await search.dblclick();
      const dialog = page.getByRole("dialog", { name: "Busca global" });
      await expect(dialog).toHaveCount(1);
      await expect(dialog.getByRole("combobox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(search).toBeFocused();
    } else {
      const tab = page.getByRole("tab", { name: "Cadastro", exact: true });
      await tab.dblclick();
      await expect(tab).toHaveAttribute("aria-selected", "true");
      model.tab = "Cadastro";
    }
  },
  async alternarOfflineCurto(model, { page, manifest }) {
    await page.context().setOffline(true);
    try {
      await expect(
        page.getByRole("heading", { name: "Conexão protegida interrompida" }),
      ).toBeVisible();
      if (model.patient !== null)
        await expect(
          page.getByRole("heading", {
            name: manifest.patients[model.patient]!.fullName,
            exact: true,
          }),
        ).toHaveCount(0);
    } finally {
      await page.context().setOffline(false);
    }
    const reconnect = page.getByRole("button", { name: "Reconectar" });
    if (await reconnect.isVisible()) await reconnect.click();
    await expect(page.locator("main h1").first()).toBeVisible();
  },
} satisfies Record<string, (model: Model, real: BrowserClinic, value: number) => Promise<void>>;

export const commandNames = [
  "trocarAba",
  "abrirEFecharOmni",
  "executarComandoOmniSeguro",
  "iniciarOuRetomarConsulta",
  "digitarOuColarTextoSujoNoYjs",
  "abrirPaciente",
  "atrasarProximoGetDePaciente",
  "cliqueDuploEmAcaoAtual",
  "alternarOfflineCurto",
  "abrirCalculadoraMedCalc",
  "alternarTemaClaroEscuro",
  "navegarVoltarAvancar",
  "recarregarPagina",
] as const satisfies (keyof typeof commands)[];
const needsPatient = new Set([
  "trocarAba",
  "iniciarOuRetomarConsulta",
  "digitarOuColarTextoSujoNoYjs",
  "abrirEFecharOmni",
  "executarComandoOmniSeguro",
]);

export function command(
  name: keyof typeof commands,
  value: number,
): fc.AsyncCommand<Model, BrowserClinic> {
  const label = name + "(" + value + ")";
  return {
    toString: () => label,
    check: (model) => model.patient !== null || !needsPatient.has(name),
    async run(model, real) {
      real.steps.push(label);
      await commands[name](model, real, value);
      await inspect(model, real);
    },
  };
}

export function traces(maxCommands: number) {
  return fc.commands(
    commandNames.map((name) => fc.nat(10_000).map((value) => command(name, value))),
    { maxCommands, size: "max" },
  );
}

export async function openChart(model: Model, real: BrowserClinic) {
  await selectPatient(model, real, 0);
  await inspect(model, real);
}
