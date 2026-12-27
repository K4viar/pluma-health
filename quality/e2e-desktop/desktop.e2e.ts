import { _electron as electron, expect, test } from "@playwright/test";
import type { ElectronApplication, Page } from "@playwright/test";
import { Database } from "bun:sqlite";
import { once } from "node:events";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { Schema } from "effect";
import { NativeServerReadySchema } from "@pluma/contracts/native-auth";
import {
  serverWebSocketMessageSchema,
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
} from "@pluma/contracts/ws";
import {
  createPatientAndOpen,
  openMainNavigation,
  setupFirstAdmin,
  signInAsAdmin,
  vaultMasterPassphrase,
} from "../e2e/helpers";
import { configureSyntheticProfessional } from "../fixtures/document-review";

const root = resolve(import.meta.dir, "../..");
const desktop = join(root, "apps/desktop");
const patientName = "Paciente Sintético Desktop";
const packaged = process.env["PLUMA_DESKTOP_EXECUTABLE"];
const exitEvent = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literals(["native-server.exited", "medcalc-native.exited"]),
    pid: Schema.Int.check(Schema.isGreaterThan(0)),
    code: Schema.NullOr(Schema.Int),
    signal: Schema.NullOr(Schema.String),
  }),
);

function observeLifecycle(app: ElectronApplication) {
  const ready = Promise.withResolvers<typeof NativeServerReadySchema.Type>();
  const exits: (typeof exitEvent.Type)[] = [];
  const child = app.process();
  const lines = createInterface({ input: child.stdout! });
  lines.on("line", (line) => {
    const started = Schema.decodeUnknownResult(Schema.fromJsonString(NativeServerReadySchema))(
      line,
    );
    if (started._tag === "Success") ready.resolve(started.success);
    const stopped = Schema.decodeUnknownResult(exitEvent)(line);
    if (stopped._tag === "Success") exits.push(stopped.success);
  });
  return { ready: ready.promise, exits, child, drained: once(lines, "close") };
}

async function openEvents(page: Page, origin: string) {
  const credentials = {
    email: "desktop-events@example.invalid",
    password: "Synthetic desktop event client password",
  };
  const created = await page.request.post(origin + "/api/users", {
    headers: { Origin: origin },
    data: { ...credentials, name: "Cliente de Eventos Sintético", role: "viewer" },
  });
  expect(created.status()).toBe(201);
  const authHeaders = { Origin: origin, "Content-Type": "application/json" };
  const login = await fetch(origin + "/api/auth/sign-in/password", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify(credentials),
  });
  expect(login.ok).toBe(true);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const ticketResponse = await fetch(origin + webSocketTicketPath, {
    method: "POST",
    headers: { ...authHeaders, Cookie: cookie },
    body: JSON.stringify({ purpose: "events" }),
  });
  expect(ticketResponse.status).toBe(201);
  const { ticket } = Schema.decodeUnknownSync(webSocketTicketSchema)(await ticketResponse.json());
  const options: Bun.WebSocketOptions = {
    protocols: [webSocketTicketProtocol + ticket],
    headers: { Cookie: cookie, Origin: origin },
  };
  const socket: unknown = Reflect.construct(WebSocket, [
    origin.replace(/^http/u, "ws") + "/ws",
    options,
  ]);
  if (!(socket instanceof WebSocket)) throw new Error("Expected Bun WebSocket");
  const connected = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  socket.addEventListener("open", () =>
    socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 })),
  );
  socket.addEventListener("message", ({ data }) => {
    const message = Schema.decodeUnknownSync(Schema.fromJsonString(serverWebSocketMessageSchema))(
      data,
    );
    if (message.type === "session.status" && message.session.authenticated) connected.resolve();
  });
  socket.addEventListener("close", ({ code, reason }) => {
    closed.resolve({ code, reason });
    connected.reject(new Error(`External socket closed before authentication (${code})`));
  });
  return { socket, connected: connected.promise, closed: closed.promise };
}

async function expectIsolatedWindow(app: ElectronApplication, page: Page, origin: string) {
  expect(new URL(page.url()).origin).toBe(origin);
  const window = await app.browserWindow(page);
  expect(
    await window.evaluate(({ webContents }) => {
      const prefs = webContents.getLastWebPreferences();
      return {
        nodeIntegration: prefs.nodeIntegration,
        contextIsolation: prefs.contextIsolation,
        sandbox: prefs.sandbox,
        webSecurity: prefs.webSecurity,
      };
    }),
  ).toEqual({
    nodeIntegration: false,
    contextIsolation: true,
    sandbox: true,
    webSecurity: true,
  });
  if (packaged) {
    expect(
      await window.evaluate(({ webContents }) => {
        webContents.openDevTools();
        return webContents.devToolsWebContents === null;
      }),
    ).toBe(true);
  }
  expect(await window.evaluate((win) => [win.isMenuBarVisible(), win.isMenuBarAutoHide()])).toEqual(
    [false, false],
  );
  expect(await page.evaluate(() => [typeof globalThis.require, typeof globalThis.process])).toEqual(
    ["undefined", "undefined"],
  );
}

async function checkNavigation(app: ElectronApplication, page: Page, origin: string, file: string) {
  const original = page.url();
  const external = new URL(origin);
  external.port = "1";
  const localFile = pathToFileURL(file).href;
  const targetWindow = await app.browserWindow(page);
  const blocked = await targetWindow.evaluate(({ webContents }, url) => {
    return new Promise<boolean>((finish) => {
      webContents.once("will-navigate", (event: { defaultPrevented: boolean }) =>
        finish(event.defaultPrevented),
      );
      void webContents.executeJavaScript(`location.assign(${JSON.stringify(url)})`);
    });
  }, external.href);
  expect(blocked).toBe(true);
  await page.evaluate((url) => location.assign(url), localFile);
  expect(
    await page.evaluate(
      (targets) => targets.map((url) => window.open(url) === null),
      [external.href, localFile, new URL("/settings", origin).href],
    ),
  ).toEqual([true, true, true]);
  expect(await targetWindow.evaluate(({ webContents }) => webContents.getURL())).toBe(original);

  const redirect = new URL("/synthetic-desktop-redirect", origin).href;
  await page.route(redirect, (route) =>
    route.fulfill({ status: 302, headers: { Location: external.href } }),
  );
  const redirectBlocked = await targetWindow.evaluate(({ webContents }, url) => {
    return new Promise<boolean>((finish) => {
      webContents.once("will-redirect", (event: { defaultPrevented: boolean }) =>
        finish(event.defaultPrevented),
      );
      void webContents.executeJavaScript(`location.assign(${JSON.stringify(url)})`);
    });
  }, redirect);
  expect(redirectBlocked).toBe(true);
  await page.unroute(redirect);
}

async function evaluateCage(app: ElectronApplication, page: Page, origin: string, file: string) {
  await openMainNavigation(page, "MedCalc");
  await page.getByRole("searchbox", { name: "Buscar calculadoras" }).fill("CAGE");
  await page.getByRole("link", { name: "CAGE", exact: true }).click();
  const answers = page.getByRole("button", { name: "Sim", exact: true });
  await expect(answers).toHaveCount(4);
  await answers.nth(0).click();
  await answers.nth(1).click();
  await answers.nth(2).click();
  await answers.nth(3).click();
  const [response] = await Promise.all([
    page.waitForResponse(
      (result) => result.url() === origin + "/api/medcalc/calculators/cage/evaluate",
    ),
    page.getByRole("button", { name: "Confirmar respostas", exact: true }).click(),
  ]);
  expect(response.ok()).toBe(true);
  expect(await response.json()).toMatchObject({
    ok: true,
    calculatorId: "cage",
    engineRuntime: "lean-native",
  });
  await expect(page.getByRole("status", { name: "CAGE", exact: true })).toContainText(
    /4\s*pontos/u,
  );
  const config = Schema.Struct({ evidenceDocument: Schema.String });
  const configResponse = await page.request.get(origin + "/lean-engine/app.json");
  expect(configResponse.ok()).toBe(true);
  const { evidenceDocument } = Schema.decodeUnknownSync(config)(await configResponse.json());
  const evidencePath = "/lean-engine/" + evidenceDocument;
  const [popup] = await Promise.all([
    app.waitForEvent("window"),
    page.evaluate((url) => {
      window.open(url);
    }, evidencePath),
  ]);
  await popup.waitForURL(origin + evidencePath);
  await expect(popup.locator("body")).toContainText("CAGE");
  await expectIsolatedWindow(app, popup, origin);
  await checkNavigation(app, popup, origin, file);
  await popup.close();
}

async function openEncounterAndPrint(
  app: ElectronApplication,
  page: Page,
  origin: string,
  file: string,
) {
  await page.goto(origin);
  await configureSyntheticProfessional(async (path, method, body) => {
    const response = await page.request.fetch(origin + path, {
      method,
      headers: { Origin: origin },
      ...(body !== undefined && { data: body }),
    });
    return new Response(await response.text(), { status: response.status() });
  });
  await createPatientAndOpen(page, { name: patientName, cpf: "529.982.247-25", sex: "male" });
  await page.getByRole("tab", { name: "Consulta", exact: true }).click();
  const [started] = await Promise.all([
    page.waitForResponse((response) => response.url() === origin + "/api/consultations/start"),
    page.getByRole("button", { name: "Iniciar atendimento", exact: true }).click(),
  ]);
  expect(started.status()).toBe(201);
  await expect(
    page.getByTestId("clinical-editor-yjs").locator("[contenteditable=true]"),
  ).toBeEditable();

  await page.getByRole("tab", { name: "Exames", exact: true }).click();
  await page.getByRole("button", { name: "Check-up" }).click();
  await page.getByLabel("Indicação clínica").fill("Solicitação sintética para teste.");
  const outsideReason = page.getByLabel("Motivo da emissão fora de atendimento");
  if (await outsideReason.isVisible()) await outsideReason.fill("Emissão sintética para teste.");
  await page
    .getByRole("combobox", { name: "Destino do documento", exact: true })
    .selectOption("paper");
  await page
    .getByRole("checkbox", { name: /Conferi o documento oficial com foto e o CPF deste paciente/u })
    .check();
  await page
    .getByRole("checkbox", { name: /Revisei o texto e incluí apenas os dados necessários/u })
    .check();
  await page.getByRole("button", { name: "Revisar solicitação" }).click();
  const review = page.getByRole("dialog", { name: "Revisar e emitir solicitação" });
  await review.getByRole("button", { name: "Confirmar emissão", exact: true }).click();
  await expect(review).toBeHidden();
  const [print] = await Promise.all([
    app.waitForEvent("window"),
    page.getByRole("link", { name: "Abrir documento e opções de entrega" }).first().click(),
  ]);
  await print.waitForURL("**/print/exam-requests/*");
  await expect(
    print.getByRole("heading", { name: "Solicitação de exames", exact: true }),
  ).toBeVisible();
  const document = print.getByText("Paciente: " + patientName, { exact: false });
  await expect(document).toBeVisible();
  await expect(document).toContainText("CPF: 52998224725");
  await expect(document).toContainText("Solicitação sintética para teste.");
  await expect(print.getByText(/Documento em papel sem assinatura digital/u)).toBeVisible();
  await expect(
    print.getByRole("button", { name: "Imprimir cópia em papel (sem validade digital)" }),
  ).toBeEnabled();
  await expectIsolatedWindow(app, print, origin);
  await checkNavigation(app, print, origin, file);
  await print.close();
}

function expectCleanVault(vault: string) {
  const walBytes = statSync(vault + "-wal", { throwIfNoEntry: false })?.size ?? 0;
  expect(walBytes, "Committed WAL must be checkpointed before reopening").toBe(0);
  using db = new Database(vault, { create: false });
  db.exec("PRAGMA query_only=ON");
  expect(db.query("PRAGMA integrity_check").values()).toEqual([["ok"]]);
}

test("Electron serves its clinical workspace and stops its whole host when the main window closes", async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "pluma-desktop-e2e-")));
  const vault = join(directory, "clinical.plumavault");
  const userData = join(directory, "profile");
  const localFile = join(directory, "local.html");
  writeFileSync(localFile, "<p>Synthetic local document</p>");
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PLUMA_|ELECTRON_RUN_AS_NODE$|MEDCALC_LEAN_)/iu.test(key))
      env[key] = value;
  }
  env["PLUMA_DISABLE_OS_KEYRING"] = "1";
  env["PLUMA_TELEMETRY_ENABLED"] = "false";
  delete env["PLUMA_POSTHOG_TOKEN"];
  delete env["PLUMA_TELEMETRY_RELAY_URL"];
  delete env["PLUMA_OTLP_ENDPOINT"];
  env["MEDCALC_LEAN_POOL_SIZE"] = "1";
  env["PLUMA_DEV_DATA_DIR"] = join(directory, "resources");
  const executablePath = resolve(
    packaged ?? String(createRequire(join(desktop, "package.json"))("electron")),
  );
  const args = [
    ...(!packaged ? [desktop] : []),
    `--user-data-dir=${userData}`,
    `--vault=${vault}`,
    "--port=0",
  ];
  const app = await electron
    .launch({ executablePath, args, cwd: root, env, chromiumSandbox: true })
    .catch((error: unknown) => {
      rmSync(directory, { recursive: true, force: true });
      throw error;
    });
  let events: Awaited<ReturnType<typeof openEvents>> | undefined;
  try {
    const lifecycle = observeLifecycle(app);
    const page = await app.firstWindow();
    const { origin, port } = await lifecycle.ready;
    expect(new URL(origin).port).toBe(String(port));
    await expectIsolatedWindow(app, page, origin);
    expect(await app.evaluate(({ app: host }) => host.getPath("userData"))).toBe(userData);
    expect(await app.evaluate(({ app: host }) => host.isPackaged)).toBe(Boolean(packaged));
    expect(await app.evaluate(({ app: host }) => host.commandLine.hasSwitch("no-sandbox"))).toBe(
      false,
    );
    await expect(page).toHaveTitle("Pluma Health");
    expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(true);
    // DESK-13 baseline: per-process RSS snapshot in the test log. No budget
    // is asserted until a measured baseline exists on the Windows runner.
    const appMetrics = await app.evaluate(({ app: host }) =>
      host.getAppMetrics().map((metric) => ({
        type: metric.type,
        pid: metric.pid,
        workingSetSizeKB: metric.memory.workingSetSize,
        privateBytesKB: metric.memory.privateBytes ?? null,
      })),
    );
    expect(appMetrics.length).toBeGreaterThan(0);
    console.log(`pluma-app-metrics ${JSON.stringify(appMetrics)}`);
    await expect(page.getByRole("heading", { name: "Configurar cofre local" })).toBeVisible();
    expect(
      await page.evaluate(async () => {
        const bridge = Reflect.get(window, "plumaDesktop");
        return { desktop: bridge?.isDesktopHost, origin: (await bridge?.getHostInfo())?.origin };
      }),
    ).toEqual({ desktop: true, origin });
    expect(
      await page.evaluate(
        async () => (await navigator.permissions.query({ name: "microphone" })).state,
      ),
    ).toBe("granted");
    page.context().setDefaultNavigationTimeout(10_000);
    await setupFirstAdmin(page, { origin, axeLegacyMode: true });
    await signInAsAdmin(page, origin);
    await page.getByTestId("header-status-dot").click();
    await expect(page.getByText("Conexão em tempo real")).toBeVisible();
    await expect(page.getByText("Conectado", { exact: true })).toBeVisible();

    async function checkGuide(section: string, name: string, path: string, heading: string) {
      await page.goto(origin + "/settings?section=" + section);
      const [guide] = await Promise.all([
        app.waitForEvent("window", { timeout: 8000 }),
        page.getByRole("link", { name }).click(),
      ]);
      await expect(guide).toHaveURL(origin + path);
      await expect(guide.locator("body")).toContainText(heading);
      await expectIsolatedWindow(app, guide, origin);
      await guide.close();
    }
    await checkGuide(
      "access",
      "Guia de acesso remoto",
      "/docs/access-local.md",
      "Acesso privado pelo Tailscale Serve",
    );
    await checkGuide(
      "general",
      "Segurança e lacunas de conformidade",
      "/docs/security-compliance.md",
      "Segurança e escopo do Pluma Health",
    );

    await page.goto(origin + "/settings?section=telemetry");
    await page.getByText("Detalhes técnicos desta sessão", { exact: true }).click();
    await expect(page.getByRole("heading", { name: "Histórico local (30 dias)" })).toBeVisible();
    const usage = page.getByRole("checkbox", { name: /Estatísticas de utilização/ });
    await expect(usage).not.toBeChecked();
    await usage.click();
    await expect(usage).toBeChecked();
    await page.getByRole("button", { name: "Desativar compartilhamento externo" }).click();
    await expect(usage).not.toBeChecked();

    if (packaged) {
      await page.goto(origin + "/settings?section=resources&resource=ocr");
      const list = page.getByRole("navigation", { name: "Funções clínicas locais" });
      await expect(list.getByRole("button")).toHaveCount(5);
      const detail = page.getByRole("region", { name: "Leitura de laudos" });
      await expect(detail.getByText("Disponível para instalar", { exact: true })).toBeVisible();
      await expect(detail.getByRole("button", { name: /Instalar/u })).toBeEnabled();
      await page.getByText("Local de instalação", { exact: true }).click();
      await page.getByLabel("Pasta dos recursos").fill(join(directory, "OneDrive", "Pluma Health"));
      await page.getByRole("button", { name: "Salvar pasta" }).click();
      await expect(page.getByRole("alert")).toContainText("fora do OneDrive");
    }

    await evaluateCage(app, page, origin, localFile);
    await openEncounterAndPrint(app, page, origin, localFile);

    const secondVault = join(directory, "second.plumavault");
    const second = Bun.spawn(
      [
        executablePath,
        ...args.map((arg) => (arg.startsWith("--vault=") ? "--vault=" + secondVault : arg)),
      ],
      { cwd: root, env, stdin: "ignore", stdout: "pipe", stderr: "inherit", timeout: 15_000 },
    );
    const [secondCode, secondOutput] = await Promise.all([
      second.exited,
      new Response(second.stdout).text(),
    ]);
    expect(secondCode).toBe(0);
    expect(secondOutput).not.toContain("native-server.ready");
    expect(existsSync(secondVault)).toBe(false);
    expect((await page.request.get(origin + "/healthz")).ok()).toBe(true);

    events = await openEvents(page, origin);
    await events.connected;
    await checkNavigation(app, page, origin, localFile);
    expect(app.windows()).toHaveLength(1);
    await app.evaluate(({ dialog }) => {
      type RecordedPrompt = {
        title?: string;
        message?: string;
        detail?: string;
        buttons?: string[];
      };
      const prompts: RecordedPrompt[] = [];
      let nextResponse = 0;
      Reflect.set(globalThis, "plumaClosePromptState", {
        prompts,
        setNextResponse: (value: number) => {
          nextResponse = value;
        },
      });
      dialog.showMessageBox = (arg0: unknown, arg1?: unknown) => {
        const value = arg1 ?? arg0;
        if (typeof value === "object" && value !== null) {
          const title: unknown = Reflect.get(value, "title");
          const message: unknown = Reflect.get(value, "message");
          const detail: unknown = Reflect.get(value, "detail");
          const buttons: unknown = Reflect.get(value, "buttons");
          prompts.push({
            ...(typeof title === "string" ? { title } : {}),
            ...(typeof message === "string" ? { message } : {}),
            ...(typeof detail === "string" ? { detail } : {}),
            ...(Array.isArray(buttons) && buttons.every((item) => typeof item === "string")
              ? { buttons: [...buttons] }
              : {}),
          });
        } else {
          prompts.push({});
        }
        return Promise.resolve({ response: nextResponse, checkboxChecked: false });
      };
    });

    // First close attempt with an active second session must warn and stay open on Cancel.
    await (
      await app.browserWindow(page)
    ).evaluate((window) => {
      window.close();
    });
    const readPrompts = () =>
      app.evaluate(() => {
        const state: unknown = Reflect.get(globalThis, "plumaClosePromptState");
        if (typeof state !== "object" || state === null) return [];
        const prompts: unknown = Reflect.get(state, "prompts");
        return Array.isArray(prompts) ? prompts : [];
      });
    await expect.poll(async () => (await readPrompts()).length).toBe(1);
    const [recordedPrompt]: unknown[] = await readPrompts();
    expect(recordedPrompt).toMatchObject({
      title: "Encerrar servidor local?",
      buttons: ["Cancelar", "Encerrar servidor e desconectar"],
    });
    const detail: unknown =
      typeof recordedPrompt === "object" && recordedPrompt !== null
        ? Reflect.get(recordedPrompt, "detail")
        : "";
    expect(typeof detail === "string" ? detail : "").toContain("2 sessões ativas");
    expect(app.windows()).toHaveLength(1);
    expect((await page.request.get(origin + "/healthz")).ok()).toBe(true);

    // Confirming shutdown closes the host and disconnects active WebSocket clients cleanly.
    await app.evaluate(() => {
      const state: unknown = Reflect.get(globalThis, "plumaClosePromptState");
      if (typeof state !== "object" || state === null) return;
      const setNext: unknown = Reflect.get(state, "setNextResponse");
      if (typeof setNext === "function") setNext(1);
    });
    const [closed] = await Promise.all([
      events.closed,
      app.waitForEvent("close"),
      lifecycle.drained,
      (await app.browserWindow(page)).evaluate((window) => {
        window.close();
      }),
    ]);
    expect(closed).toEqual({ code: 1001, reason: "Servidor encerrando" });
    expect(lifecycle.child.exitCode).toBe(0);
    const servers = lifecycle.exits.filter(({ type }) => type === "native-server.exited");
    const leanWorkers = lifecycle.exits.filter(({ type }) => type === "medcalc-native.exited");
    expect(servers).toHaveLength(1);
    expect(leanWorkers).toHaveLength(1);
    for (const worker of [...servers, ...leanWorkers]) {
      expect(worker).toMatchObject({ code: 0, signal: null });
      expect(() => process.kill(worker.pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
    await expect(fetch(origin + "/healthz")).rejects.toThrow();
    expectCleanVault(vault);

    const reopenedArgs = args.map((arg) =>
      arg.startsWith("--user-data-dir=") ? "--user-data-dir=" + join(directory, "reopen") : arg,
    );
    const reopened = await electron.launch({
      executablePath,
      args: reopenedArgs,
      cwd: root,
      env,
      chromiumSandbox: true,
    });
    try {
      const reopenedPage = await reopened.firstWindow();
      const reopenedOrigin = new URL(reopenedPage.url()).origin;
      await reopenedPage
        .getByLabel("Senha mestra do cofre", { exact: true })
        .fill(vaultMasterPassphrase);
      const [unlocked] = await Promise.all([
        reopenedPage.waitForResponse(reopenedOrigin + "/api/vault/unlock"),
        reopenedPage.getByRole("button", { name: "Destrancar cofre", exact: true }).click(),
      ]);
      expect(unlocked.ok()).toBe(true);
      await signInAsAdmin(reopenedPage, reopenedOrigin);
      await openMainNavigation(reopenedPage, "Pacientes");
      await expect(reopenedPage.getByText(patientName, { exact: true })).toBeVisible();
    } finally {
      await reopened.close();
    }
  } finally {
    events?.socket.close();
    await app.close().catch(() => undefined);
    rmSync(directory, { recursive: true, force: true });
  }
});
