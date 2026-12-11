import { registerDeviceExecution } from "./device-execution";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  shell,
  type DownloadItem,
  type Event,
  type WebContents,
  type MenuItemConstructorOptions,
  type MessageBoxOptions,
} from "electron";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import { mkdirSync, mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { localDataHome } from "@medsuite/shared/local-storage";
import { cleanLocalData, cleanupTargets, selectProfile } from "./data-cleanup";
import {
  isAllowedSameOriginNavigation,
  isAllowedSameOriginPopup,
  isExternalHttpsUrl,
  resolveDesktopConfig,
} from "./config";
import { DesktopServerManager } from "./server-manager";
import { downloadVerifiedInstaller, vidaasConnectInstaller } from "./vidaas-connect";
import {
  clampWindowStateToDisplays,
  minimumWindowSize,
  readWindowState,
  writeWindowState,
} from "./window-state";

let remoteExecution: ReturnType<typeof registerDeviceExecution> | undefined;
let mainWindow: BrowserWindow | null = null;
let serverManager: DesktopServerManager | null = null;
let serverOrigin = "";
let isQuitting = false;
let relaunchRequested = false;
let stopPromise: Promise<void> | null = null;
let stopCompleted = false;

const ALLOWED_PERMISSIONS = new Set(["media", "audioCapture", "display-capture"]);
const sandboxedRenderer = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
};

function restrictNavigation({ webContents }: BrowserWindow, trustedOrigin: string): void {
  webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedSameOriginPopup(url, trustedOrigin))
      return {
        action: "allow",
        overrideBrowserWindowOptions: { webPreferences: sandboxedRenderer },
      };
    if (isExternalHttpsUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  webContents.on("did-create-window", (popup) => restrictNavigation(popup, trustedOrigin));
  webContents.on("will-navigate", (event) => {
    if (isAllowedSameOriginNavigation(event.url, trustedOrigin)) return;
    event.preventDefault();
    if (isExternalHttpsUrl(event.url)) void shell.openExternal(event.url);
  });
  webContents.on("will-redirect", (event) => {
    if (event.isMainFrame && !isAllowedSameOriginNavigation(event.url, trustedOrigin))
      event.preventDefault();
  });
}

function resolveDevWebUrl(): string | undefined {
  const devWebUrl = process.env["PEP_LOCAL_DEV_WEB_URL"]?.trim();
  if (app.isPackaged || !devWebUrl) return undefined;
  const parsed = new URL(devWebUrl);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("PEP_LOCAL_DEV_WEB_URL inválido.");
  }
  return parsed.href;
}

function buildApplicationMenu(origin: string): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "Pluma Health",
      submenu: [
        {
          label: "Servidor local",
          submenu: [
            { label: `Servidor: ${origin}`, enabled: false },
            {
              label: "Copiar endereço do servidor",
              click: () => clipboard.writeText(origin),
            },
            { type: "separator" },
            { label: "Recarregar", role: "reload" },
            { label: "Forçar recarregamento", role: "forceReload" },
          ],
        },
        ...(remoteExecution
          ? [{ label: "Desativar execução de IA local", click: () => remoteExecution?.revoke() }]
          : []),
        { type: "separator" },
        {
          label: "Remover dados locais antes de desinstalar…",
          enabled: app.isPackaged && !app.commandLine.hasSwitch("user-data-dir"),
          click: () => {
            app.relaunch({ args: ["--pluma-uninstall-cleanup"] });
            app.quit();
          },
        },
        { type: "separator" },
        {
          label: "Sair",
          accelerator: "CmdOrCtrl+Q",
          click: () => app.quit(),
        },
      ],
    },
    {
      label: "Editar",
      submenu: [
        { label: "Desfazer", role: "undo" },
        { label: "Refazer", role: "redo" },
        { type: "separator" },
        { label: "Recortar", role: "cut" },
        { label: "Copiar", role: "copy" },
        { label: "Colar", role: "paste" },
        { label: "Selecionar tudo", role: "selectAll" },
      ],
    },
    {
      label: "Visualizar",
      submenu: [
        { label: "Tamanho real", role: "resetZoom" },
        { label: "Aumentar zoom", role: "zoomIn" },
        { label: "Reduzir zoom", role: "zoomOut" },
        { type: "separator" },
        { label: "Tela cheia", role: "togglefullscreen" },
        ...(!app.isPackaged
          ? [
              {
                label: "Ferramentas de desenvolvedor",
                role: "toggleDevTools" as const,
              },
            ]
          : []),
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

async function stopEmbeddedServer(): Promise<void> {
  if (stopCompleted) return;
  stopPromise ??= (async () => {
    try {
      await remoteExecution?.stop();
      await serverManager?.stop();
    } finally {
      stopCompleted = true;
    }
  })();
  await stopPromise;
}

function extractCliArgs(): string[] {
  const raw = process.argv.slice(process.defaultApp ? 2 : 1);
  const knownValueOptions = new Set([
    "--vault",
    "--remote-url",
    "--host",
    "--port",
    "--public-url",
    "--tailscale-serve-port",
    "--web-origin",
    "--checkpoint",
    "--snapshot-directory",
    "--nemotron-directory",
    "--local-ai-directory",
  ]);
  const filtered: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const arg = raw[index];
    if (!arg) continue;
    const eqIndex = arg.indexOf("=");
    const optionName = eqIndex >= 0 ? arg.slice(0, eqIndex) : arg;
    if (knownValueOptions.has(optionName)) {
      filtered.push(arg);
      if (eqIndex < 0 && index + 1 < raw.length) {
        const value = raw[index + 1];
        if (value !== undefined) {
          filtered.push(value);
          index += 1;
        }
      }
    }
  }
  return filtered;
}

function configureContextMenu(window: BrowserWindow): void {
  const { webContents } = window;
  const { session } = webContents;
  if (process.platform !== "darwin") {
    try {
      session.setSpellCheckerLanguages(["pt-BR", "en-US"]);
    } catch (error) {
      process.stderr.write(`Pluma Health: ${String(error)}\n`);
    }
  }

  webContents.on("context-menu", (_event, params) => {
    const { dictionarySuggestions, editFlags, isEditable, misspelledWord, selectionText } = params;
    const items: MenuItemConstructorOptions[] = dictionarySuggestions.map((suggestion) => ({
      label: suggestion,
      click: () => webContents.replaceMisspelling(suggestion),
    }));
    if (misspelledWord) {
      items.push({
        label: "Adicionar ao dicionário",
        click: () => session.addWordToSpellCheckerDictionary(misspelledWord),
      });
    }
    if (isEditable || selectionText) {
      if (items.length) items.push({ type: "separator" });
      items.push(
        { label: "Recortar", role: "cut", enabled: editFlags.canCut },
        { label: "Copiar", role: "copy", enabled: editFlags.canCopy },
        { label: "Colar", role: "paste", enabled: editFlags.canPaste },
        {
          label: "Selecionar tudo",
          role: "selectAll",
          enabled: editFlags.canSelectAll,
        },
      );
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  });
}

function loadMainWindow(window: BrowserWindow, targetUrl: string, trustedOrigin: string): void {
  const load = (url: string) => void window.loadURL(url).catch(() => undefined);
  let showingFailure = false;
  window.webContents.on(
    "did-fail-load",
    async (_event, errorCode, _description, failedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || showingFailure || isQuitting) return;

      const options: MessageBoxOptions = {
        type: "error",
        title: "Falha ao carregar o Pluma Health",
        message: "Não foi possível carregar o Pluma Health.",
        buttons: ["Tentar novamente", "Fechar"],
        defaultId: 0,
        cancelId: 1,
      };
      showingFailure = true;
      try {
        const { response } = await (window.isVisible()
          ? dialog.showMessageBox(window, options)
          : dialog.showMessageBox(options));
        if (window.isDestroyed() || isQuitting) return;
        if (response === 0) {
          load(isAllowedSameOriginNavigation(failedUrl, trustedOrigin) ? failedUrl : targetUrl);
        } else {
          window.close();
        }
      } finally {
        showingFailure = false;
      }
    },
  );
  load(targetUrl);
}

function createMainWindow(
  targetUrl: string,
  userData: string,
  remote = false,
  localAiDirectory?: string,
  nemotronDirectory?: string,
): BrowserWindow {
  const trustedOrigin = new URL(targetUrl).origin;
  const statePath = join(userData, "window-state.json");
  const primary = screen.getPrimaryDisplay();
  const displays = [primary, ...screen.getAllDisplays().filter(({ id }) => id !== primary.id)];
  const { isMaximized, ...bounds } = clampWindowStateToDisplays(
    readWindowState(statePath),
    displays,
  );
  const window = new BrowserWindow({
    ...bounds,
    minWidth: Math.min(minimumWindowSize.width, bounds.width),
    minHeight: Math.min(minimumWindowSize.height, bounds.height),
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f1a15" : "#f6f3ea",
    title: "Pluma Health",
    webPreferences: {
      ...sandboxedRenderer,
      ...(remote
        ? {
            preload: join(app.getAppPath(), "dist", "preload.js"),
            additionalArguments: ["--pluma-remote-execution"],
            partition:
              "persist:pluma-remote-" + createHash("sha256").update(trustedOrigin).digest("hex"),
          }
        : { preload: join(app.getAppPath(), "dist", "preload.js") }),
    },
  });

  window.webContents.session.setPermissionRequestHandler(
    (_webContents, permission, callback, details) => {
      callback(
        ALLOWED_PERMISSIONS.has(permission) &&
          isAllowedSameOriginNavigation(details.requestingUrl, trustedOrigin),
      );
    },
  );

  window.webContents.session.setPermissionCheckHandler(
    (_webContents, permission, requestingOrigin) =>
      ALLOWED_PERMISSIONS.has(permission) &&
      isAllowedSameOriginNavigation(requestingOrigin, trustedOrigin),
  );

  const session = window.webContents.session;
  const onDownload = (_event: Event, item: DownloadItem, contents: WebContents) => {
    if (
      contents !== window.webContents ||
      !isAllowedSameOriginNavigation(item.getURL(), trustedOrigin)
    )
      return;
    const filename = basename(item.getFilename());
    if (filename) item.setSaveDialogOptions({ title: `Salvar ${filename}` });
  };
  session.on("will-download", onDownload);
  window.once("closed", () => session.off("will-download", onDownload));

  restrictNavigation(window, trustedOrigin);

  configureContextMenu(window);

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const saveBounds = () => {
    clearTimeout(saveTimer);
    if (!window.isVisible() && !window.isMinimized()) return;
    try {
      writeWindowState(statePath, {
        ...window.getNormalBounds(),
        isMaximized: window.isMaximized(),
      });
    } catch (error) {
      process.stderr.write(`Pluma Health: ${String(error)}\n`);
    }
  };
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveBounds, 250);
  };
  window.on("resize", scheduleSave);
  window.on("move", scheduleSave);
  window.on("maximize", scheduleSave);
  window.on("unmaximize", scheduleSave);
  window.on("close", saveBounds);

  window.once("ready-to-show", () => {
    if (isMaximized) window.maximize();
    window.show();
  });

  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      app.quit();
    }
  });

  if (remote)
    remoteExecution = registerDeviceExecution(window, trustedOrigin, {
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      repoRoot: resolve(app.getAppPath(), "../.."),
      userData,
      ...(localAiDirectory && { localAiDirectory }),
      ...(nemotronDirectory && { nemotronDirectory }),
    });
  loadMainWindow(window, targetUrl, trustedOrigin);
  return window;
}

async function bootstrap(): Promise<void> {
  const devWebUrl = resolveDevWebUrl();
  const userData = app.getPath("userData");
  const configPath = join(userData, "desktop-config.json");
  const baseConfig = resolveDesktopConfig({
    args: extractCliArgs(),
    configPath,
  });
  if (baseConfig.remoteUrl) {
    serverOrigin = baseConfig.remoteUrl;
    mainWindow = createMainWindow(
      serverOrigin,
      userData,
      true,
      baseConfig.localAiDirectory,
      baseConfig.nemotronDirectory,
    );
    Menu.setApplicationMenu(buildApplicationMenu(serverOrigin));
    return;
  }
  const config = {
    ...baseConfig,
    ...(devWebUrl &&
      baseConfig.webOrigin === undefined && {
        webOrigin: new URL(devWebUrl).origin,
      }),
    ...(process.platform === "win32" &&
      baseConfig.vaultPath === undefined && {
        vaultPath: join(userData, "clinic.pepvault"),
      }),
  };

  const manager = new DesktopServerManager({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot: resolve(app.getAppPath(), "../.."),
    config,
    env: { ...process.env, MEDSUITE_DESKTOP_USER_DATA: userData },
    onUnexpectedExit: ({ code, signal }) => {
      if (isQuitting) return;
      isQuitting = true;
      stopCompleted = true;
      dialog.showErrorBox(
        "Servidor encerrado inesperadamente",
        `O servidor local do Pluma Health encerrou inesperadamente (código ${String(code ?? signal)}). O aplicativo será fechado.`,
      );
      app.quit();
    },
  });
  serverManager = manager;

  const ready = await manager.start();
  serverOrigin = ready.origin;

  ipcMain.handle("medsuite:get-host-info", () => ({
    origin: serverOrigin,
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
  }));

  let vidaasDownloadActive = false;
  ipcMain.handle("medsuite:download-vidaas-connect", async (event) => {
    const window = mainWindow;
    if (
      process.platform !== "win32" ||
      !window ||
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      !isAllowedSameOriginNavigation(
        event.senderFrame.url,
        new URL(devWebUrl ?? serverOrigin).origin,
      ) ||
      vidaasDownloadActive
    )
      throw new Error("Download disponível somente no Pluma Desktop local para Windows.");
    vidaasDownloadActive = true;
    try {
      const result = await dialog.showSaveDialog(window, {
        title: "Baixar instalador oficial VIDaaS Connect (sem assinatura Authenticode)",
        defaultPath: join(app.getPath("downloads"), vidaasConnectInstaller.filename),
        filters: [{ name: "Instalador Windows", extensions: ["exe"] }],
      });
      if (result.canceled || !result.filePath) return "cancelled";
      if (!result.filePath.toLowerCase().endsWith(".exe"))
        throw new Error("Selecione um arquivo .exe.");
      await downloadVerifiedInstaller(result.filePath, vidaasConnectInstaller);
      shell.showItemInFolder(result.filePath);
      return "saved";
    } finally {
      vidaasDownloadActive = false;
    }
  });

  Menu.setApplicationMenu(buildApplicationMenu(serverOrigin));
  mainWindow = createMainWindow(devWebUrl ?? serverOrigin, userData);
}

const layout = {
  appData: app.getPath("appData"),
  dataHome: localDataHome(process.platform, process.env, homedir(), join),
  platform: process.platform,
};
const cleanupMode = app.isPackaged && app.commandLine.hasSwitch("pluma-uninstall-cleanup");
const customProfile = app.commandLine.hasSwitch("user-data-dir");
if (!customProfile) {
  const profile = selectProfile(layout);
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
}

async function showCleanup(): Promise<number> {
  const choice = await dialog.showMessageBox({
    type: "warning",
    title: "Pluma Health — remover dados locais",
    message: "O que deseja fazer com seus dados?",
    detail:
      "A opção padrão preserva prontuários, configurações e IA. A remoção de IA libera espaço sem excluir prontuários. A exclusão completa das pastas padrão remove também os dados clínicos. Arquivos em locais personalizados, backups externos e dados de outros usuários não são removidos.",
    buttons: ["Preservar dados", "Remover IA local", "Excluir dados locais", "Cancelar"],
    defaultId: 0,
    cancelId: 3,
    noLink: true,
  });
  if (choice.response === 3) return 2;
  if (choice.response === 0) return 0;
  const scope = choice.response === 2 ? "all" : "ai";
  const confirmation = await dialog.showMessageBox({
    type: "warning",
    title: "Confirmação de exclusão",
    message:
      scope === "all"
        ? "ATENÇÃO: TODOS OS PRONTUÁRIOS E BACKUPS LOCAIS NESTAS PASTAS SERÃO EXCLUÍDOS."
        : "Remover modelos, runtimes e caches de IA locais?",
    detail:
      (scope === "all"
        ? "Esta ação é irreversível. Exporte e verifique um backup independente antes de continuar. Feche outros servidores que possam estar utilizando os dados. Não é uma eliminação segura certificada de dados.\n\n"
        : "Será necessário baixar novamente os recursos removidos. Feche outros servidores que possam utilizá-los.\n\n") +
      cleanupTargets(layout, scope).join("\n"),
    buttons: ["Cancelar", scope === "all" ? "Excluir definitivamente" : "Remover IA"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (confirmation.response !== 1) return 2;
  const result = cleanLocalData(layout, scope);
  await dialog.showMessageBox({
    type: result.failed.length ? "error" : "info",
    title: "Pluma Health",
    message: result.failed.length ? "A limpeza não foi concluída." : "Limpeza concluída.",
    detail: result.failed.length
      ? result.failed.join("\n")
      : "As pastas padrão selecionadas foram removidas. Locais personalizados e backups externos foram preservados.",
  });
  return result.failed.length ? 1 : 0;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.exit(cleanupMode ? 1 : 0);
} else if (cleanupMode) {
  // Keep the normal profile's single-instance lock but isolate the cleanup
  // process's Chromium writes from the directories it may delete.
  if (customProfile) {
    app.exit(1);
  } else {
    const temporary = mkdtempSync(join(tmpdir(), "pluma-cleanup-"));
    app.setPath("userData", temporary);
    app.setPath("sessionData", temporary);
    void app
      .whenReady()
      .then(showCleanup)
      .then((code) => app.exit(code))
      .catch((error: unknown) => {
        dialog.showErrorBox("Falha na limpeza", String(error));
        app.exit(1);
      });
  }
} else {
  app.on("second-instance", () => {
    if (isQuitting) {
      if (!relaunchRequested) {
        relaunchRequested = true;
        app.relaunch();
      }
      return;
    }
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.on("window-all-closed", () => {
    app.quit();
  });

  app.on("before-quit", (event) => {
    if (stopCompleted) return;
    isQuitting = true;
    event.preventDefault();
    void stopEmbeddedServer().finally(() => {
      app.quit();
    });
  });

  const handleSignal = () => {
    if (isQuitting) return;
    isQuitting = true;
    void stopEmbeddedServer().finally(() => {
      app.exit(0);
    });
  };
  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  void app
    .whenReady()
    .then(bootstrap)
    .catch((error: unknown) => {
      isQuitting = true;
      const message =
        error instanceof Error ? error.message : "Erro desconhecido ao iniciar o servidor local.";
      dialog.showErrorBox("Falha ao iniciar o Pluma Health", message);
      void stopEmbeddedServer().finally(() => {
        app.exit(1);
      });
    });
}
