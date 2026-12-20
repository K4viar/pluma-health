import { app, BrowserWindow, dialog, ipcMain, nativeTheme, type IpcMainEvent } from "electron";
import { basename, join } from "node:path";
import {
  attachWindowThemeSync,
  chromePalette,
  CLEANUP_TITLEBAR_OVERLAY_HEIGHT,
  customTitleBarOptions,
  resolveWindowIcon,
} from "./window-chrome";
import {
  cleanLocalData,
  estimateCleanupOptions,
  parseCleanupSelection,
  selectProfile,
  type StorageLayout,
} from "./data-cleanup";

export function showCleanup(layout: StorageLayout, assetDirectory: string): Promise<number> {
  const profile = selectProfile(layout);
  const initialTone = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  const windowIcon = resolveWindowIcon(assetDirectory);
  const window = new BrowserWindow({
    title: "Pluma Health — dados locais",
    width: 640,
    height: 760,
    minWidth: 500,
    minHeight: 480,
    resizable: true,
    thickFrame: true,
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: chromePalette(initialTone).background,
    ...customTitleBarOptions(initialTone, CLEANUP_TITLEBAR_OVERLAY_HEIGHT),
    show: false,
    webPreferences: {
      contextIsolation: true,
      devTools: !app.isPackaged,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      preload: join(assetDirectory, "cleanup-preload.js"),
      partition: "pluma-cleanup",
    },
  });
  window.removeMenu();
  attachWindowThemeSync(window, { overlayHeight: CLEANUP_TITLEBAR_OVERLAY_HEIGHT });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-redirect", (event) => event.preventDefault());
  return new Promise((resolve) => {
    let finished = false;
    let pending = false;
    const estimateController = new AbortController();
    function finish(code: number) {
      if (finished) return;
      finished = true;
      estimateController.abort();
      ipcMain.removeListener("pluma:cleanup:submit", submit);
      ipcMain.removeListener("pluma:cleanup:cancel", cancel);
      if (!window.isDestroyed()) window.destroy();
      resolve(code);
    }
    function cancel(event: IpcMainEvent) {
      if (
        event.sender === window.webContents &&
        event.senderFrame === window.webContents.mainFrame &&
        !pending
      )
        finish(2);
    }
    async function confirmAndClean(
      selection: NonNullable<ReturnType<typeof parseCleanupSelection>>,
    ) {
      if (!selection.length) {
        finish(0);
        return;
      }
      const clinical = selection.includes("clinical");
      const backups = selection.includes("backups");
      const settings = selection.includes("settings");
      const sensitive = clinical || backups;
      const choice = await dialog.showMessageBox(window, {
        type: "warning",
        title: "Confirmar limpeza",
        message:
          clinical && backups
            ? "Excluir definitivamente os prontuários e backups locais?"
            : clinical
              ? "Excluir definitivamente os prontuários e demais dados locais?"
              : backups
                ? "Excluir definitivamente os backups locais padrão?"
                : "Remover os itens selecionados?",
        detail:
          (sensitive
            ? "Esta ação é irreversível. Confirme que possui um backup independente e verificado.\n\n"
            : "Os prontuários e backups locais serão preservados.\n\n") +
          (clinical && !backups
            ? "Os backups nas pastas de snapshots padrão serão preservados.\n\n"
            : "") +
          (backups && !clinical
            ? "Apenas as pastas de snapshots e as demais categorias marcadas serão removidas.\n\n"
            : "") +
          (settings
            ? "Os caminhos personalizados serão esquecidos; será necessário configurá-los novamente.\n\n"
            : "") +
          "Pastas padrão:\n" +
          [profile, join(layout.dataHome, basename(profile))]
            .filter((path, index, paths) => paths.indexOf(path) === index)
            .join("\n"),
        buttons: ["Voltar", sensitive ? "Excluir definitivamente" : "Remover selecionados"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (finished || choice.response !== 1) return;
      estimateController.abort();
      window.webContents.send("pluma:cleanup:progress", 0, 0);
      const result = await cleanLocalData(layout, selection, (completed, total) => {
        if (!window.isDestroyed())
          window.webContents.send("pluma:cleanup:progress", completed, total);
      });
      if (result.failed.length) {
        await dialog.showMessageBox(window, {
          type: "error",
          title: "Pluma Health",
          message: "A limpeza não foi concluída.",
          detail: [
            ...result.failed,
            ...(result.removed.length ? ["Itens já removidos:", ...result.removed] : []),
          ].join("\n"),
        });
        finish(1);
      } else finish(0);
    }
    function submit(event: IpcMainEvent, value: unknown) {
      if (
        finished ||
        pending ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame
      )
        return;
      const selection = parseCleanupSelection(value);
      if (!selection) return;
      pending = true;
      void confirmAndClean(selection)
        .catch((error: unknown) => {
          dialog.showErrorBox("Falha na limpeza", String(error));
          finish(1);
        })
        .finally(() => {
          pending = false;
        });
    }
    ipcMain.on("pluma:cleanup:submit", submit);
    ipcMain.on("pluma:cleanup:cancel", cancel);
    window.on("close", (event) => {
      if (pending) event.preventDefault();
    });
    window.on("closed", () => finish(2));
    window.once("ready-to-show", () => window.show());
    void window
      .loadFile(join(assetDirectory, "cleanup.html"))
      .then(async () => {
        const estimates = await estimateCleanupOptions(layout, estimateController.signal).catch(
          () => null,
        );
        if (!finished && !window.isDestroyed())
          window.webContents.send("pluma:cleanup:estimate", estimates);
        return undefined;
      })
      .catch((error: unknown) => {
        dialog.showErrorBox("Falha na interface de limpeza", String(error));
        finish(1);
      });
  });
}
