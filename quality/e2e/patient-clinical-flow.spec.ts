import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import type { MedicationPresentation } from "@pluma/contracts/rx/prescription-safety";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { Schema } from "effect";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { expect, test } from "@playwright/test";
import { manualFollowup as scenario } from "../seed/fixtures/manual-followup";
import type { Dialog } from "@playwright/test";
import { click as measureVisualClick } from "../performance/interactions";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
} from "./helpers";

test("clinician completes one linked encounter from note through clinical documents", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Atendimento E2E",
    cpf: "123.456.789-09",
  });

  const safetyAction = page.getByRole("button", { name: "Adicionar alergia/alerta" });
  await page.evaluate(() => window.scrollTo(0, 73));
  await safetyAction.click({ trial: true });
  await safetyAction.click();
  const safetyDialog = page.getByRole("dialog", { name: "Adicionar alergia/alerta" });
  await expect(safetyDialog).toContainText("Paciente Atendimento E2E");
  await expect(safetyDialog).toContainText("123.456.789-09");
  await expect(safetyDialog.getByLabel("Nome")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(safetyDialog).toBeHidden();
  await expect(safetyAction).toBeFocused();
  await safetyAction.click();
  await page.getByLabel("Nome").fill("Dipirona");
  await page.getByLabel("Detalhes").fill("rash confirmado");
  await page.getByRole("button", { name: "Adicionar alergia", exact: true }).click();
  await expect(safetyDialog).toBeHidden();
  await expect(page.getByText("Alergias: Dipirona")).toBeVisible();

  await openMainNavigation(page, "Painel");
  await page.getByRole("button", { name: "Buscar Ctrl+K", exact: true }).click();
  const paletteSearch = page.getByRole("combobox", {
    name: "Buscar páginas, pacientes, calculadoras e ações",
  });
  await paletteSearch.fill("123.456.789-09");
  await expect(page.getByRole("option", { name: /Paciente Atendimento E2E/u })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Novo agendamento", exact: true }).click();
  await page.getByLabel("Paciente cadastrado").fill("Paciente Atendimento");
  await page
    .getByRole("button", { name: /Paciente Atendimento E2E/u })
    .filter({ hasText: "123.456.789-09" })
    .click();
  const startsAt = page.getByLabel("Data e hora", { exact: true });
  await startsAt.fill((await startsAt.inputValue()).slice(0, 10) + " 09:00");
  await page.getByLabel("Motivo", { exact: true }).fill("Dor e febre");
  await page.getByRole("button", { name: "Agendar", exact: true }).click();
  const queueItem = page.getByRole("article", {
    name: "Agendamento de Paciente Atendimento E2E",
  });
  await queueItem.getByRole("button", { name: /Mais ações do agendamento/u }).click();
  await queueItem.getByRole("menuitem", { name: "Faltou" }).click();
  await queueItem.getByLabel("Motivo da falta").fill("Paciente avisou atraso");
  await queueItem.getByRole("button", { name: "Confirmar falta" }).click();
  await expect(queueItem.getByText("Faltou", { exact: true })).toBeVisible();
  await queueItem.getByRole("button", { name: "Voltar para agendado" }).click();
  await expect(queueItem.getByText("Agendado", { exact: true })).toBeVisible();
  await queueItem.getByRole("button", { name: /Mais ações do agendamento/u }).click();
  await queueItem.getByRole("menuitem", { name: "Cancelar" }).click();
  await queueItem.getByLabel("Motivo do cancelamento").fill("Reagendamento solicitado");
  await queueItem.getByRole("button", { name: "Confirmar cancelamento" }).click();
  await expect(queueItem.getByText("Cancelado", { exact: true })).toBeVisible();
  await queueItem.getByRole("button", { name: "Voltar para agendado" }).click();
  await expect(queueItem.getByText("Agendado", { exact: true })).toBeVisible();
  await expect(
    queueItem.getByRole("button", { name: "Iniciar consulta", exact: true }),
  ).toBeEnabled();
  let explicitPointerClicks = 0;
  const workflowStartedAt = performance.now();
  explicitPointerClicks += 1;
  // Measure real browser feedback rather than Playwright polling and IPC latency.
  const openEncounterMs: number[] = [];
  await measureVisualClick(
    queueItem.getByRole("button", { name: "Iniciar consulta", exact: true }),
    [{ selector: "h1,h2,h3,h4,h5,h6", text: "Registro do atendimento" }],
    openEncounterMs,
  );
  await expect(page).toHaveURL(/tab=consulta/u);
  await expect(
    page.getByRole("tabpanel", { name: "Consulta" }).getByText(/Presencial · Em andamento ·/u),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Registro do atendimento" })).toBeVisible();
  expect(openEncounterMs[0]).toBeLessThan(1_000);
  await page.screenshot({
    path: testInfo.outputPath("active-consultation-desktop.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: testInfo.outputPath("active-consultation-mobile.png"),
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  const reviewEncounter = page.getByRole("button", { name: "Revisar e concluir" }).first();
  const completionReview = page.getByRole("dialog", { name: "Concluir atendimento" });
  const confirmCompletion = completionReview.getByRole("button", { name: "Confirmar conclusão" });
  await expect(reviewEncounter).toBeEnabled();
  await reviewEncounter.press("Enter");
  await expect(completionReview.getByText("Avaliação: pendente")).toBeVisible();
  await expect(confirmCompletion).toBeDisabled();
  await completionReview.getByRole("button", { name: "Preencher campos pendentes" }).press("Enter");
  await expect(page.getByLabel("Avaliação", { exact: true })).toBeFocused();

  const encounterTabs = page.getByRole("tablist", { name: "Documentos do atendimento" });
  const tabStrip = await encounterTabs.boundingBox();
  expect(tabStrip).not.toBeNull();
  if (!tabStrip) throw new Error("A navegação da consulta não está visível.");
  const tabBoxes = await Promise.all(
    (await encounterTabs.getByRole("tab").all()).map((tab) => tab.boundingBox()),
  );
  for (const box of tabBoxes) {
    expect(box?.x ?? -1).toBeGreaterThanOrEqual(tabStrip.x - 1);
    expect(box ? box.x + box.width : Infinity).toBeLessThanOrEqual(tabStrip.x + tabStrip.width + 1);
  }

  const editor = page.getByTestId("clinical-editor-yjs");
  await expect(editor.getByRole("button", { name: "Ditado por voz" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Revisar propostas", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
  await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).press("Enter");
  const aiChoice = page.getByLabel("Escolha sobre IA neste atendimento");
  await aiChoice.selectOption("informed");
  await expect(
    page.getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true }),
  ).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(window, "SpeechRecognition", {
      configurable: true,
      value: class extends EventTarget {
        processLocally = false;
        lang = "";
        static available(options: { langs: string[]; processLocally: boolean }) {
          document.body.dataset.dictationProbe = JSON.stringify(options);
          return Promise.resolve(document.body.dataset.dictationAvailability ?? "downloadable");
        }
        start() {
          document.body.dataset.dictationStarted = JSON.stringify([this.lang, this.processLocally]);
        }
        stop() {
          this.dispatchEvent(new Event("end"));
        }
      },
    });
  });
  await editor.getByRole("button", { name: "Ditado por voz" }).press("Enter");
  await expect(
    editor.getByText("Ditado local em português indisponível neste navegador."),
  ).toBeVisible();
  await expect(page.locator("body")).toHaveAttribute(
    "data-dictation-probe",
    JSON.stringify({ langs: ["pt-BR"], processLocally: true }),
  );
  expect(await page.locator("body").getAttribute("data-dictation-started")).toBeNull();

  await page.evaluate(() => {
    document.body.dataset.dictationAvailability = "available";
  });
  await editor.getByRole("button", { name: "Ditado indisponível neste navegador" }).press("Enter");
  await expect(page.locator("body")).toHaveAttribute(
    "data-dictation-started",
    JSON.stringify(["pt-BR", true]),
  );
  await editor.getByRole("button", { name: "Ditado por voz" }).press("Enter");

  // Force an actual proposal request to fail, then keep all AI endpoints unavailable.
  const aiRequests: string[] = [];
  await page.route(
    /\/api\/(?:assistant\/|ocr\/|encounters\/[^/]+\/(?:scribe|scores|rx)\/propose|patients\/[^/]+\/labs\/extract-from-file)/u,
    (route) => {
      aiRequests.push(route.request().url());
      return route.fulfill({ status: 503, json: { error: "Motor de IA indisponível no teste." } });
    },
  );
  await page.getByRole("button", { name: "Revisar propostas", exact: true }).click();
  await page.getByRole("button", { name: "Gerar rascunho clínico" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "Motor de IA indisponível no teste." }),
  ).toBeVisible();
  expect(aiRequests).toHaveLength(1);
  const aiRequestsBeforeRefusal = aiRequests[0]!;
  expect(aiRequestsBeforeRefusal).toMatch(/\/scribe\/propose$/u);
  aiRequests.length = 0;
  if (!(await aiChoice.isVisible()))
    await page
      .getByText("Uso de IA · Paciente informado sobre o uso de IA", { exact: true })
      .press("Enter");
  await aiChoice.selectOption("declined");
  await expect(
    page.getByText("Uso de IA · Paciente recusou o uso de IA", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Assistente Clínico" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Ditado por voz" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Revisar propostas" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
  const captureId = new URL(aiRequestsBeforeRefusal).pathname.split("/")[3];
  const capturePage = await page.context().newPage();
  try {
    await capturePage.goto(new URL("/capture/" + captureId, page.url()).toString());
    await expect(
      capturePage.getByText(
        "Este atendimento está no modo sem IA. Continue na evolução manual no computador.",
      ),
    ).toBeVisible();
    await expect(capturePage.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
  } finally {
    await capturePage.close();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("html").evaluate((element) => element.classList.add("dark"));
  await aiChoice.focus();
  await expect(aiChoice).toBeFocused();
  expect(await aiChoice.evaluate((node) => node.getBoundingClientRect().right <= innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: test.info().outputPath("manual-care-mobile.png") });
  await page.setViewportSize({ width: 1280, height: 800 });

  const note = editor.locator("[contenteditable=true]");
  await note.focus();
  await note.press("Control+Shift+s");
  await page.keyboard.insertText("Instrução retirada");
  await note.press("Control+Shift+s");
  await page.keyboard.insertText(" Texto vigente");
  await expect(note.locator("s")).toHaveText("Instrução retirada");
  await page.getByLabel("Motivo do atendimento").fill("Dor e febre há dois dias");
  const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  const uxSamples: Array<{ name: string; clicks: number; scrollPx: number; routeChanges: number }> =
    [];
  const captureUx = async (name: string) =>
    page.screenshot({ path: testInfo.outputPath("ux-" + name + ".png"), animations: "disabled" });
  const selectConduct = async (name: "Sinais" | "Receitas" | "Exames" | "Atestados") => {
    const initialUrl = page.url();
    const before = await page.evaluate(
      () => window.scrollY + (document.querySelector("main")?.scrollTop ?? 0),
    );
    let clicks = 0;
    const direct = tools.getByRole("button", { name, exact: true });
    if (!(await direct.isVisible())) {
      await tools.getByRole("button", { name: "Condutas", exact: true }).click();
      clicks++;
    }
    await direct.click();
    clicks++;
    const heading = tools.getByRole("heading", {
      name: name === "Sinais" ? "Sinais vitais" : name,
      exact: true,
    });
    await expect(heading).toBeVisible();
    await heading.scrollIntoViewIfNeeded();
    const after = await page.evaluate(
      () => window.scrollY + (document.querySelector("main")?.scrollTop ?? 0),
    );
    uxSamples.push({
      name,
      clicks,
      scrollPx: Math.abs(after - before),
      routeChanges: Number(page.url() !== initialUrl),
    });
    if (uxSamples.length <= 4) await captureUx("conduct-" + name);
  };
  await selectConduct("Sinais");
  await page.getByLabel("PA", { exact: true }).fill("120/80");
  await page.getByLabel("FC", { exact: true }).fill("78");
  await selectConduct("Receitas");
  await page.getByLabel("Medicamento", { exact: true }).fill("Dipirona");
  await page.getByLabel("Dose", { exact: true }).fill("500 mg");
  await page.getByLabel("Via", { exact: true }).fill("oral");
  await page.getByLabel("Frequência", { exact: true }).fill("a cada 6 horas se dor");
  await page.getByLabel("Duração", { exact: true }).fill("3 dias");
  await page.getByLabel("Quantidade", { exact: true }).fill("12 comprimidos");
  await selectConduct("Exames");
  await page.getByRole("button", { name: "Check-up" }).press("Enter");
  await page
    .getByLabel("Indicação clínica", { exact: true })
    .fill("Avaliação complementar do quadro atual");
  await selectConduct("Atestados");
  await page.getByLabel("Data de comparecimento", { exact: true }).fill("2025-01-10");
  await expect(page.getByText("Rascunho salvo no servidor criptografado")).toBeVisible({
    timeout: 3000,
  });
  await expect(
    page.getByText("Rascunho protegido no servidor criptografado", { exact: true }),
  ).toHaveCount(4, { timeout: 5000 });
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((key) => key.includes("encounter-draft")),
    ),
  ).toEqual([]);
  await openMainNavigation(page, "Painel");
  await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible();
  await page.goBack();
  await selectConduct("Sinais");
  await expect(page.getByLabel("FC", { exact: true })).toHaveValue("78");
  await page.getByLabel("FC", { exact: true }).fill("79");
  await selectConduct("Receitas");
  await expect(page.getByLabel("Medicamento", { exact: true })).toHaveValue("Dipirona");
  await selectConduct("Exames");
  await expect(page.getByLabel("Exames solicitados")).toHaveValue(/Hemograma/u);
  await selectConduct("Atestados");
  await expect(page.getByLabel("Data de comparecimento", { exact: true })).toHaveValue(
    "2025-01-10",
  );
  await expect(
    page.getByText("Rascunho protegido no servidor criptografado", { exact: true }),
  ).toHaveCount(1);
  page.once("dialog", acceptReloadDialog);
  await page.reload();
  page.off("dialog", acceptReloadDialog);
  await expect(page.getByLabel("Motivo do atendimento")).toHaveValue("Dor e febre há dois dias");
  await expect(page.getByText("Rascunho criptografado recuperado", { exact: true })).toHaveCount(5);
  await selectConduct("Sinais");
  await expect(page.getByLabel("PA", { exact: true })).toHaveValue("120/80");
  await expect(page.getByLabel("FC", { exact: true })).toHaveValue("79");
  await selectConduct("Receitas");
  await expect(page.getByLabel("Medicamento", { exact: true })).toHaveValue("Dipirona");
  await selectConduct("Exames");
  await expect(page.getByLabel("Exames solicitados")).toHaveValue(/Hemograma/u);
  await selectConduct("Atestados");
  await expect(page.getByLabel("Data de comparecimento", { exact: true })).toHaveValue(
    "2025-01-10",
  );

  await page.getByLabel("Avaliação", { exact: true }).fill("Quadro viral sem sinais de alarme.");
  await page
    .getByLabel("Conduta", { exact: true })
    .fill("Hidratação, sintomáticos e retorno se piora.");
  await reviewEncounter.press("Enter");
  await expect(completionReview.getByText("Avaliação: preenchido")).toBeVisible();
  await expect(completionReview.getByText("Conduta: preenchido")).toBeVisible();
  await expect(confirmCompletion).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(reviewEncounter).toBeFocused();
  await page.keyboard.press("Control+S");
  await expect(page.getByText("Salvo no prontuário")).toBeVisible();

  await selectConduct("Sinais");
  await page.getByRole("button", { name: "Salvar sinais" }).press("Enter");
  await expect(
    tools.getByText("Sinais vitais salvos no prontuário.", { exact: true }),
  ).toBeVisible();
  const linkedRecords = page.getByLabel("Registros vinculados");
  await expect(linkedRecords).toContainText("1 sinal vital");

  await selectConduct("Receitas");
  await expect(page.getByText("Atenção: alergia estruturada")).toBeVisible();
  const reviewPrescription = page.getByRole("button", { name: "Revisar receita" });
  await reviewPrescription.press("Enter");
  const prescriptionReview = page.getByRole("dialog", { name: "Revisar e emitir receita" });
  await expect(
    prescriptionReview.getByText("Nome: Paciente Atendimento E2E", { exact: true }),
  ).toBeVisible();
  await expect(
    prescriptionReview.getByRole("alert").filter({ hasText: /Alergia ativa a Dipirona/u }),
  ).toBeVisible();
  await captureUx("blocked-allergy");
  await expect(prescriptionReview.getByRole("button", { name: "Confirmar emissão" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(reviewPrescription).toBeFocused();
  const patientId = new URL(page.url()).pathname.split("/").at(-1);
  const active = await page.request.post(apiBaseUrl + "/api/patient-safety", {
    headers: { Origin: new URL(page.url()).origin },
    data: { patientId, category: "medication", label: "Losartana" },
  });
  expect(active.status()).toBe(201);
  await page.getByLabel("Medicamento", { exact: true }).fill("Ibuprofeno");
  await page.getByLabel("Dose", { exact: true }).fill("200 mg");
  await reviewPrescription.press("Enter");
  await expect(prescriptionReview).toBeVisible();
  const alertAcknowledgement = prescriptionReview.getByRole("checkbox", {
    name: /Revisei os alertas/u,
  });
  await alertAcknowledgement.focus();
  await alertAcknowledgement.press("Space");
  await prescriptionReview
    .getByLabel("Motivo da decisão clínica")
    .fill("Uso registrado apenas para validar o fluxo de segurança E2E.");
  await prescriptionReview.getByRole("button", { name: "Confirmar emissão" }).press("Enter");
  await expect(linkedRecords).toContainText("1 receita");

  await selectConduct("Exames");
  await page.getByRole("button", { name: "Revisar solicitação" }).press("Enter");
  const examReview = page.getByRole("dialog", { name: "Revisar e emitir solicitação" });
  await expect(
    examReview.getByText("Nome: Paciente Atendimento E2E", { exact: true }),
  ).toBeVisible();
  await captureUx("exam-review");
  await examReview.getByRole("button", { name: "Confirmar emissão" }).press("Enter");
  await expect(linkedRecords).toContainText("1 exame");

  await selectConduct("Atestados");
  await page.getByRole("button", { name: "Revisar atestado" }).press("Enter");
  const certificateReview = page.getByRole("dialog", { name: "Revisar e emitir atestado" });
  await expect(
    certificateReview.getByText("Nome: Paciente Atendimento E2E", { exact: true }),
  ).toBeVisible();
  await captureUx("certificate-review");
  await certificateReview.getByRole("button", { name: "Confirmar emissão" }).press("Enter");
  await expect(linkedRecords).toContainText("1 atestado");
  await page.setViewportSize({ width: 390, height: 844 });
  const documentTabs = page.getByRole("tablist", { name: "Documentos do atendimento" });
  expect(await documentTabs.evaluate((element) => element.scrollWidth)).toBeLessThanOrEqual(
    await documentTabs.evaluate((element) => element.clientWidth),
  );
  await page.getByRole("button", { name: "Condutas", exact: true }).first().click();
  await expect(tools).toBeFocused();
  await tools.getByRole("button", { name: "Receitas", exact: true }).click();
  await expect(tools.getByRole("heading", { name: "Receitas", exact: true })).toBeInViewport();
  await captureUx("mobile-receitas");
  await tools.getByRole("link", { name: "Voltar ao registro do atendimento" }).click();
  await expect(page.locator("#encounter-evolution")).toBeFocused();
  await expect(documentTabs).toBeInViewport();
  await expect(page.getByRole("textbox", { name: "Conduta", exact: true })).toHaveValue(
    "Hidratação, sintomáticos e retorno se piora.",
  );
  await reviewEncounter.press("Enter");
  await expect(completionReview).toBeVisible();
  await expect(confirmCompletion).toBeInViewport();
  await captureUx("mobile-completion-review");
  await page.keyboard.press("Escape");
  await expect(reviewEncounter).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 800 });

  await reviewEncounter.press("Enter");
  await expect(page.getByText("Confirma o encerramento deste atendimento?")).toBeVisible();
  await captureUx("completion-review");
  await confirmCompletion.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Nenhum atendimento em andamento" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Atendimentos concluídos" })).toBeVisible();
  expect(aiRequests).toEqual([]);
  expect(performance.now() - workflowStartedAt).toBeLessThan(180_000);
  expect(explicitPointerClicks).toBeLessThanOrEqual(10);
  console.log("encounter-ux-metrics", JSON.stringify(uxSamples));
  await testInfo.attach("encounter-ux-metrics", {
    body: JSON.stringify(uxSamples, null, 2),
    contentType: "application/json",
  });
  await page.getByRole("link", { name: "Abrir registro do atendimento" }).click();
  await expect(page.getByRole("link", { name: "Voltar aos atendimentos" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("completed-consultation.png"),
    animations: "disabled",
  });
  await page.getByRole("link", { name: "Voltar aos atendimentos" }).click();
  await expect(page.getByRole("heading", { name: "Atendimentos concluídos" })).toBeVisible();

  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await expect(
    page.getByText("Hidratação, sintomáticos e retorno se piora.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Abrir atendimento de origem" }).click();
  await expect(page).toHaveURL(/encounterId=/u);
  await expect(
    page.getByRole("button", { name: "Prévia de impressão", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await page.getByRole("link", { name: "Ver receitas", exact: true }).click();
  const prescriptionPrintPromise = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Abrir documento", exact: true }).first().click();
  const prescriptionPrint = await prescriptionPrintPromise;
  await expect(
    prescriptionPrint.getByRole("heading", { name: "Registro clínico — não dispensável" }),
  ).toBeVisible();
  await expect(
    prescriptionPrint.getByRole("button", { name: /Imprimir|Compartilhar|Preparar assinatura/u }),
  ).toHaveCount(0);
  await prescriptionPrint.close();

  await page.getByRole("tab", { name: "Linha do tempo" }).click();
  const timelineConsultation = page.getByRole("article").filter({
    has: page.locator(".clinical-content s").filter({ hasText: "Instrução retirada" }),
  });
  await expect(timelineConsultation.getByText(/^\d{2}\/\d{2}\/\d{4}$/u)).toBeVisible();
  const timelinePrescription = page.getByRole("article").filter({
    has: page.getByRole("heading", { name: "Ibuprofeno", exact: true }),
  });
  await expect(timelinePrescription.getByText(/^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}$/u)).toBeVisible();
  await expect(
    page.locator(".clinical-content s").filter({ hasText: "Instrução retirada" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ibuprofeno", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Hemograma/u })).toBeVisible();

  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: "Exportar e imprimir" }).hover();
  await page.getByRole("menuitem", { name: "Exportar prontuário", exact: true }).click();
  const exportDialog = page.getByRole("dialog", {
    name: "Exportar prontuário em texto legível",
  });
  await expect(exportDialog.getByText("Paciente Atendimento E2E")).toBeVisible();
  await exportDialog.getByLabel("Formato do arquivo").selectOption("json");
  await exportDialog
    .getByLabel("Finalidade auditável da exportação")
    .fill("Cópia solicitada pelo paciente no teste E2E");
  await exportDialog.getByRole("checkbox").check();
  await exportDialog
    .getByLabel("Digite EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA")
    .fill("EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA");
  await expectNoSeriousAccessibilityViolations(page);
  const chartDownload = page.waitForEvent("download");
  await exportDialog.getByRole("button", { name: "Baixar JSON v2" }).click();
  expect((await chartDownload).suggestedFilename()).toContain(
    "prontuario-paciente-atendimento-e2e",
  );
  const exportToast = page
    .locator(".app-toast")
    .filter({ hasText: "Prontuário exportado (JSON v2)." });
  await expect(exportToast).toBeVisible();
  // Check contrast at the start of the entrance animation, not just after it settles.
  await exportToast.evaluate((element) => {
    for (const animation of element.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
    }
  });
  await expect(exportToast).toHaveCSS("opacity", "1");
});

function acceptReloadDialog(dialog: Dialog): Promise<void> {
  return dialog.accept();
}

test("switching cached charts discards the old form and retrying Omni records one vital", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInAsAdmin(page);
  const first = "Paciente Origem Omni";
  const second = "Paciente Destino Omni";
  await createPatientAndOpen(page, { name: second, cpf: "777.888.999-41" });
  await page.getByText("Editar segurança", { exact: true }).click();
  await expect(page.getByLabel("Nome", { exact: true })).toHaveValue("");
  await createPatientAndOpen(page, { name: first, cpf: "390.533.447-05" });
  await page.getByText("Editar segurança", { exact: true }).click();
  await page.getByLabel("Nome", { exact: true }).fill("Alergia exclusiva do primeiro paciente");
  await page.getByRole("button", { name: "Buscar", exact: true }).press("Enter");
  const search = page.getByRole("combobox", {
    name: "Buscar páginas, pacientes, calculadoras e ações",
  });
  await search.fill(second);
  await expect(page.getByRole("option", { name: second })).toBeVisible();
  await search.press("Enter");
  await expect(page.getByRole("heading", { name: second })).toBeVisible();
  await page.getByText("Editar segurança", { exact: true }).click();
  await expect(page.getByLabel("Nome", { exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: "Adicionar à segurança" })).toBeDisabled();
  await page.keyboard.press("Control+k");
  const omni = page.getByRole("dialog", { name: "Omni local" });
  await expect(omni.getByText(`Paciente: ${second}`)).toBeVisible();
  const command = omni.getByLabel("Comando");
  const confirm = omni.getByRole("button", { name: "Confirmar criação" });
  await command.fill("pa 120/80 fc abc");
  await expect(confirm).toBeDisabled();
  await command.fill("pa 120/80 fc 85 sat 98.5");
  await expect(omni.getByText("98.5 %")).toBeVisible();
  await page.route(
    "**/api/vital-signs",
    async (route) => {
      const reply = await route.fetch();
      expect(reply.ok()).toBe(true);
      await route.fulfill({
        response: reply,
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "Falha após a gravação" }),
      });
    },
    { times: 1 },
  );
  await confirm.press("Enter");
  await expect(omni.getByRole("alert")).toBeVisible();
  await confirm.press("Enter");
  await expect(omni).toBeHidden();
  const readings = await page.request.get(
    apiBaseUrl +
      new URL(page.url()).pathname.replace("/patients/", "/api/patients/") +
      "/vital-signs",
  );
  expect(readings.ok()).toBe(true);
  expect(await readings.json()).toMatchObject({
    vitalSigns: [{ heartRateBpm: 85, oxygenSaturationPercent: 98.5 }],
  });
});

test("manual follow-up: Web keeps three distinct lines through review, rejects the allergy, and issues only the corrected prescription", async ({
  page,
}) => {
  test.setTimeout(95_000);
  await signInAsAdmin(page);
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers: { Origin: new URL(page.url()).origin },
    data: { requestId: crypto.randomUUID(), demographics: scenario.patient },
  });
  expect(created.status(), await created.text()).toBe(201);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  const patientId = patient.id;
  await page.goto("/patients/" + patientId);
  await expect(page.getByRole("heading", { name: scenario.patient.fullName })).toBeVisible();
  await page.getByText("Editar resumo e ver revisões", { exact: true }).click();
  await page.getByLabel("Alergias", { exact: true }).fill(scenario.negatedNarrative);
  await page.getByRole("button", { name: "Salvar resumo", exact: true }).click();
  await page.getByText("Editar segurança", { exact: true }).click();
  const reconcile = page.getByRole("region", { name: "Conciliação: Alergias" });
  await expect(reconcile).toContainText(scenario.negatedNarrative);
  await expect(reconcile).toContainText("conciliação necessária");
  await reconcile.getByRole("button", { name: "Confirmar que não há alergia conhecida" }).click();
  await expect(reconcile).toContainText("Ausência conhecida confirmada");
  await page.getByRole("button", { name: "Adicionar alergia/alerta" }).click();
  const safetyDialog = page.getByRole("dialog", { name: "Adicionar alergia/alerta" });
  await safetyDialog.getByLabel("Nome").fill(scenario.allergy.label);
  await safetyDialog.getByLabel("Detalhes").fill(scenario.allergy.details);
  await safetyDialog.getByRole("button", { name: "Adicionar alergia", exact: true }).click();
  await expect(page.getByText("Alergias: Dipirona")).toBeVisible();
  await expect(reconcile).toContainText("conciliação necessária");
  await reconcile.getByRole("button", { name: "Confirmar lista de alergias ativas" }).click();
  await expect(reconcile).toContainText("Lista ativa conciliada");
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  await page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click();
  await page.getByText("Uso de IA · Escolha não registrada", { exact: true }).click();
  await page
    .getByLabel("Escolha sobre IA neste atendimento")
    .selectOption(scenario.consultation.aiPreference);
  await expect(
    page.getByText("Uso de IA · Paciente recusou o uso de IA", { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Iniciar gravação" })).toHaveCount(0);
  await page.getByLabel("Motivo do atendimento").fill(scenario.consultation.reasonForEncounter);
  await page.getByLabel("Avaliação", { exact: true }).fill(scenario.consultation.assessment);
  await page.getByLabel("Conduta", { exact: true }).fill(scenario.consultation.plan);
  const tools = page.getByRole("complementary", { name: "Ferramentas do atendimento" });
  await tools.getByRole("button", { name: "Receitas", exact: true }).click();
  const fillLine = async (number: number, line: (typeof scenario.medications)[number]) => {
    const row = tools.getByRole("group", { name: "Medicamento " + number, exact: true });
    await row
      .getByLabel(number === 1 ? "Medicamento" : "Medicamento " + number, { exact: true })
      .fill(line.medicationName);
    await row.getByLabel("Dose", { exact: true }).fill(line.dosage);
    await row.getByLabel("Via", { exact: true }).fill(line.route);
    await row.getByLabel("Frequência", { exact: true }).fill(line.frequency);
    await row.getByLabel("Duração", { exact: true }).fill(line.duration);
    await row.getByLabel("Quantidade", { exact: true }).fill(line.quantity);
    await row.getByLabel("Orientações do medicamento " + number).fill(line.instructions);
  };
  const add = tools.getByRole("button", { name: "Adicionar medicamento" });
  const [first, contraindicated, third] = scenario.medications;
  await fillLine(1, first);
  await add.click();
  await fillLine(2, contraindicated);
  await add.click();
  await fillLine(3, third);
  const review = tools.getByRole("button", { name: "Revisar receita" });
  await review.click();
  const dialog = page.getByRole("dialog", { name: "Revisar e emitir receita" });
  await expect(
    dialog.getByRole("alert").filter({ hasText: /Alergia ativa a Dipirona/u }),
  ).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Confirmar emissão" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const list = async () => {
    const result = await page.request.get(apiBaseUrl + "/api/prescriptions?patientId=" + patientId);
    expect(result.status()).toBe(200);
    return (await result.json()).prescriptions;
  };
  expect(await list()).toEqual([]);
  await fillLine(2, scenario.replacement);
  const notes = "Nota sintética única\nSegunda nota";
  await tools.getByRole("textbox", { name: "Notas da receita", exact: true }).fill(notes);
  const prepare = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/document-reviews/prepare",
  );
  await review.click();
  const prepared = await prepare;
  expect(prepared.ok(), await prepared.text()).toBe(true);
  const medications = [first, scenario.replacement, third];
  expect(await prepared.json()).toMatchObject({
    status: "reviewable",
    snapshot: { content: { kind: "prescription", medications, notes } },
  });
  for (const instruction of medications.map((line) => line.instructions)) {
    await expect(dialog).toContainText(instruction);
  }
  await expect(dialog).toContainText("Nota sintética única");
  await expect(dialog).toContainText("Segunda nota");
  await expect(
    dialog.getByRole("listitem").filter({ hasText: /Cobertura incompleta do catálogo/u }),
  ).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Confirmar emissão" });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Revisei os alertas/u }).check();
  await dialog
    .getByLabel("Motivo da decisão clínica")
    .fill("Itens fictícios conferidos no cenário sintético");
  const [committed] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/document-reviews/confirm",
    ),
    confirm.click(),
  ]);
  expect(committed.ok(), await committed.text()).toBe(true);
  const payload: unknown = committed.request().postDataJSON();
  expect(payload).toMatchObject({
    kind: "prescription",
    reviewId: expect.any(String),
    approved: true,
  });
  expect(payload).not.toHaveProperty("medications");
  expect(payload).not.toHaveProperty("notes");
  await expect(page.getByLabel("Registros vinculados")).toContainText("1 receita");
  expect(await list()).toEqual([expect.objectContaining({ patientId, medications, notes })]);
});

test("chart scope: a delayed or failed consultation list never mounts emission forms, and retry restores the linked draft", async ({
  page,
}) => {
  test.setTimeout(95_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const create = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Pessoa sintética de contexto",
        documentId: "75383100296",
      },
    },
  });
  expect(create.status(), await create.text()).toBe(201);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await create.json());
  const start = await page.request.post(apiBaseUrl + "/api/consultations/start", {
    headers,
    data: { patientId: patient.id, appointmentId: null },
  });
  expect(start.ok(), await start.text()).toBe(true);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
  const draftPath =
    apiBaseUrl + "/api/consultations/" + consultation.id + "/form-drafts/examRequest";
  const payload = {
    requestId: crypto.randomUUID(),
    recordConsultationId: consultation.id,
    exams: "Painel sintético",
    clinicalIndication: "Conteúdo privado recuperado",
    notes: "",
    outsideEncounterReason: "",
    editingId: null,
    editingUpdatedAt: null,
    copiedFrom: null,
    editingSourceHead: null,
    purpose: {
      kind: "exam_request",
      diagnosisDisclosure: { kind: "absent" },
      minimumNecessaryConfirmed: false,
    },
  };
  const saved = await page.request.patch(draftPath, {
    headers,
    data: { expectedRevision: null, payload },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  const writes: string[] = [];
  const draftWrites: unknown[] = [];
  page.on("request", (r) => {
    if (r.method() === "PATCH" && r.url() === draftPath) draftWrites.push(r.postDataJSON());
    if (
      r.method() !== "GET" &&
      r.method() !== "OPTIONS" &&
      /\/api\/(consultations|prescriptions|exam-requests|certificates|document-reviews)/u.test(
        r.url(),
      )
    )
      writes.push(r.method() + " " + new URL(r.url()).pathname);
  });
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let fail = true;
  await page.route(
    (url) =>
      url.pathname === "/api/consultations" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      if (fail)
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ error: "indisponível" }),
        });
      else await route.continue();
    },
  );
  try {
    await page.goto("/patients/" + patient.id + "?tab=receitas");
    await requested.promise;
    for (const tab of ["Receitas", "Exames", "Atestados"]) {
      await page.getByRole("tab", { name: tab, exact: true }).click();
      await expect(
        page.getByRole("tabpanel").getByText("Carregando contexto do atendimento…"),
      ).toBeVisible();
      await expect(page.getByRole("tabpanel").getByRole("textbox")).toHaveCount(0);
    }
  } finally {
    release.resolve();
  }
  await expect(page.getByRole("tabpanel").getByRole("alert")).toContainText(
    "Não foi possível confirmar",
  );
  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  await expect(page.getByLabel("Exames solicitados", { exact: true })).toHaveCount(0);
  expect(writes).toEqual([]);
  fail = false;
  await page.getByRole("tabpanel").getByRole("button", { name: "Tentar novamente" }).click();
  await expect(page.getByRole("textbox", { name: "Indicação clínica", exact: true })).toHaveValue(
    payload.clinicalIndication,
  );
  await expect(page.getByLabel("Motivo da emissão fora de atendimento")).toHaveCount(0);
  const examsInput = page.getByRole("textbox", { name: "Exames solicitados", exact: true });
  await examsInput.fill("Exame fictício revisado");
  await page.getByRole("button", { name: "Revisar solicitação" }).click();
  const dialog = page.getByRole("dialog", { name: "Revisar e emitir solicitação" });
  await expect(dialog).toBeVisible();
  const changed = page.waitForResponse(
    (r) => new URL(r.url()).pathname === "/api/consultations" && r.ok(),
  );
  const update = await page.request.patch(apiBaseUrl + "/api/consultations/" + consultation.id, {
    headers,
    data: { expectedUpdatedAt: consultation.updatedAt, title: "Revisão sintética" },
  });
  expect(update.ok(), await update.text()).toBe(true);
  await changed;
  await dialog.getByRole("button", { name: "Confirmar emissão" }).click();
  await expect(
    dialog.getByRole("alert").filter({ hasText: /O atendimento mudou|contexto ou a revisão/u }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Voltar e corrigir" }).click();
  await expect(examsInput).toHaveValue("Exame fictício revisado");
  await expect
    .poll(async () => {
      const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(
        await (await page.request.get(draftPath)).json(),
      );
      return draft?.payload.exams;
    })
    .toBe("Exame fictício revisado");
  expect(draftWrites.length).toBeGreaterThan(0);
  for (const write of draftWrites)
    expect(write).toMatchObject({
      payload: {
        clinicalIndication: payload.clinicalIndication,
        exams: "Exame fictício revisado",
        recordConsultationId: consultation.id,
      },
    });
  expect(
    writes.every(
      (write) =>
        write === "PATCH /api/consultations/" + consultation.id + "/form-drafts/examRequest" ||
        write === "POST /api/document-reviews/prepare",
    ),
  ).toBe(true);
  expect(writes.filter((write) => write === "POST /api/document-reviews/prepare")).toHaveLength(1);
  expect(writes).not.toContain("POST /api/document-reviews/confirm");
});

test("chart scope: only a verified outside encounter allows an unlinked request with the clinician's reason", async ({
  page,
}) => {
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Pessoa sintética de contexto",
        documentId: "75383100377",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto("/patients/" + patient.id + "?tab=exames");
  await page.getByLabel("Exames solicitados", { exact: true }).fill("Exame fictício");
  await page
    .getByRole("textbox", { name: "Indicação clínica", exact: true })
    .fill("Caso sintético externo");
  const review = page.getByRole("button", { name: "Revisar solicitação" });
  await expect(review).toBeDisabled();
  await page
    .getByLabel("Motivo da emissão fora de atendimento")
    .fill("Solicitação externa fictícia");
  const prepared = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/document-reviews/prepare",
  );
  await review.click();
  expect(await (await prepared).json()).toMatchObject({
    status: "reviewable",
    snapshot: { editorScope: { kind: "outside", patientId: patient.id, consultationId: null } },
  });
  const issued = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/document-reviews/confirm",
  );
  await page.getByRole("button", { name: "Confirmar emissão" }).click();
  const response = await issued;
  expect(response.ok(), await response.text()).toBe(true);
  expect(await response.json()).toMatchObject({
    kind: "examRequest",
    entity: {
      patientId: patient.id,
      consultationId: null,
      outsideEncounterReason: "Solicitação externa fictícia",
    },
  });
});

test("chart scope: after disconnect a cached outside chart cannot issue or restore its old form before revalidation", async ({
  page,
}) => {
  test.setTimeout(65_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        ...scenario.patient,
        fullName: "Pessoa sintética reconectada",
        documentId: "75383100458",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto("/patients/" + patient.id + "?tab=atestados");
  const reason = page.getByRole("textbox", { name: "Motivo da emissão fora de atendimento" });
  await reason.fill("Somente no primeiro contexto");
  const writes: string[] = [];
  page.on("request", (r) => {
    if (
      r.method() !== "GET" &&
      r.method() !== "OPTIONS" &&
      /\/api\/(consultations|certificates|document-reviews)/u.test(r.url())
    )
      writes.push(r.url());
  });
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (u) => u.pathname === "/api/consultations" && u.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      await route.continue();
    },
  );
  try {
    await page.context().setOffline(true);
    await expect(reason).toHaveCount(0);
    const started = await page.request.post(apiBaseUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, appointmentId: null },
    });
    expect(started.ok(), await started.text()).toBe(true);
    await page.context().setOffline(false);
    await requested.promise;
    await expect(page.getByRole("tabpanel").getByRole("textbox")).toHaveCount(0);
    expect(writes).toEqual([]);
  } finally {
    release.resolve();
    await page.context().setOffline(false);
  }
  await expect(page.getByLabel("Data de comparecimento", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Data de comparecimento", { exact: true })).toHaveValue("");
  await expect(reason).toHaveCount(0);
  expect(writes).toEqual([]);
});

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
