import type { DeviceExecutionBridge } from "@medsuite/contracts/ai/device-execution";
import { contextBridge, ipcRenderer } from "electron";

interface DesktopHostInfo {
  readonly origin: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly appVersion: string;
}

if (process.argv.includes("--pluma-remote-execution")) {
  const bridge: DeviceExecutionBridge = {
    version: 3,
    status: () => ipcRenderer.invoke("pluma:device-execution:status"),
    enable: () => ipcRenderer.invoke("pluma:device-execution:enable"),
    disable: () => ipcRenderer.invoke("pluma:device-execution:disable"),
    execute: (job) => ipcRenderer.invoke("pluma:device-execution:execute", job),
    cancel: (id) => ipcRenderer.invoke("pluma:device-execution:cancel", id),
  };
  contextBridge.exposeInMainWorld("plumaExecution", bridge);
} else
  contextBridge.exposeInMainWorld("medsuiteDesktop", {
    isDesktopHost: true,
    platform: process.platform,
    getHostInfo: (): Promise<DesktopHostInfo> => ipcRenderer.invoke("medsuite:get-host-info"),
    ...(process.platform === "win32" && {
      downloadVidaasConnect: (): Promise<"saved" | "cancelled"> =>
        ipcRenderer.invoke("medsuite:download-vidaas-connect"),
    }),
  });
