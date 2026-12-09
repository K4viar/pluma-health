import { expect, test } from "@playwright/test";
import {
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
  await expect(registration.getByText(/nascimento e CPF/u)).toBeVisible();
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
  await expectNoSeriousAccessibilityViolations(page);

  await appointmentCard.getByRole("button", { name: "Remarcar" }).click();
  await expect(appointmentCard.getByLabel("Data e hora", { exact: true })).toBeFocused();
  await appointmentCard.getByLabel("Duração (min)").fill("45");
  await appointmentCard.getByLabel("Motivo", { exact: true }).fill("Retorno confirmado");
  await appointmentCard.getByRole("button", { name: "Salvar alteração" }).click();
  await expect(appointmentCard.getByText("Retorno confirmado")).toBeVisible();
  await expect(appointmentCard.getByText("45 min")).toBeVisible();

  await appointmentCard.getByRole("link", { name: "Paciente Agenda Lab E2E" }).click();
  await expect(page.getByRole("heading", { name: "Paciente Agenda Lab E2E" })).toBeVisible();

  const labsPanel = page.locator("section", {
    has: page.getByRole("heading", { name: "Exames laboratoriais", exact: true }),
  });
  await labsPanel.getByRole("button", { name: "Creatinina sérica", exact: true }).click();
  await labsPanel.getByLabel("Valor", { exact: true }).fill("1.2");
  await labsPanel.getByRole("button", { name: "Registrar resultado" }).click();
  await expect(labsPanel.getByText("1,2 mg/dL")).toBeVisible();

  await labsPanel.getByRole("button", { name: "Corrigir", exact: true }).click();
  const labItem = labsPanel.locator("li", { hasText: "Creatinina sérica" });
  await labItem.getByLabel("Valor", { exact: true }).fill("1.6");
  await labItem.getByLabel("Motivo da correção").fill("Retificação conforme laudo oficial");
  await labItem.getByRole("button", { name: "Salvar correção" }).click();
  await expect(labsPanel.getByText("1,6 mg/dL")).toBeVisible();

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
