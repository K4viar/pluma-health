import type { DeviceExecutionBridge } from "@pluma/contracts/ai/device-execution";
import { contextBridge, ipcRenderer } from "electron";

interface DesktopHostInfo {
  readonly origin: string;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly appVersion: string;
}

interface WindowChromeState {
  readonly maximized?: boolean;
  readonly fullScreen?: boolean;
  readonly focused?: boolean;
}

const remote = process.argv.includes("--pluma-remote-execution");
const canCleanLocalData = process.argv.includes("--pluma-cleanup-available");
const chrome = process.platform === "darwin" ? "inset" : "overlay";
let latestState: WindowChromeState = { maximized: false, fullScreen: false, focused: true };

function applyChromeDataset(): void {
  const root = document.documentElement;
  if (!root) return;
  root.dataset["desktopChrome"] = chrome;
  root.dataset["desktopPlatform"] = process.platform;
  root.dataset["desktopMaximized"] = latestState.maximized ? "true" : "false";
  root.dataset["desktopFullscreen"] = latestState.fullScreen ? "true" : "false";
  root.dataset["desktopFocused"] = latestState.focused === false ? "false" : "true";
  if (remote) root.dataset["desktopRemote"] = "true";
}

ipcRenderer.on("pluma:window:state", (_event, next: WindowChromeState) => {
  latestState = {
    maximized: Boolean(next?.maximized),
    fullScreen: Boolean(next?.fullScreen),
    focused: next?.focused !== false,
  };
  applyChromeDataset();
});

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", applyChromeDataset, { once: true });
} else {
  applyChromeDataset();
}

contextBridge.exposeInMainWorld("plumaWindow", {
  platform: process.platform,
  chrome,
  isRemote: remote,
  ...(canCleanLocalData && {
    openLocalDataCleanup: (): Promise<void> => ipcRenderer.invoke("pluma:window:open-cleanup"),
  }),
});

if (remote) {
  const bridge: DeviceExecutionBridge = {
    version: 3,
    status: () => ipcRenderer.invoke("pluma:device-execution:status"),
    enable: () => ipcRenderer.invoke("pluma:device-execution:enable"),
    disable: () => ipcRenderer.invoke("pluma:device-execution:disable"),
    execute: (job) => ipcRenderer.invoke("pluma:device-execution:execute", job),
    cancel: (id) => ipcRenderer.invoke("pluma:device-execution:cancel", id),
  };
  contextBridge.exposeInMainWorld("plumaExecution", bridge);
  contextBridge.exposeInMainWorld("plumaRemoteAuth", {
    openGoogleSignIn: (url: string): Promise<void> =>
      ipcRenderer.invoke("pluma:remote-auth:open-google", url),
  });
} else
  contextBridge.exposeInMainWorld("plumaDesktop", {
    isDesktopHost: true,
    platform: process.platform,
    getHostInfo: (): Promise<DesktopHostInfo> => ipcRenderer.invoke("pluma:get-host-info"),
    ...(process.platform === "win32" && {
      downloadVidaasConnect: (): Promise<"saved" | "cancelled"> =>
        ipcRenderer.invoke("pluma:download-vidaas-connect"),
    }),
  });
