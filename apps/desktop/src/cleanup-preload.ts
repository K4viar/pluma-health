import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("plumaCleanup", {
  submit: (selection: unknown) => ipcRenderer.send("pluma:cleanup:submit", selection),
  cancel: () => ipcRenderer.send("pluma:cleanup:cancel"),
});
