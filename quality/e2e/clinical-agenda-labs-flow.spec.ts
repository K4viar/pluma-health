import { Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { syntheticCpf } from "../../tooling/ai-e2e/scenarios";
import { expect, test } from "@playwright/test";
import {
  apiBaseUrl,
  createPatientAndOpen,
  expectNoSeriousAccessibilityViolations,
  openMainNavigation,
  signInAsAdmin,
} from "./helpers";

test.use({ locale: "en-US", timezoneId: "America/Sao_Paulo" });

test("clinician registers a missing patient without losing the appointment draft", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await signInAsAdmin(page);
  await openMainNavigation(page, "Agenda");
  await page.getByRole("button", { name: "Novo agendamento" }).click();

  const appointment = page.getByRole("dialog", { name: "Novo agendamento" });
  const reason = "Primeira consulta de teste";
  const patientName = "Paciente Novo na Agenda E2E";
  const nextSunday = new Date();
  nextSunday.setUTCDate(nextSunday.getUTCDate() + 7 + ((7 - nextSunday.getUTCDay()) % 7));
  const [year, month, day] = nextSunday.toISOString().slice(0, 10).split("-");
  const date = `${day}/${month}/${year}`;
  const startsAt = `${date} 15:10`;
  const datetime = appointment.getByLabel("Data e hora", { exact: true });
  const reasonField = appointment.getByLabel("Motivo", { exact: true });
  await datetime.fill(startsAt);
  await reasonField.fill(reason);
  await appointment.getByLabel("Paciente cadastrado").fill(patientName);
  await expect(appointment.getByText("Nenhum paciente encontrado.")).toBeVisible();
  const openRegistration = appointment.getByRole("button", {
    name: "Cadastrar paciente",
    exact: true,
  });
  await openRegistration.click();

  const registration = page.getByRole("dialog", { name: "Novo paciente" });
  await expect(registration.getByLabel("Nome completo")).toHaveValue(patientName);
  await registration.getByLabel("Nome completo").press("Escape");
  await expect(registration).toBeHidden();
  await expect(appointment).toBeVisible();
  await expect(reasonField).toHaveValue(reason);
  await expect(datetime).toHaveValue(startsAt);
  await reasonField.evaluate((input) => input.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath("rascunho-preservado-escape.png") });
  await openRegistration.click();
  const createPatient = registration.getByRole("button", { name: "Cadastrar e vincular" });
  await expect(createPatient).toBeInViewport({ ratio: 1 });
  await expect(createPatient).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("cadastro-sem-sair-da-agenda.png") });
  await registration.getByLabel("Nascimento", { exact: true }).fill("12/05/1980");
  await registration.getByLabel("CPF", { exact: true }).fill("794.153.286-73");
  await createPatient.click();

  await expect(registration).toBeHidden();
  const patientField = appointment.getByLabel("Paciente cadastrado");
  await expect(patientField).toHaveValue(patientName);
  await expect(patientField).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath("paciente-vinculado-foco.png") });
  await expect(reasonField).toHaveValue(reason);
  await expect(datetime).toHaveValue(startsAt);
  await appointment.getByRole("button", { name: "Ver horários sugeridos" }).click();
  const emptySlots = appointment.getByText(/Nenhum horário disponível/u);
  await expect(emptySlots).toBeVisible();
  await expect(appointment.getByText(/Horário selecionado/u)).toBeHidden();
  const submit = appointment.getByRole("button", { name: "Agendar", exact: true });
  await expect(submit).toBeDisabled();
  await emptySlots.evaluate((message) => message.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath("sugestoes-sem-horario-selecionado.png") });
  await appointment.getByRole("button", { name: "Escolher outro horário" }).click();
  await expect(datetime).toHaveValue(startsAt);
  await submit.click();

  const card = page.getByRole("article", { name: `Agendamento de ${patientName}` });
  await expect(card.getByText("15:10", { exact: true })).toBeVisible();
  await expect(card.getByText(reason, { exact: true })).toBeVisible();
});

test("clinician manages future agenda returns, corrects lab results with revisions, and hits safe fallbacks", async ({
  page,
}, testInfo) => {
  await signInAsAdmin(page);
  await createPatientAndOpen(page, {
    name: "Paciente Agenda Lab E2E",
    cpf: "372.948.160-69",
  });
  const patientUrl = page.url();

  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: "Agendar consulta", exact: true }).click();
  const newAppointment = page.getByRole("dialog", { name: "Novo agendamento" });
  await expect(newAppointment.getByLabel("Paciente cadastrado")).toHaveValue(
    "Paciente Agenda Lab E2E",
  );
  await newAppointment.getByRole("button", { name: "Fechar", exact: true }).click();
  await page.goto(patientUrl);
  await page.getByRole("button", { name: "Mais ações" }).click();
  await page.getByRole("menuitem", { name: "Agendar retorno" }).click();
  const startsAt = page
    .getByRole("dialog", { name: "Confirmar retorno" })
    .getByLabel("Data e hora", { exact: true });
  const day = (await startsAt.inputValue()).slice(0, 10);
  const confirmReturn = page.getByRole("button", { name: "Confirmar retorno" });
  await startsAt.fill(`01/02/${Number(day.slice(6)) + 1}`);
  await expect(confirmReturn).toBeDisabled();
  await page.screenshot({
    animations: "disabled",
    path: testInfo.outputPath("retorno-horario-incompleto.png"),
  });
  await startsAt.fill(day + " 22:30");
  await confirmReturn.click();
  const viewAgendaLink = page.getByRole("link", { name: "Ver agenda." });
  await expect(viewAgendaLink).toBeVisible();
  await viewAgendaLink.click();

  await expect(page).toHaveURL(/\/agenda\?.*date=/u);
  await expect(page.getByRole("heading", { name: "Agenda", exact: true })).toBeVisible();
  const appointmentCard = page.getByRole("article", {
    name: "Agendamento de Paciente Agenda Lab E2E",
  });
  await expect(appointmentCard).toBeVisible();
  await expect(appointmentCard.getByText("22:30", { exact: true })).toBeVisible();

  await appointmentCard.getByRole("button", { name: /Mais ações do agendamento/u }).click();
  await appointmentCard.getByRole("menuitem", { name: "Remarcar" }).click();
  await expect(appointmentCard.getByLabel("Data e hora", { exact: true })).toBeFocused();
  await appointmentCard.getByLabel("Duração (min)").fill("45");
  await appointmentCard.getByLabel("Motivo", { exact: true }).fill("Retorno confirmado");
  await appointmentCard.getByRole("button", { name: "Salvar alteração" }).click();
  await expect(appointmentCard.getByText("Retorno confirmado")).toBeVisible();
  await expect(appointmentCard.getByText("45 min")).toBeVisible();

  await appointmentCard.getByRole("link", { name: "Paciente Agenda Lab E2E" }).click();
  await expect(page.getByRole("heading", { name: "Paciente Agenda Lab E2E" })).toBeVisible();

  await expect(page.getByRole("heading", { name: "Próximos passos", exact: true })).toBeVisible();
  await expect(page.getByText("Retorno confirmado", { exact: true })).toBeVisible();
  await expect(page.getByText("Primeira consulta de teste", { exact: true })).toBeHidden();
  const patientId = new URL(page.url()).pathname.split("/").at(-1)!;
  const requestHeaders = { Origin: new URL(page.url()).origin };
  const seed = async (path: string, data: object) => {
    const result = await page.request.post(apiBaseUrl + path, { headers: requestHeaders, data });
    expect(result.status(), await result.text()).toBe(201);
  };
  await seed("/api/vital-signs", {
    patientId,
    weightKg: 70,
    heartRateBpm: 68,
    bloodPressure: "120/80",
    takenAt: "2026-11-01T12:00:00Z",
  });
  await seed("/api/vital-signs", { patientId, heartRateBpm: 72, takenAt: "2026-12-01T12:00:00Z" });
  await seed("/api/patient-safety", {
    patientId,
    category: "allergy",
    label: "Alergia sintética para validação",
    details: "Registro de teste",
  });
  await seed("/api/pending-items", { title: "Pendência não vinculada" });
  await page.reload();
  await expect(page.getByText("70 kg", { exact: true })).toBeVisible();
  await expect(page.getByText("72 bpm", { exact: true })).toBeVisible();
  await page.getByText("Evolução dos sinais vitais", { exact: true }).click();
  await page.getByRole("button", { name: "Conferir valores (2)" }).click();
  await expect(page.getByRole("cell", { name: "68 bpm", exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "72 bpm", exact: true })).toBeVisible();
  await page.getByText("Evolução dos sinais vitais", { exact: true }).click();

  await page.getByRole("button", { name: "Nova pendência", exact: true }).click();
  const newPending = page.getByRole("dialog", { name: "Nova pendência" });
  await expect(newPending.getByText("Paciente Agenda Lab E2E")).toBeVisible();
  await newPending.getByLabel("Título").fill("Conferir exames do retorno");
  await newPending.getByLabel("Prioridade").selectOption("high");
  const deadline = newPending.getByLabel("Prazo (opcional)", { exact: true });
  const createPending = newPending.getByRole("button", { name: "Criar pendência" });
  await deadline.fill("12/05");
  await deadline.blur();
  await expect(createPending).toBeDisabled();
  await deadline.fill("12/05/2030 08:30");
  await createPending.click();
  await expect(page.getByText("Conferir exames do retorno", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Pendências do paciente", exact: true }).click();
  await expect(page).toHaveURL(/\/pending\?patientId=/u);
  await expect(page.getByText("Conferir exames do retorno", { exact: true })).toBeVisible();
  await expect(page.getByText("Pendência não vinculada", { exact: true })).toBeHidden();
  await expect(page.getByText(/Prazo: 12\/05\/2030,? 08:30/u)).toBeVisible();
  await page.getByRole("button", { name: "Concluir", exact: true }).click();
  await expect(page.getByText("Nenhuma pendência encontrada.")).toBeVisible();
  await page.getByRole("link", { name: "Paciente Agenda Lab E2E", exact: true }).click();
  await expect(page.getByText("Nenhuma pendência vinculada.")).toBeVisible();

  const summaryDisclosure = page
    .locator("summary")
    .filter({ hasText: "Editar resumo e ver revisões" });
  await expect(page.getByRole("button", { name: "Salvar resumo", exact: true })).toBeHidden();
  await summaryDisclosure.focus();
  await summaryDisclosure.press("Enter");
  await expect(page.getByRole("button", { name: "Salvar resumo", exact: true })).toBeVisible();
  await page.getByLabel("História relevante", { exact: true }).fill("História clínica sintética");
  await summaryDisclosure.press("Enter");
  await expect(page.getByRole("button", { name: "Salvar resumo", exact: true })).toBeHidden();
  await summaryDisclosure.press("Enter");
  await expect(page.getByRole("textbox", { name: "História relevante", exact: true })).toHaveValue(
    "História clínica sintética",
  );
  await page.getByRole("button", { name: "Salvar resumo", exact: true }).click();
  await expect(page.getByText("Resumo clínico salvo.", { exact: true })).toBeVisible();
  await summaryDisclosure.press("Enter");
  await expect(
    page.getByText("História clínica sintética", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Ir para exames", exact: true }).click();
  const labsPanel = page
    .getByRole("heading", { name: "Exames laboratoriais", exact: true })
    .locator("xpath=ancestor::section[1]");
  await labsPanel.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await labsPanel.getByLabel("Valor", { exact: true }).fill("1.2");
  await labsPanel.getByRole("button", { name: "Registrar resultado" }).click();
  await expect(labsPanel.getByText("1,2 mg/dL")).toBeVisible();

  await labsPanel
    .getByRole("button", { name: "Ações do resultado de Creatinina sérica", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Corrigir resultado", exact: true }).click();
  const labItem = labsPanel.locator("li", { hasText: "Creatinina sérica" });
  await labItem.getByLabel("Valor", { exact: true }).fill("1.6");
  await labItem.getByLabel("Motivo da correção").fill("Retificação conforme laudo oficial");
  await labItem.getByRole("button", { name: "Salvar correção" }).click();
  await expect(labsPanel.getByText("1,6 mg/dL")).toBeVisible();
  await page.getByRole("tab", { name: "Resumo", exact: true }).click();
  await expect(page.getByRole("button", { name: "Registrar resultado", exact: true })).toBeHidden();
  await expect(
    page.getByText("1,6 mg/dL", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByText("1,6 mg/dL", { exact: true })).toBeVisible();
  await expect(page.getByText("História clínica sintética", { exact: true })).toBeVisible();
  await expect(page.getByText("Retorno confirmado", { exact: true })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("patient-overview-desktop.png"),
    fullPage: true,
    animations: "disabled",
  });
  await expectNoSeriousAccessibilityViolations(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => localStorage.setItem("theme", "dark"));
  await page.reload();
  await expect(page.getByRole("heading", { name: "Resumo clínico", exact: true })).toBeVisible();
  await expect(
    page.getByText("História clínica sintética", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(
    page.getByText("1,6 mg/dL", { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const nextSteps = await page
    .getByRole("heading", { name: "Próximos passos", exact: true })
    .boundingBox();
  const labsHeading = await page
    .getByRole("heading", { name: "Resultados laboratoriais", exact: true })
    .boundingBox();
  expect(nextSteps!.y).toBeLessThan(labsHeading!.y);
  await page.screenshot({
    path: testInfo.outputPath("patient-overview-mobile-dark.png"),
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByRole("tab", { name: "Revisões", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Registro" })
    .selectOption({ label: "Exame laboratorial: Creatinina sérica (1,6 mg/dL)" });
  await expect(page.getByText(/Retificação conforme laudo oficial/u)).toBeVisible();

  const invalidTabUrl = new URL(patientUrl);
  invalidTabUrl.searchParams.set("tab", "aba-invalida");
  await page.goto(invalidTabUrl.toString());
  await expect(page.getByRole("heading", { name: "Paciente Agenda Lab E2E" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Resumo clínico", exact: true })).toBeVisible();

  await page.goto("/rota-inexistente-teste");
  await expect(
    page.getByRole("heading", { name: "Página não encontrada", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Voltar ao painel", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Painel do dia", exact: true })).toBeVisible();
});

test("rescheduling verifies homonym identity and explicitly accepts the current overlap", async ({
  page,
}) => {
  await signInAsAdmin(page);
  const origin = new URL(page.url()).origin;
  const fullName = "Paciente Homônimo Sintético Agenda";
  const firstCpf = syntheticCpf();
  const secondCpf = syntheticCpf();
  async function patient(documentId: string, dateOfBirth: string) {
    const result = await page.request.post(apiBaseUrl + "/api/patients", {
      headers: { Origin: origin },
      data: {
        requestId: crypto.randomUUID(),
        demographics: { fullName, documentId, dateOfBirth, sexGender: "not_disclosed" },
      },
    });
    expect(result.status(), await result.text()).toBe(201);
    return (await result.json()).patient;
  }
  const a = await patient(firstCpf, "1980-01-01");
  const b = await patient(secondCpf, "1981-02-02");
  const next = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  async function booking(patientId: string, hour: string, reason: string) {
    const result = await page.request.post(apiBaseUrl + "/api/appointments", {
      headers: { Origin: origin },
      data: {
        requestId: crypto.randomUUID(),
        patientId,
        patientName: fullName,
        startsAt: next + "T" + hour + ":00Z",
        reason,
      },
    });
    expect(result.status(), await result.text()).toBe(201);
    return (await result.json()).appointment;
  }
  const original = await booking(a.id, "13:00", "Horário sintético A");
  await booking(b.id, "14:00", "Horário sintético B");
  await page.goto("/agenda?date=" + next);
  const card = page
    .getByRole("article", { name: "Agendamento de " + fullName })
    .filter({ hasText: "Horário sintético A" });
  await card.getByRole("button", { name: /Mais ações do agendamento/u }).click();
  await card.getByRole("menuitem", { name: "Remarcar" }).click();
  const search = card.getByLabel("Paciente vinculado");
  const save = card.getByRole("button", { name: "Salvar alteração" });
  await search.fill("Nome ainda não selecionado");
  await expect(save).toBeDisabled();
  await search.fill(fullName);
  await card.getByRole("button", { name: /02\/02\/1981/u }).click();
  const [year, month, day] = next.split("-");
  await card
    .getByLabel("Data e hora", { exact: true })
    .fill(day + "/" + month + "/" + year + " 11:00");
  await expect(card.getByText("Conflito de agenda", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await card.getByLabel("Motivo do encaixe").fill("Encaixe sintético autorizado");
  await card
    .getByRole("checkbox", { name: "Confirmo o encaixe apesar dos conflitos atuais" })
    .check();
  const submissions: Array<{ requestId: string; conflictReview: { reviewKey: string } }> = [];
  await page.route("**/api/appointments/" + original.id, async (route) => {
    if (route.request().method() !== "PATCH") {
      await route.continue();
      return;
    }
    submissions.push(route.request().postDataJSON());
    if (submissions.length === 1) {
      // Commit through the real API but lose the client's acknowledgment.
      const committed = await route.fetch();
      expect(committed.status(), await committed.text()).toBe(200);
      await route.abort("failed");
      return;
    }
    await route.continue();
  });
  const [saved] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/appointments/" + original.id) &&
        response.request().method() === "PATCH" &&
        response.status() === 200,
    ),
    save.click(),
  ]);
  expect(saved.status(), await saved.text()).toBe(200);
  expect(submissions).toHaveLength(2);
  expect(submissions[0]?.requestId).toBeTruthy();
  expect(submissions[1]).toEqual(submissions[0]);
  const response = await page.request.get(apiBaseUrl + "/api/appointments?date=" + next);
  const updated = (await response.json()).appointments.find(
    (row: { id: string }) => row.id === original.id,
  );
  expect(updated).toMatchObject({ patientId: b.id, startsAt: next + "T14:00:00.000Z" });
});

test("an invalidated outside encounter blocks manual labs, OCR and attachments until its new link is confirmed", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signInAsAdmin(page);
  const headers = { Origin: new URL(page.url()).origin };
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers,
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintético contexto laboratorial",
        documentId: syntheticCpf(),
        dateOfBirth: "1987-01-01",
        sexGender: "female",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto("/patients/" + patient.id + "?tab=exames");
  const labs = page.locator("#patient-lab-results");
  const value = labs.getByLabel("Valor", { exact: true });
  await labs.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await value.fill("1.2");
  const documents = page.locator("#patient-exam-requests");
  const picker = documents.getByRole("button", { name: "Arquivo", exact: true });
  await picker.setInputFiles({
    name: "contexto-anexo.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Anexo sintético"),
  });
  // Delay the actual read, not the server response: the mutation must recheck
  // context after asynchronous file conversion before any HTTP data is sent.
  await page.evaluate(() => {
    const OriginalReader = window.FileReader;
    window.FileReader = class extends OriginalReader {
      override readAsDataURL(file: Blob) {
        if (file instanceof File && file.name === "contexto-anexo.txt") {
          window.FileReader = OriginalReader;
          document.documentElement.dataset.pendingSyntheticFile = "true";
          window.addEventListener("release-synthetic-file", () => super.readAsDataURL(file), {
            once: true,
          });
        } else super.readAsDataURL(file);
      }
    };
  });
  const writes: unknown[] = [];
  page.on("request", (r) => {
    if (
      r.method() === "POST" &&
      (new URL(r.url()).pathname.startsWith(`/api/patients/${patient.id}/labs`) ||
        new URL(r.url()).pathname === "/api/patient-documents")
    )
      writes.push(r.postDataJSON());
  });
  const requested = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(
    (url) =>
      url.pathname === "/api/consultations" && url.searchParams.get("patientId") === patient.id,
    async (route) => {
      requested.resolve();
      await release.promise;
      await route.continue();
    },
  );
  let encounterId: string;
  try {
    await documents.getByRole("button", { name: "Arquivar documento", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("data-pending-synthetic-file", "true");
    const start = await page.request.post(apiBaseUrl + "/api/consultations/start", {
      headers,
      data: { patientId: patient.id, appointmentId: null },
    });
    expect(start.ok(), await start.text()).toBe(true);
    encounterId = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json())
      .consultation.id;
    await requested.promise;
    await page.evaluate(() => window.dispatchEvent(new Event("release-synthetic-file")));
    await expect(
      documents.getByText("O contexto do atendimento mudou", { exact: false }),
    ).toBeVisible();
    await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
    await expect(labs.getByRole("alert")).toContainText("O contexto do atendimento mudou");
    await labs.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Importar laudo (PDF ou foto)" });
    await dialog.getByLabel("Arquivo do laudo").setInputFiles({
      name: "sintetico.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\n"),
    });
    await expect(
      dialog.getByText("O contexto do atendimento mudou", { exact: false }),
    ).toBeVisible();
    expect(writes).toEqual([]);
  } finally {
    release.resolve();
    await page.evaluate(() => window.dispatchEvent(new Event("release-synthetic-file")));
  }
  await expect(value).toHaveValue("");
  // The new encounter still has no documented choice about AI. Manual registration remains available.
  await expect(
    labs.getByRole("button", { name: "Importar laudo (PDF ou foto)", exact: true }),
  ).toHaveCount(0);
  await labs.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await value.fill("1.2");
  const registered = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === `/api/patients/${patient.id}/labs`,
  );
  await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
  const response = await registered;
  expect(response.ok(), await response.text()).toBe(true);
  await picker.setInputFiles({
    name: "anexo-confirmado.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Anexo sintético confirmado"),
  });
  const archived = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && new URL(r.url()).pathname === "/api/patient-documents",
  );
  await documents.getByRole("button", { name: "Arquivar documento", exact: true }).click();
  const documentResponse = await archived;
  expect(documentResponse.ok(), await documentResponse.text()).toBe(true);
  expect(writes).toEqual([
    expect.objectContaining({ consultationId: encounterId }),
    expect.objectContaining({ consultationId: encounterId }),
  ]);
});

test("manual lab editor keeps detection limits and qualitative results out of the numeric field", async ({
  page,
}) => {
  test.setTimeout(90000);
  await signInAsAdmin(page);
  const created = await page.request.post(apiBaseUrl + "/api/patients", {
    headers: { Origin: new URL(page.url()).origin },
    data: {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Paciente sintética valores laboratoriais",
        documentId: syntheticCpf(),
        dateOfBirth: "1987-01-01",
        sexGender: "female",
      },
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await created.json());
  await page.goto("/patients/" + patient.id + "?tab=exames");
  const labs = page.locator("#patient-lab-results");
  await labs.getByRole("button", { name: "INR", exact: true }).click();
  await labs.getByLabel("Tipo de valor", { exact: true }).selectOption("censored");
  await labs.getByLabel("Comparador").selectOption("≤");
  await labs.getByLabel("Valor", { exact: true }).fill("1,25");
  await labs.getByLabel("Data da coleta", { exact: true }).fill("01/03/2025");
  await labs.getByRole("button", { name: "Registrar resultado", exact: true }).click();
  const row = labs.getByRole("listitem").filter({ hasText: "INR" });
  await expect(row).toContainText("≤1,25");
  await expect(row).toContainText("01/03/2025");
  await row.getByRole("button", { name: "Ações do resultado de INR", exact: true }).click();
  await page.getByRole("menuitem", { name: "Corrigir resultado", exact: true }).click();
  await row.getByLabel("Tipo de valor").selectOption("qualitative");
  await row.getByLabel("Valor", { exact: true }).fill("Não detectado");
  await row.getByLabel("Motivo da correção").fill("Conferência sintética da classificação");
  await row.getByRole("button", { name: "Salvar correção", exact: true }).click();
  await expect(row).toContainText("Não detectado");
  await expect(row).toContainText("01/03/2025");
  const history = await page.request.get(apiBaseUrl + "/api/patients/" + patient.id + "/labs");
  expect(await history.json()).toEqual([
    expect.objectContaining({
      revision: 2,
      analyte: "inr",
      value: { kind: "qualitative", text: "Não detectado" },
      unit: null,
      measuredAt: "2025-03-01",
    }),
  ]);
});
