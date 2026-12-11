import type { Lifecycle } from "@pluma/client-runtime";

export const browserLifecycle: Lifecycle = {
  isActive: () => !document.hidden,
  subscribe(listener) {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
};

export function createBrowserWebSocket(url: URL, protocols: string[]) {
  return new WebSocket(url, protocols);
}
