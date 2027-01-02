import { registerDeviceExecution } from "./device-execution";
import {
  app,
  BrowserWindow,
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
import {
  fetchDesktopShutdownImpact,
  formatUnknownHostCloseWarning,
  resolveHostCloseWarning,
  shouldGuardVoluntaryQuit,
  type HostCloseWarning,
} from "./shutdown-impact";
import { downloadVerifiedInstaller, vidaasConnectInstaller } from "./vidaas-connect";
import {
  attachWindowThemeSync,
  customTitleBarOptions,
  MAIN_TITLEBAR_OVERLAY_HEIGHT,
  resolveWindowIcon,
} from "./window-chrome";
import { nextZoomLevel, resolveDesktopShortcut } from "./window-policy";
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
let isRemoteHost = false;
let isQuitting = false;
let closeConfirmed = false;
let closingCheckInFlight = false;
let relaunchRequested = false;
let cleanupPromptOpen = false;
let stopPromise: Promise<void> | null = null;
let stopCompleted = false;
let cachedWindowIcon:
  { readonly directory: string; readonly icon: ReturnType<typeof resolveWindowIcon> } | undefined;

function windowIconFor(assetDirectory: string): ReturnType<typeof resolveWindowIcon> {
  if (cachedWindowIcon?.directory === assetDirectory) return cachedWindowIcon.icon;
  const icon = resolveWindowIcon(assetDirectory);
  cachedWindowIcon = { directory: assetDirectory, icon };
  return icon;
}

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "audioCapture",
  "display-capture",
  "clipboard-sanitized-write",
]);
const sandboxedRenderer = {
  contextIsolation: true,
  devTools: !app.isPackaged,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
};

function restrictNavigation({ webContents }: BrowserWindow, trustedOrigin: string): void {
  const assetDirectory = join(app.getAppPath(), "dist");
  const windowIcon = windowIconFor(assetDirectory);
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
    configureDesktopWindow(popup);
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

async function relaunchForCleanup(): Promise<void> {
  if (!canCleanLocalData || cleanupPromptOpen || isQuitting || !mainWindow) return;
  cleanupPromptOpen = true;
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Dados locais deste computador",
      message: "Encerrar o Pluma Health e abrir o assistente de limpeza?",
      detail: serverManager
        ? "O servidor será encerrado e todos os dispositivos serão desconectados. Você escolherá o que remover no assistente."
        : "A sessão será encerrada. Você escolherá o que remover no assistente.",
      buttons: ["Cancelar", "Encerrar e abrir assistente"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1 || isQuitting) return;
    closeConfirmed = true;
    app.relaunch({ args: ["--pluma-uninstall-cleanup"] });
    app.quit();
  } finally {
    cleanupPromptOpen = false;
  }
}

function configureDesktopWindow(window: BrowserWindow): void {
  const { webContents } = window;
  configureContextMenu(window);
  window.removeMenu();
  webContents.on("before-input-event", (event, input) => {
    const action = resolveDesktopShortcut(input, app.isPackaged);
    if (!action || (action === "revokeRemoteExecution" && !remoteExecution)) return;
    event.preventDefault();
    switch (action) {
      case "zoomIn":
        webContents.setZoomLevel(nextZoomLevel(webContents.getZoomLevel(), "in"));
        break;
      case "zoomOut":
        webContents.setZoomLevel(nextZoomLevel(webContents.getZoomLevel(), "out"));
        break;
      case "resetZoom":
        webContents.setZoomLevel(0);
        break;
      case "toggleFullScreen":
        if (window.isFullScreenable()) window.setFullScreen(!window.isFullScreen());
        break;
      case "quit":
        window.close();
        break;
      case "revokeRemoteExecution":
        remoteExecution?.revoke();
        break;
      case "toggleDevTools":
        webContents.toggleDevTools();
        break;
    }
  });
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

const spellCheckerSessions = new WeakSet<object>();

function configureContextMenu(window: BrowserWindow): void {
  const { webContents } = window;
  const { session } = webContents;
  // Spellchecker languages are per-session; popups share the main session,
  // so configuring once per session avoids repeating the call per window.
  if (!spellCheckerSessions.has(session)) {
    spellCheckerSessions.add(session);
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

async function confirmHostCloseWarning(
  window: BrowserWindow,
  warning: HostCloseWarning,
): Promise<boolean> {
  if (window.isMinimized()) window.restore();
  const options: MessageBoxOptions = {
    type: "warning",
    title: warning.title,
    message: warning.message,
    detail: warning.detail,
    buttons: [warning.cancelLabel, warning.confirmLabel],
    defaultId: 0,
    cancelId: 0,
  };
  const { response } = window.isVisible()
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 1 && !window.isDestroyed() && !isQuitting;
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
  const windowIcon = windowIconFor(assetDirectory);
  const initialTone = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const statePath = join(userData, "window-state.json");
  const { isMaximized, ...bounds } = clampWindowStateToDisplays(
    readWindowState(statePath),
    orderedDisplays(),
  );
  const initialMin = minimumSizeForWorkArea(bounds);
  const additionalArguments = [
    ...(remote ? ["--pluma-remote-execution"] : []),
    ...(canCleanLocalData ? ["--pluma-cleanup-available"] : []),
  ];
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
      preload: join(assetDirectory, "preload.js"),
      ...(additionalArguments.length ? { additionalArguments } : {}),
      ...(remote
        ? {
            partition:
              "persist:pluma-remote-" + createHash("sha256").update(trustedOrigin).digest("hex"),
          }
        : {}),
    },
  });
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

  ipcMain.removeHandler("pluma:window:open-cleanup");
  if (canCleanLocalData) {
    ipcMain.handle("pluma:window:open-cleanup", (event) => {
      if (
        window.isDestroyed() ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        !isAllowedSameOriginNavigation(event.senderFrame.url, trustedOrigin)
      ) {
        throw new Error("Ação disponível somente no aplicativo desktop.");
      }
      return relaunchForCleanup();
    });
    window.once("closed", () => ipcMain.removeHandler("pluma:window:open-cleanup"));
  }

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

  configureDesktopWindow(window);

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
  closeConfirmed = false;
  closingCheckInFlight = false;
  window.on("close", (event) => {
    if (remote || !serverOrigin || isQuitting || closeConfirmed) {
      saveBounds();
      return;
    }
    event.preventDefault();
    if (closingCheckInFlight) return;
    closingCheckInFlight = true;
    void (async () => {
      try {
        let warning: HostCloseWarning | null;
        try {
          const impact = await fetchDesktopShutdownImpact(serverOrigin);
          warning = resolveHostCloseWarning(impact);
        } catch (error) {
          process.stderr.write(`Pluma Health: ${String(error)}\n`);
          warning = formatUnknownHostCloseWarning();
        }
        if (window.isDestroyed() || isQuitting) return;
        if (warning && !(await confirmHostCloseWarning(window, warning))) return;
        closeConfirmed = true;
        saveBounds();
        window.close();
      } catch (dialogError) {
        process.stderr.write(`Pluma Health: ${String(dialogError)}\n`);
      } finally {
        closingCheckInFlight = false;
      }
    })();
  });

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

interface PreparedBootstrap {
  readonly devWebUrl: string | undefined;
  readonly userData: string;
  readonly remoteUrl: string | undefined;
  readonly localAiDirectory: string | undefined;
  readonly nemotronDirectory: string | undefined;
  readonly serverReady: Promise<{ origin: string }> | undefined;
}

// Runs before app.whenReady(): resolving config and spawning the embedded
// server need no Chromium, so the Bun/vault boot overlaps Electron init
// instead of starting only after it. Window creation, IPC handlers and
// error dialogs stay in bootstrap(), after whenReady, exactly as before.
// Quit-during-startup is covered because the before-quit/signal handlers
// are registered before this is called and serverManager is set here.
function prepareBootstrap(): PreparedBootstrap {
  const devWebUrl = resolveDevWebUrl();
  const userData = app.getPath("userData");
  const configPath = join(userData, "desktop-config.json");
  const baseConfig = resolveDesktopConfig({
    args: extractCliArgs(),
    configPath,
  });
  if (baseConfig.remoteUrl) {
    return {
      devWebUrl,
      userData,
      remoteUrl: baseConfig.remoteUrl,
      localAiDirectory: baseConfig.localAiDirectory,
      nemotronDirectory: baseConfig.nemotronDirectory,
      serverReady: undefined,
    };
  }
  const config = {
    ...baseConfig,
    ...(devWebUrl &&
      baseConfig.webOrigin === undefined && {
        webOrigin: new URL(devWebUrl).origin,
      }),
    vaultPath: baseConfig.vaultPath ?? join(userData, "clinic.plumavault"),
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
      app.exit(1);
    },
  });
  serverManager = manager;

  const serverReady = manager.start();
  // bootstrap() awaits this after whenReady; swallow the early rejection
  // here so a fast server failure is not an unhandled rejection meanwhile.
  serverReady.catch(() => undefined);
  return {
    devWebUrl,
    userData,
    remoteUrl: undefined,
    localAiDirectory: undefined,
    nemotronDirectory: undefined,
    serverReady,
  };
}

async function bootstrap(prepared: PreparedBootstrap): Promise<void> {
  if (isQuitting) return;
  Menu.setApplicationMenu(null);
  const { devWebUrl, userData } = prepared;
  if (prepared.remoteUrl) {
    isRemoteHost = true;
    serverOrigin = prepared.remoteUrl;
    mainWindow = createMainWindow(
      serverOrigin,
      userData,
      true,
      prepared.localAiDirectory,
      prepared.nemotronDirectory,
    );
    return;
  }
  if (!prepared.serverReady) throw new Error("Servidor local não foi iniciado.");
  const ready = await prepared.serverReady;
  if (isQuitting) return;
  isRemoteHost = false;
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

  mainWindow = createMainWindow(devWebUrl ?? serverOrigin, userData);
}

if (process.platform !== "win32") {
  process.stderr.write("O Pluma Health Desktop requer Windows.\n");
  process.exit(1);
}
app.setAppUserModelId("br.com.plumahealth");

const layout = {
  appData: app.getPath("appData"),
  dataHome: localDataHome(process.platform, process.env, homedir(), join),
};
const cleanupMode = app.isPackaged && app.commandLine.hasSwitch("pluma-uninstall-cleanup");
const customProfile = app.commandLine.hasSwitch("user-data-dir");
const canCleanLocalData = app.isPackaged && !customProfile;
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
    .then(() => {
      Menu.setApplicationMenu(null);
      return showCleanup(layout, join(app.getAppPath(), "dist"));
    })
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
    if (
      shouldGuardVoluntaryQuit({
        isQuitting,
        remote: isRemoteHost,
        hasServerOrigin: Boolean(serverOrigin),
        hasActiveWindow: Boolean(mainWindow && !mainWindow.isDestroyed()),
        closeConfirmed,
      })
    ) {
      event.preventDefault();
      mainWindow?.close();
      return;
    }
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

  // A synchronous prepare failure (bad config, missing server binary) must
  // reach the same error dialog as an async bootstrap failure, not escape
  // as an uncaught exception before whenReady.
  let prepared: PreparedBootstrap | undefined;
  let prepareError: unknown;
  try {
    prepared = prepareBootstrap();
  } catch (error) {
    prepareError = error;
  }
  void app
    .whenReady()
    .then(() => {
      if (!prepared) throw prepareError;
      return bootstrap(prepared);
    })
    .catch((error: unknown) => {
      if (isQuitting) return;
      isQuitting = true;
      const stopped = stopEmbeddedServer();
      const message =
        error instanceof Error ? error.message : "Erro desconhecido ao iniciar o servidor local.";
      dialog.showErrorBox("Falha ao iniciar o Pluma Health", message);
      void stopped
        .catch(() => undefined)
        .finally(() => {
          app.exit(1);
        });
    });
}
