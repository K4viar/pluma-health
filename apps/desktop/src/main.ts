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
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { localDataHome } from "@pluma/shared/local-storage";
import { selectProfile } from "./data-cleanup";
import { showCleanup } from "./cleanup-window";
import { acquireDesktopInstance } from "./desktop-instance";
import {
  isAllowedGoogleHandoffUrl,
  isAllowedSameOriginNavigation,
  isAllowedSameOriginPopup,
  isExternalHttpsUrl,
  resolveDesktopConfig,
} from "./config";
import { DesktopServerManager } from "./server-manager";
import { downloadVerifiedInstaller, vidaasConnectInstaller } from "./vidaas-connect";
import {
  attachWindowThemeSync,
  customTitleBarOptions,
  MAIN_TITLEBAR_OVERLAY_HEIGHT,
  resolveWindowIcon,
} from "./window-chrome";
import {
  clampWindowStateToDisplays,
  minimumSizeForWorkArea,
  readWindowState,
  roundWindowBounds,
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

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "audioCapture",
  "display-capture",
  "clipboard-sanitized-write",
]);
const sandboxedRenderer = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
};

function restrictNavigation({ webContents }: BrowserWindow, trustedOrigin: string): void {
  const assetDirectory = join(app.getAppPath(), "dist");
  const windowIcon = resolveWindowIcon(assetDirectory);
  webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedSameOriginPopup(url, trustedOrigin)) {
      const parsed = new URL(url);
      const printPopup = parsed.pathname.startsWith("/print/");
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          ...(printPopup ? { width: 1120, height: 840 } : { width: 960, height: 760 }),
          minWidth: 480,
          minHeight: 400,
          resizable: true,
          autoHideMenuBar: true,
          ...(windowIcon ? { icon: windowIcon } : {}),
          backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f1a15" : "#f6f3ea",
          webPreferences: sandboxedRenderer,
        },
      };
    }
    if (isExternalHttpsUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  webContents.on("did-create-window", (popup) => {
    if (process.platform !== "darwin") popup.setMenuBarVisibility(false);
    attachWindowThemeSync(popup);
    restrictNavigation(popup, trustedOrigin);
  });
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
  const devWebUrl = process.env["PLUMA_DEV_WEB_URL"]?.trim();
  if (app.isPackaged || !devWebUrl) return undefined;
  const parsed = new URL(devWebUrl);
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("PLUMA_DEV_WEB_URL inválido.");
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

function orderedDisplays() {
  const primary = screen.getPrimaryDisplay();
  return [primary, ...screen.getAllDisplays().filter(({ id }) => id !== primary.id)];
}

function createMainWindow(
  targetUrl: string,
  userData: string,
  remote = false,
  localAiDirectory?: string,
  nemotronDirectory?: string,
): BrowserWindow {
  const trustedOrigin = new URL(targetUrl).origin;
  const assetDirectory = join(app.getAppPath(), "dist");
  const windowIcon = resolveWindowIcon(assetDirectory);
  const initialTone = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const statePath = join(userData, "window-state.json");
  const { isMaximized, ...bounds } = clampWindowStateToDisplays(
    readWindowState(statePath),
    orderedDisplays(),
  );
  const initialMin = minimumSizeForWorkArea(bounds);
  const window = new BrowserWindow({
    ...bounds,
    minWidth: initialMin.width,
    minHeight: initialMin.height,
    resizable: true,
    minimizable: true,
    maximizable: true,
    fullscreenable: true,
    thickFrame: true,
    show: false,
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0f1a15" : "#f6f3ea",
    ...customTitleBarOptions(initialTone, MAIN_TITLEBAR_OVERLAY_HEIGHT),
    title: "Pluma Health",
    webPreferences: {
      ...sandboxedRenderer,
      ...(remote
        ? {
            preload: join(assetDirectory, "preload.js"),
            additionalArguments: ["--pluma-remote-execution"],
            partition:
              "persist:pluma-remote-" + createHash("sha256").update(trustedOrigin).digest("hex"),
          }
        : { preload: join(assetDirectory, "preload.js") }),
    },
  });
  if (process.platform !== "darwin") window.setMenuBarVisibility(false);
  attachWindowThemeSync(window, { overlayHeight: MAIN_TITLEBAR_OVERLAY_HEIGHT });

  const syncChromeState = () => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return;
    window.webContents.send("pluma:window:state", {
      maximized: window.isMaximized(),
      fullScreen: window.isFullScreen(),
      focused: window.isFocused(),
    });
  };
  window.webContents.on("dom-ready", syncChromeState);
  window.on("maximize", syncChromeState);
  window.on("unmaximize", syncChromeState);
  window.on("enter-full-screen", syncChromeState);
  window.on("leave-full-screen", syncChromeState);
  window.on("focus", syncChromeState);
  window.on("blur", syncChromeState);

  const syncMinimumSize = (clampIntoWorkArea: boolean) => {
    if (window.isDestroyed()) return;
    const currentBounds = roundWindowBounds(window.getNormalBounds());
    const display = screen.getDisplayMatching(currentBounds);
    const nextMin = minimumSizeForWorkArea(display.workArea);
    const [existingMinW, existingMinH] = window.getMinimumSize();
    if (existingMinW !== nextMin.width || existingMinH !== nextMin.height) {
      window.setMinimumSize(nextMin.width, nextMin.height);
    }
    if (
      !clampIntoWorkArea ||
      window.isMaximized() ||
      window.isFullScreen() ||
      window.isMinimized()
    ) {
      return;
    }
    const clamped = clampWindowStateToDisplays(
      { ...currentBounds, isMaximized: false },
      orderedDisplays(),
    );
    const targetX = clamped.x ?? currentBounds.x;
    const targetY = clamped.y ?? currentBounds.y;
    if (
      targetX !== currentBounds.x ||
      targetY !== currentBounds.y ||
      clamped.width !== currentBounds.width ||
      clamped.height !== currentBounds.height
    ) {
      window.setBounds({ x: targetX, y: targetY, width: clamped.width, height: clamped.height });
    }
  };
  const onDisplayMetricsChanged = () => syncMinimumSize(true);
  const onDisplayRemoved = () => syncMinimumSize(true);
  screen.on("display-metrics-changed", onDisplayMetricsChanged);
  screen.on("display-removed", onDisplayRemoved);
  window.on("moved", () => syncMinimumSize(false));
  window.once("closed", () => {
    screen.off("display-metrics-changed", onDisplayMetricsChanged);
    screen.off("display-removed", onDisplayRemoved);
  });

  ipcMain.removeHandler("pluma:window:open-menu");
  ipcMain.handle("pluma:window:open-menu", (event, position: unknown) => {
    if (
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== window.webContents.mainFrame ||
      !isAllowedSameOriginNavigation(event.senderFrame.url, trustedOrigin)
    ) {
      return;
    }
    const menu = Menu.getApplicationMenu();
    if (!menu) return;
    const [contentWidth = 0, contentHeight = 0] = window.getContentSize();
    let x: number | undefined;
    let y: number | undefined;
    if (position && typeof position === "object") {
      const rawX: unknown = Reflect.get(position, "x");
      const rawY: unknown = Reflect.get(position, "y");
      if (typeof rawX === "number" && Number.isFinite(rawX)) {
        x = Math.max(0, Math.min(contentWidth, Math.round(rawX)));
      }
      if (typeof rawY === "number" && Number.isFinite(rawY)) {
        y = Math.max(0, Math.min(contentHeight, Math.round(rawY)));
      }
    }
    menu.popup({ window, ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) });
  });
  window.once("closed", () => ipcMain.removeHandler("pluma:window:open-menu"));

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
    if (window.isDestroyed() || window.isFullScreen()) return;
    if (!window.isVisible() && !window.isMinimized()) return;
    try {
      writeWindowState(statePath, {
        ...roundWindowBounds(window.getNormalBounds()),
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
  window.on("resized", scheduleSave);
  window.on("move", scheduleSave);
  window.on("moved", scheduleSave);
  window.on("maximize", scheduleSave);
  window.on("unmaximize", scheduleSave);
  window.on("close", saveBounds);

  window.once("ready-to-show", () => {
    syncMinimumSize(false);
    if (isMaximized) window.maximize();
    syncChromeState();
    window.show();
  });

  window.on("closed", () => {
    if (mainWindow === window) {
      mainWindow = null;
      app.quit();
    }
  });

  if (remote) {
    ipcMain.removeHandler("pluma:remote-auth:open-google");
    ipcMain.handle("pluma:remote-auth:open-google", async (event, requestedUrl: unknown) => {
      if (
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !isAllowedSameOriginNavigation(event.senderFrame.url, trustedOrigin) ||
        typeof requestedUrl !== "string" ||
        !isAllowedGoogleHandoffUrl(requestedUrl, trustedOrigin)
      ) {
        throw new Error("URL de autenticação Google não autorizada.");
      }
      await shell.openExternal(requestedUrl);
    });
    window.once("closed", () => ipcMain.removeHandler("pluma:remote-auth:open-google"));
    remoteExecution = registerDeviceExecution(window, trustedOrigin, {
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      repoRoot: resolve(app.getAppPath(), "../.."),
      userData,
      ...(localAiDirectory && { localAiDirectory }),
      ...(nemotronDirectory && { nemotronDirectory }),
    });
  }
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
        vaultPath: join(userData, "clinic.plumavault"),
      }),
  };

  const manager = new DesktopServerManager({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    repoRoot: resolve(app.getAppPath(), "../.."),
    config,
    env: { ...process.env, PLUMA_DESKTOP_USER_DATA: userData },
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

  ipcMain.handle("pluma:get-host-info", () => ({
    origin: serverOrigin,
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
  }));

  let vidaasDownloadActive = false;
  ipcMain.handle("pluma:download-vidaas-connect", async (event) => {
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

if (process.platform === "win32") app.setAppUserModelId("br.com.plumahealth");

const layout = {
  appData: app.getPath("appData"),
  dataHome: localDataHome(process.platform, process.env, homedir(), join),
  platform: process.platform,
};
const cleanupMode = app.isPackaged && app.commandLine.hasSwitch("pluma-uninstall-cleanup");
const customProfile = app.commandLine.hasSwitch("user-data-dir");
const profile = customProfile ? app.getPath("userData") : selectProfile(layout);

if (cleanupMode && customProfile) {
  app.exit(1);
} else if (!acquireDesktopInstance(app, layout.appData, profile)) {
  app.exit(cleanupMode ? 1 : 0);
} else if (cleanupMode) {
  // NSIS owns its plugin directory and removes it after the cleanup process exits.
  const temporary = mkdtempSync(
    join(app.commandLine.getSwitchValue("pluma-cleanup-parent") || tmpdir(), "pluma-cleanup-"),
  );
  app.setPath("userData", temporary);
  app.setPath("sessionData", temporary);
  // The cleanup window owns the exit code consumed by NSIS.
  app.on("window-all-closed", () => undefined);
  app.once("quit", () => {
    try {
      rmSync(temporary, { recursive: true, force: true });
    } catch {
      /* NSIS removes its workspace after Electron exits. */
    }
  });
  void app
    .whenReady()
    .then(() => showCleanup(layout, join(app.getAppPath(), "dist")))
    .then((code) => app.exit(code))
    .catch((error: unknown) => {
      dialog.showErrorBox("Falha na limpeza", String(error));
      app.exit(1);
    });
} else {
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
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
