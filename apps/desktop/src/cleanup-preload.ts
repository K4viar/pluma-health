import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("plumaCleanup", {
  submit: (selection: unknown) => ipcRenderer.send("pluma:cleanup:submit", selection),
  cancel: () => ipcRenderer.send("pluma:cleanup:cancel"),
  onEstimate: (callback: (category: string, bytes: number | null) => void) =>
    ipcRenderer.on("pluma:cleanup:estimate", (_event, category, bytes) =>
      callback(category, bytes),
    ),
  onProgress: (callback: (completed: number, total: number) => void) =>
    ipcRenderer.on("pluma:cleanup:progress", (_event, completed, total) =>
      callback(completed, total),
    ),
});
