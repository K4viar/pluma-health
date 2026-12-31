import { expect, test } from "./native-fixture";
import { expectNoSeriousAccessibilityViolations, setupFirstAdmin, signInAsAdmin } from "./helpers";

test.use({ fixtureServer: "calendar", timezoneId: "America/Sao_Paulo" });
test("authorizes in a browser popup and displays read-only busy blocks in the agenda", async ({
  native,
  page,
  context,
}) => {
  test.setTimeout(60000);
  await context.route("https://accounts.google.com/o/oauth2/v2/auth?**", async (route) => {
    const consent = new URL(route.request().url());
    const callback = new URL(consent.searchParams.get("redirect_uri") ?? "");
    expect(callback.origin).toBe(native.apiUrl);
    callback.searchParams.set("state", consent.searchParams.get("state") ?? "");
    callback.searchParams.set("code", consent.searchParams.get("code_challenge") ?? "");
    await route.fulfill({ status: 302, headers: { location: callback.href } });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => localStorage.setItem("theme", "dark"));
  await setupFirstAdmin(page, { origin: native.webUrl, auditOnboarding: false });
  await signInAsAdmin(page, native.webUrl);
  await page.goto(native.webUrl + "/settings");
  const connect = page.getByRole("button", { name: "Conectar Google Agenda", exact: true });
  await connect.focus();
  await expect(connect).toBeFocused();
  await connect.press("Enter");
  const authorize = page.getByRole("link", { name: "Autorizar no Google" });
  await expect(authorize).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(authorize).toBeFocused();
  expect(await authorize.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
    "none",
  );
  const [popup] = await Promise.all([page.waitForEvent("popup"), authorize.press("Enter")]);
  await expect(popup.getByText("Google Agenda autorizado.", { exact: false })).toBeVisible();
  await expect(popup).toHaveURL(/\/google-calendar\/complete$/u);
  await popup.close();

  const professionals = await page.request.get(native.apiUrl + "/api/schedule/professionals");
  expect(professionals.ok()).toBe(true);
  const [{ id: clinicianUserId }] = await professionals.json();
  const busyDay = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
  }).format(new Date(Date.now() + 86_400_000));
  const appointment = await page.request.post(native.apiUrl + "/api/appointments", {
    headers: { Origin: native.webUrl },
    data: {
      requestId: crypto.randomUUID(),
      patientName: "Agendamento sintético de calendário",
      clinicianUserId,
      startsAt: busyDay + "T13:15:00Z",
      durationMinutes: 30,
    },
  });
  expect(appointment.status(), await appointment.text()).toBe(201);
  await page
    .getByRole("combobox", { name: "Calendário", exact: true })
    .selectOption({ label: "Agenda sintética (principal)" });
  await page
    .getByRole("combobox", { name: "Direção da sincronização" })
    .selectOption("bidirectional_busy_only");
  await page.getByRole("button", { name: "Salvar calendário" }).press("Enter");
  await page.getByRole("button", { name: "Sincronizar agora" }).press("Enter");
  await expect(page.getByText(/Última sincronização em/u)).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/\bdark\b/u);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expectNoSeriousAccessibilityViolations(page);

  await page.goto(native.webUrl + "/agenda");
  await expect(page.getByText("Ocupado · Google Agenda", { exact: true })).toBeVisible();
  await expect(page.getByText("Somente leitura", { exact: false })).toBeVisible();
  await expect(page.getByText("Conflito com o Google Agenda", { exact: true })).toBeVisible();
  const item = page.getByRole("article", {
    name: "Agendamento de Agendamento sintético de calendário",
  });
  await item.getByRole("button", { name: /Mais ações do agendamento/u }).press("Enter");
  await item.getByRole("menuitem", { name: "Remarcar", exact: true }).press("Enter");
  await item.getByLabel("Duração (min)", { exact: true }).fill("35");
  const warning = item.getByRole("status").filter({ hasText: "Conflito com o Google Agenda" });
  await expect(warning).toBeVisible();
  await expect(warning.getByRole("checkbox")).toHaveCount(0);
  const save = item.getByRole("button", { name: "Salvar alteração", exact: true });
  const confirm = item.getByRole("checkbox", {
    name: "Confirmo o encaixe apesar dos conflitos atuais",
  });
  await expect(save).toBeDisabled();
  await expect(confirm).toBeDisabled();
  await item.getByLabel("Motivo do encaixe").fill("Encaixe sintético autorizado");
  await expect(confirm).toBeEnabled();
  await expect(save).toBeDisabled();
  await confirm.check();
  await expect(save).toBeEnabled();
  await item.getByRole("button", { name: "Cancelar", exact: true }).last().press("Enter");
  await expect(page.getByText("SYNTHETIC_PRIVATE_GOOGLE_SUMMARY")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByText("Ocupado · Google Agenda", { exact: true })).toBeVisible();
  await page.goto(native.webUrl + "/settings");
  await expect(
    page.getByText(/blocos de horários ocupados já enviados continuam no Google Agenda/u),
  ).toBeVisible();
  await page.getByRole("button", { name: "Desconectar Google Agenda", exact: true }).press("Enter");
  await expect(page.getByText("Não conectado", { exact: true })).toBeVisible();
  await page.goto(native.webUrl + "/agenda");
  await expect(page.getByText("Ocupado · Google Agenda", { exact: true })).toHaveCount(0);
});
