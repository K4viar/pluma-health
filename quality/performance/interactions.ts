import type { Locator, Page } from "@playwright/test";
import { Schema } from "effect";
import { NativePatientSearchResultSchema } from "@pluma/contracts/native-patient";
import type { ChaoticClinicManifest } from "../seed/contract";

export const sampleCount = 20;
export const feedbackBudgetMs = 50;
export const feedbackActions = [
  "openRegistration",
  "closeRegistration",
  "openPatientChart",
  "startEncounter",
  "selectConsultation",
  "selectRegistration",
] as const;
export const completionActions = [
  "searchResult",
  "searchHttp",
  "startEncounterEditor",
  "editorAcceptedText",
  "registrationReady",
] as const;
export type Interaction = (typeof feedbackActions)[number] | (typeof completionActions)[number];
export type Samples = Record<Interaction, number[]>;

type VisualChange = {
  selector: string;
  text?: string;
  disappears?: boolean;
  siblingText?: string;
  value?: string;
};

async function observe(target: Locator, event: "click" | "input", changes: VisualChange[]) {
  return target.evaluateHandle(
    (element, options) => {
      const reached = () =>
        options.changes.some((change) => {
          const shown = Array.from(document.querySelectorAll(change.selector)).some((item) => {
            const box = item.getBoundingClientRect();
            return (
              item.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
              box.width > 0 &&
              box.height > 0 &&
              box.right > 0 &&
              box.bottom > 0 &&
              box.left < innerWidth &&
              box.top < innerHeight &&
              (change.text === undefined || item.textContent.trim() === change.text) &&
              (change.value === undefined ||
                (item instanceof HTMLInputElement && item.value === change.value)) &&
              (change.siblingText === undefined ||
                Array.from(item.parentElement?.children ?? []).some(
                  (sibling) => sibling.textContent.trim() === change.siblingText,
                ))
            );
          });
          return change.disappears ? !shown : shown;
        });
      if (document.visibilityState !== "visible" || reached()) {
        throw new Error("A superfície precisa estar visível e no estado inicial.");
      }
      const probe = {
        startedAt: 0,
        finished: new Promise<number>((resolve) => {
          const deadline = window.setTimeout(() => resolve(-1), 120_000);
          element.addEventListener(
            options.event,
            (input) => {
              probe.startedAt = input.timeStamp;
              let firstVisibleMs: number | undefined;
              const frame = () => {
                const elapsed = performance.now() - input.timeStamp;
                const current = reached();
                if (document.visibilityState !== "visible" || elapsed > 120_000) resolve(-1);
                else if (current && firstVisibleMs !== undefined) {
                  window.clearTimeout(deadline);
                  resolve(firstVisibleMs);
                } else {
                  firstVisibleMs = current ? elapsed : undefined;
                  requestAnimationFrame(frame);
                }
              };
              requestAnimationFrame(frame);
            },
            { once: true, capture: true },
          );
        }),
      };
      return probe;
    },
    { event, changes },
  );
}

type ObserveHandle = Awaited<ReturnType<typeof observe>>;

async function finish(probe: ObserveHandle) {
  const elapsed = await probe.evaluate((value) => value.finished);
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error("Resposta visual ausente.");
  return elapsed;
}

export async function click(target: Locator, changes: VisualChange[], samples: number[]) {
  const probe = await observe(target, "click", changes);
  try {
    await target.click();
    samples.push(await finish(probe));
    return await probe.evaluate((value) => value.startedAt);
  } finally {
    await probe.dispose();
  }
}

async function repeat(step: (index: number) => Promise<void>, index = 0): Promise<void> {
  if (index >= sampleCount) return;
  await step(index);
  if ((index + 1) % 5 === 0)
    process.stderr.write(`Repetições concluídas: ${index + 1}/${sampleCount}\n`);
  return repeat(step, index + 1);
}

async function visit(page: Page, url: string, ready: Locator, destination?: string) {
  const link =
    destination &&
    page
      .getByRole("navigation", { name: "Navegação principal" })
      .getByRole("link", { name: destination, exact: true });
  if (link && (await link.isVisible())) await link.click();
  else await page.goto(url);
  const help = page.getByRole("heading", { name: "Ajuda e atalhos" });
  const failure = page
    .getByRole("alert")
    .filter({ hasText: /Reconecte ao servidor|Não foi possível carregar a agenda/u });
  await help.or(ready).or(failure).first().waitFor();
  if (await help.isVisible())
    await page.getByRole("button", { name: "Fechar", exact: true }).click();
  await ready.or(failure).first().waitFor();
  if (!(await ready.isVisible())) throw new Error((await failure.first().innerText()).trim());
}

export function prepareDirectory(page: Page, origin: string) {
  return visit(
    page,
    origin + "/patients",
    page.getByRole("button", { name: "Novo paciente", exact: true }),
  );
}

export async function registration(page: Page, samples: Samples) {
  const drawer = page.getByRole("dialog", { name: "Novo paciente", exact: true });
  const trigger = page.getByRole("button", { name: "Novo paciente", exact: true });
  await repeat(async () => {
    await click(trigger, [{ selector: "dialog[open]" }], samples.openRegistration);
    await drawer.getByLabel("Nome completo").waitFor();
    await click(
      drawer.getByRole("button", { name: "Fechar", exact: true }),
      [{ selector: "dialog[open]", disappears: true }],
      samples.closeRegistration,
    );
  });
}

export async function searchAndOpen(
  page: Page,
  origin: string,
  manifest: ChaoticClinicManifest,
  samples: Samples,
) {
  const input = page.getByRole("textbox", { name: "Buscar paciente ou grupo" });
  await visit(page, origin + "/patients", input, "Pacientes");
  const available = manifest.patients.filter((patient) => patient.encounterIds.active.length === 0);
  if (available.length < sampleCount)
    throw new Error("Faltam pacientes para iniciar consultas distintas.");
  await repeat(async (index) => {
    const patient = available[Math.round((index * (available.length - 1)) / (sampleCount - 1))]!;
    const path = "/patients/" + patient.id;
    const selector = 'a[href="' + path + '"]';
    await input.waitFor();
    await input.evaluate((field) => field.scrollIntoView({ block: "center" }));
    const probe = await observe(input, "input", [{ selector, text: patient.fullName }]);
    try {
      const [response] = await Promise.all([
        page.waitForResponse(
          (item) =>
            item.url() === origin + "/api/patients/search" && item.request().method() === "POST",
        ),
        input.fill(patient.cpf),
      ]);
      if (!response.ok()) throw new Error("Busca falhou com HTTP " + response.status());
      const { patients, total } = Schema.decodeUnknownSync(NativePatientSearchResultSchema)(
        await response.json(),
      );
      if (total !== 1 || patients[0]?.id !== patient.id)
        throw new Error("Resultado de busca incorreto.");
      samples.searchResult.push(await finish(probe));
      await response.finished();
      const { requestStart, responseEnd } = response.request().timing();
      if (requestStart < 0 || responseEnd < requestStart)
        throw new Error("Duração HTTP da busca indisponível.");
      samples.searchHttp.push(responseEnd - requestStart);
    } finally {
      await probe.dispose();
    }
    const link = page.locator(selector).filter({ hasText: patient.fullName }).first();
    await click(
      link,
      [
        { selector: "output", text: "Carregando prontuário..." },
        { selector: "h1,h2", text: patient.fullName },
        { selector: "[role=tablist][aria-label='Seções do prontuário']" },
      ],
      samples.openPatientChart,
    );
    await page.getByRole("heading", { name: patient.fullName, exact: true }).first().waitFor();
    const startedAt = await click(
      page.getByRole("button", { name: "Iniciar consulta", exact: true }),
      [
        { selector: "button:disabled", text: "Abrindo..." },
        { selector: "#tab-consulta[aria-selected=true]" },
      ],
      samples.startEncounter,
    );
    samples.startEncounterEditor.push(await acceptEditorText(page, startedAt));
    await page.getByText("Rascunho salvo no servidor criptografado", { exact: true }).waitFor();
    if (index + 1 < sampleCount) {
      await page.goBack();
      await input.waitFor();
    }
  });
}

async function acceptEditorText(page: Page, startedAt: number) {
  const edit = page.getByTestId("clinical-editor-yjs").locator("[contenteditable=true]");
  const token = "Desempenho sintético " + crypto.randomUUID() + ".";
  await edit.click();
  await page.keyboard.insertText(token);
  return edit.evaluate(
    (node, { start, expected }) => {
      if (
        !(node instanceof HTMLElement) ||
        !node.isContentEditable ||
        !node.textContent.includes(expected)
      )
        throw new Error("O editor não aceitou a frase sintética.");
      return performance.now() - start;
    },
    { start: startedAt, expected: token },
  );
}

export async function consultations(
  page: Page,
  origin: string,
  manifest: ChaoticClinicManifest,
  samples: Samples,
) {
  const patient = manifest.patients.find((item) => item.encounterIds.active.length > 0);
  if (!patient) throw new Error("O cofre precisa ter ao menos um atendimento em andamento.");
  const tab = page.getByRole("tab", { name: "Consulta", exact: true });
  const filter = page.getByRole("textbox", { name: "Buscar paciente ou grupo" });
  await visit(page, origin + "/patients", filter, "Pacientes");
  await filter.fill(patient.cpf);
  await page
    .locator('a[href="/patients/' + patient.id + '"]')
    .filter({ hasText: patient.fullName })
    .first()
    .click();
  await tab.waitFor();
  await repeat(async () => {
    const startedAt = await click(
      tab,
      [{ selector: "#tab-consulta[aria-selected=true]" }],
      samples.selectConsultation,
    );
    samples.editorAcceptedText.push(await acceptEditorText(page, startedAt));
    const registrationTab = page.getByRole("tab", { name: "Cadastro", exact: true });
    const ready = await observe(registrationTab, "click", [
      {
        selector: '[role=tabpanel][aria-labelledby="tab-cadastro"] input:enabled',
        value: patient.fullName,
      },
    ]);
    try {
      await click(
        registrationTab,
        [
          { selector: "output", text: "Salvando rascunho antes de sair..." },
          { selector: "#tab-cadastro[aria-selected=true]" },
        ],
        samples.selectRegistration,
      );
      samples.registrationReady.push(await finish(ready));
    } finally {
      await ready.dispose();
    }
  });
}
