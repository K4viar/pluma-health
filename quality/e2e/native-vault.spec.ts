import type { Page } from "@playwright/test";
import { test, expect } from "./native-fixture";
import { openMainNavigation, setupFirstAdmin, signInAsAdmin } from "./helpers";

const recovery = "SYNTHETIC_BROWSER_RECOVERY_f926";
const password = "SYNTHETIC_BROWSER_PASSWORD_abc9";
const adminName = "ADMIN_BROWSER_SENTINEL_11d0";
const patientName = "PACIENTE_BROWSER_SENTINEL_897a";
const patientNote = "NOTA_BROWSER_SENTINEL_6bc8";

test("an open workstation adopts a shorter inactivity limit set by another workstation", async ({
  browser,
  native,
}) => {
  test.setTimeout(45_000);
  const workstation = await browser.newContext({ baseURL: native.webUrl });
  const admin = await browser.newContext({ baseURL: native.webUrl });
  try {
    const idlePage = await workstation.newPage();
    await idlePage.clock.install();
    await setupFirstAdmin(idlePage);
    await signInAsAdmin(idlePage);

    const settings = await admin.newPage();
    await signInAsAdmin(settings);
    await openMainNavigation(settings, "Configurações");
    await settings.getByRole("button", { name: "Cofre e segurança", exact: true }).click();
    const policy = settings.getByLabel("Tempo de inatividade");
    await expect(policy).toHaveValue("15");
    await policy.selectOption("5");
    await expect(settings.getByText("Tempo de inatividade atualizado.")).toBeVisible();

    await idlePage.bringToFront();
    const updatedStatus = idlePage.waitForResponse(async (response) => {
      if (!response.url().endsWith("/api/vault/status") || !response.ok()) return false;
      const data: unknown = await response.json();
      return (
        typeof data === "object" &&
        data !== null &&
        "inactivityTimeoutMinutes" in data &&
        data.inactivityTimeoutMinutes === 5
      );
    });
    // Advance through the connected workstation's status poll, then verify the real response.
    await idlePage.clock.fastForward(30_000);
    await updatedStatus;
    await idlePage.clock.runFor(100);
    const help = idlePage.getByRole("button", { name: "Ajuda", exact: true });
    const extend = idlePage.getByRole("button", { name: "Manter sessão ativa" });
    await help.focus();
    await idlePage.clock.fastForward(4 * 60_000);
    await expect(extend).toBeVisible();
    await expect(help).toBeFocused();
    await idlePage.keyboard.press("Shift");
    await expect(extend).toBeHidden();
    await idlePage.clock.fastForward(4 * 60_000);
    await expect(extend).toBeVisible();
    await extend.press("Enter");
    await expect(extend).toBeHidden();
    await idlePage.clock.fastForward(4 * 60_000);
    await expect(extend).toBeVisible();
    await idlePage.clock.fastForward(60_000);
    await expect(idlePage).toHaveURL(/\/login$/u);
    await expect(idlePage.getByRole("heading", { name: "Painel do dia" })).toHaveCount(0);
  } finally {
    await Promise.all([workstation.close(), admin.close()]);
  }
});

async function initialize(page: Page, webUrl: string, administrator: string = adminName) {
  await page.goto(webUrl + "/vault/patients");
  await expect(
    page.getByRole("heading", { name: "Configurar cofre local", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Nome completo", { exact: true }).fill(administrator);
  const masterInput = page.getByLabel("Senha mestra (mínimo 12 caracteres)", { exact: true });
  const confirmInput = page.getByLabel("Confirmar senha mestra", { exact: true });
  const profileInput = page.getByLabel("Senha do perfil (8 a 128 caracteres)", { exact: true });
  const profileConfirmInput = page.getByLabel("Confirmar senha do perfil", { exact: true });
  const submitButton = page.getByRole("button", {
    name: "Criar cofre e gerar chave de recuperação",
    exact: true,
  });
  const overlong = "a".repeat(129);
  await profileInput.fill(overlong);
  await profileConfirmInput.fill(overlong);
  await expect(profileInput).toHaveValue(overlong);
  await expect(profileConfirmInput).toHaveValue(overlong);
  await expect(page.getByRole("alert")).toContainText("no máximo 128 caracteres");
  await expect(submitButton).toBeDisabled();
  // Profile password must differ from the master password.
  await profileInput.fill(recovery);
  await profileConfirmInput.fill(recovery);
  await masterInput.fill(recovery);
  await confirmInput.fill(recovery);
  await expect(page.getByRole("alert")).toContainText("deve ser diferente da senha mestra");
  await expect(submitButton).toBeDisabled();
  await profileInput.fill(password);
  await profileConfirmInput.fill(password);
  await submitButton.click();
  await expect(
    page.getByRole("heading", { name: "Guarde sua Chave de Recuperação", exact: true }),
  ).toBeVisible();
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Concluir e abrir prontuário", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Pacientes", exact: true })).toBeVisible();
}
async function createPatient(page: Page) {
  await page.locator("summary", { hasText: "Cadastrar paciente" }).click();
  await page.getByLabel("Nome completo", { exact: true }).fill(patientName);
  await page.getByLabel("Nascimento", { exact: true }).fill("01/01/1990");
  await page.getByLabel("CPF", { exact: true }).fill("52998224725");
  await page.getByLabel("Notas/alertas", { exact: true }).fill(patientNote);
  await page.getByRole("button", { name: "Cadastrar paciente", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Cadastro do paciente", exact: true }),
  ).toBeVisible();
}
async function browserStorage(page: Page) {
  return page.evaluate(async () => {
    const databases = await Promise.all(
      (await indexedDB.databases()).map(async (descriptor) => {
        const name = descriptor.name;
        if (!name) return [];
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.addEventListener("success", () => resolve(request.result), { once: true });
          request.addEventListener("error", () => reject(request.error), { once: true });
        });
        try {
          return await Promise.all(
            Array.from(
              database.objectStoreNames,
              (store) =>
                new Promise<unknown>((resolve, reject) => {
                  const request = database.transaction(store).objectStore(store).getAll();
                  request.addEventListener(
                    "success",
                    () => {
                      const result: unknown = request.result;
                      resolve(result);
                    },
                    { once: true },
                  );
                  request.addEventListener("error", () => reject(request.error), { once: true });
                }),
            ),
          );
        } finally {
          database.close();
        }
      }),
    );
    const cached = await Promise.all(
      (await caches.keys()).map(async (key) => {
        const cache = await caches.open(key);
        return Promise.all(
          (await cache.keys()).map(async (request) => ({
            url: request.url,
            body: await (await cache.match(request))?.text(),
          })),
        );
      }),
    );
    return JSON.stringify({
      local: Object.fromEntries(
        Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)]),
      ),
      session: Object.fromEntries(
        Object.keys(sessionStorage).map((key) => [key, sessionStorage.getItem(key)]),
      ),
      databases,
      cached,
    });
  });
}

test("native browser setup, patient corrections, audited search and lock never persist private values", async ({
  page,
  native,
}) => {
  test.setTimeout(45000);
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text() + message.location().url));
  page.on("pageerror", (error) => logs.push(error.message));
  await initialize(page, native.webUrl);
  await createPatient(page);
  await page.getByLabel("Telefone", { exact: true }).fill("11988888888");
  await page.getByLabel("Motivo da correção").fill("Telefone conferido com o paciente");
  await page.getByRole("button", { name: "Salvar correção" }).click();
  await expect(page.getByRole("status")).toContainText("Cadastro atualizado");
  await page.getByRole("link", { name: "Voltar para pacientes" }).click();
  await page.getByLabel("Buscar pacientes").fill(patientName);
  await page.getByRole("link", { name: patientName, exact: true }).click();
  expect(page.url()).not.toContain(patientName);
  await page.getByRole("button", { name: "Trancar cofre", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Destrancar cofre", exact: true })).toBeVisible();
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveCount(0);
  await page.getByLabel("Senha mestra do cofre", { exact: true }).fill("WRONG_SYNTHETIC_RECOVERY");
  await page.getByRole("button", { name: "Destrancar cofre", exact: true }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByLabel("Senha mestra do cofre", { exact: true }).fill(recovery);
  await page.getByRole("button", { name: "Destrancar cofre", exact: true }).click();
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveValue(patientName);
  await page.getByRole("button", { name: "Bloquear sessão", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Entrar no prontuário", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveCount(0);
  const stored = await browserStorage(page);
  for (const value of [patientName, patientNote, password, recovery, adminName, "52998224725"]) {
    expect(stored).not.toContain(value);
    expect(logs.join("\n") + native.logs()).not.toContain(value);
  }
});

test("native browser preserves a stale correction and removes private UI after lost authorization or offline transport", async ({
  page,
  context,
  native,
}) => {
  test.setTimeout(45000);
  await initialize(page, native.webUrl);
  await createPatient(page);
  const detail = page.url();
  const second = await context.newPage();
  await second.goto(detail);
  await second.getByLabel("Telefone", { exact: true }).fill("11777777777");
  await second.getByLabel("Motivo da correção").fill("Telefone validado na segunda aba");
  await second.getByRole("button", { name: "Salvar correção" }).click();
  await expect(second.getByRole("status")).toContainText("Cadastro atualizado");
  await page.getByLabel("Telefone", { exact: true }).fill("11666666666");
  await page.getByLabel("Motivo da correção").fill("Correção da primeira aba");
  await page.getByRole("button", { name: "Salvar correção" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue("11666666666");
  await page.getByRole("button", { name: "Recarregar cadastro" }).click();
  await expect(page.getByLabel("Telefone", { exact: true })).toHaveValue("11777777777");
  await context.setOffline(true);
  await expect(page.getByRole("heading", { name: "Sem conexão de rede" })).toBeVisible();
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveCount(0);
  await context.setOffline(false);
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveValue(patientName);
  expect(
    (
      await context.request.post(native.apiUrl + "/api/auth/sign-out", {
        headers: { Origin: native.webUrl },
        data: {},
      })
    ).status(),
  ).toBe(200);
  await page.getByLabel("Telefone", { exact: true }).fill("11444444444");
  await page.getByLabel("Motivo da correção").fill("Tentativa sintética após sessão encerrada");
  const refused = page.waitForResponse(
    (response) =>
      response.url().startsWith(native.apiUrl) && response.request().method() === "PATCH",
  );
  await page.getByRole("button", { name: "Salvar correção" }).click();
  expect((await refused).status()).toBe(401);
  await expect(
    page.getByRole("heading", { name: "Entrar no prontuário", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("Nome completo", { exact: true })).toHaveCount(0);
});

test("native patient shell and keyboard navigation reshape at phone, desktop and wide widths", async ({
  page,
  native,
}, testInfo) => {
  test.setTimeout(45000);
  await initialize(page, native.webUrl, adminName.repeat(3));
  await captureNativeViewport({
    page,
    width: 390,
    path: testInfo.outputPath("native-patients-390.png"),
  });
  await captureNativeViewport({
    page,
    width: 1440,
    path: testInfo.outputPath("native-patients-1440.png"),
  });
  await captureNativeViewport({
    page,
    width: 3440,
    path: testInfo.outputPath("native-patients-3440.png"),
  });
});
async function captureNativeViewport({
  page,
  width,
  path,
}: {
  page: Page;
  width: number;
  path: string;
}) {
  await page.setViewportSize({ width, height: 900 });
  await expect(page.getByRole("heading", { name: "Pacientes", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const coveredControls = await page.locator("header button").evaluateAll((buttons) =>
    buttons.flatMap((button) => {
      const box = button.getBoundingClientRect();
      if (!box.width || !box.height) return [];
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return hit && button.contains(hit)
        ? []
        : [
            {
              control: button.getAttribute("aria-label") ?? button.textContent,
              x: box.x,
              y: box.y,
              width: box.width,
              height: box.height,
              coveredBy: hit?.textContent,
            },
          ];
    }),
  );
  expect(coveredControls).toEqual([]);
  if (width === 390) {
    await page.getByRole("button", { name: "Abrir navegação" }).click();
    await expect(page.getByRole("dialog", { name: "Navegação" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Navegação" })).toHaveCount(0);
  }
  await page.screenshot({ path, fullPage: true });
}

test("native browser changes recovery and access secrets through real cofre controls", async ({
  page,
  native,
  playwright,
}) => {
  test.setTimeout(45000);
  const other = await playwright.request.newContext({
    extraHTTPHeaders: { Origin: native.webUrl },
  });
  try {
    await initialize(page, native.webUrl);
    await page.getByRole("link", { name: "Cofre", exact: true }).click();
    await expect(page).toHaveURL(native.webUrl + "/settings?section=vault");
    await expect(page.getByRole("heading", { name: "Configurações", exact: true })).toBeVisible();
    await page
      .getByLabel("Senha mestra atual (mínimo 12 caracteres)", { exact: true })
      .fill(recovery);
    await page
      .getByLabel("Nova senha mestra (mínimo 12 caracteres)", { exact: true })
      .fill(recovery + "NEW");
    await page.getByLabel("Confirmar nova senha mestra", { exact: true }).fill(recovery + "NEW");
    await page.getByRole("button", { name: "Trocar senha mestra", exact: true }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Senha mestra atualizada." }),
    ).toBeVisible();
    expect(
      (
        await other.post(native.apiUrl + "/api/auth/sign-in/password", {
          data: { password },
        })
      ).status(),
    ).toBe(200);
    await page.getByRole("button", { name: "Perfil", exact: true }).click();
    await page.getByLabel("Senha atual", { exact: true }).fill(password);
    await page
      .getByLabel("Nova senha (mínimo 8 caracteres)", { exact: true })
      .fill(password + "NEW");
    await page.getByLabel("Confirmar nova senha", { exact: true }).fill(password + "NEW");
    const passwordResponse = page.waitForResponse(
      (response) => response.url() === native.apiUrl + "/api/auth/change-password",
    );
    await page.getByRole("button", { name: "Alterar senha", exact: true }).click();
    const passwordResult = await passwordResponse;
    expect(passwordResult.status(), await passwordResult.text()).toBe(200);
    expect(await (await other.get(native.apiUrl + "/api/session")).json()).toMatchObject({
      authenticated: false,
      user: null,
    });
    expect(await (await page.request.get(native.apiUrl + "/api/session")).json()).toMatchObject({
      authenticated: true,
    });
    await expect(
      page.getByRole("status").filter({ hasText: "Senha do perfil alterada." }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Cofre e segurança", exact: true }).click();
    await expect(page.getByText("Senha do perfil alterada.", { exact: true })).toBeHidden();
    let delayVaultStatus = true;
    await page.route(native.apiUrl + "/api/vault/status", async (route) => {
      if (delayVaultStatus) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      await route.continue();
    });
    let delaySessionAfterUnlock = false;
    await page.route(native.apiUrl + "/api/session", async (route) => {
      if (delaySessionAfterUnlock) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }
      await route.continue();
    });
    await page.getByRole("button", { name: "Trancar cofre", exact: true }).click();
    await page.getByLabel("Senha mestra do cofre", { exact: true }).fill(recovery + "NEW");
    delayVaultStatus = false;
    delaySessionAfterUnlock = true;
    await page.getByRole("button", { name: "Destrancar cofre", exact: true }).click();
    await expect(page).toHaveURL(/\/settings(?:\?|$)/u);
    await expect(page.getByRole("heading", { name: "Configurações", exact: true })).toBeVisible();
    delaySessionAfterUnlock = false;
    await page.unroute(native.apiUrl + "/api/vault/status");
    await page.unroute(native.apiUrl + "/api/session");
    await page.keyboard.press("Control+l");
    await expect(page).toHaveURL(native.webUrl + "/login");
    await page.getByLabel("Senha do perfil", { exact: true }).fill(password + "NEW");
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Painel do dia", exact: true })).toBeVisible();
    const stored = await browserStorage(page);
    expect(stored).not.toContain(recovery);
    expect(stored).not.toContain(password);
    expect(native.logs()).not.toContain(recovery);
    expect(native.logs()).not.toContain(password);
  } finally {
    await other.dispose();
  }
});
