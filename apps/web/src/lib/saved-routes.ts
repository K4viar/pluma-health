import {
  deduplicateConnectRoutes,
  parseSavedRoutes,
  serializeSavedRoutes,
  type RouteOrderPreference,
} from "@pluma/client-runtime/connection";
import type { ConnectRoute } from "@pluma/contracts/pairing-token";

const routesStorageKey = "pluma.savedRoutes.v1";
const preferenceStorageKey = "pluma.routePreference.v1";

export function loadSavedRoutes(): ConnectRoute[] {
  try {
    return parseSavedRoutes(window.localStorage.getItem(routesStorageKey));
  } catch {
    return [];
  }
}

export function saveConnectRoutes(routes: readonly ConnectRoute[]): ConnectRoute[] {
  const normalized = deduplicateConnectRoutes(routes);
  try {
    window.localStorage.setItem(routesStorageKey, serializeSavedRoutes(normalized));
  } catch {
    return normalized;
  }
  return normalized;
}

export function loadRoutePreference(): RouteOrderPreference {
  try {
    const raw = window.localStorage.getItem(preferenceStorageKey);
    if (raw === "lan-first" || raw === "tailscale-first" || raw === "auto") return raw;
    return "auto";
  } catch {
    return "auto";
  }
}

export function saveRoutePreference(preference: RouteOrderPreference): void {
  try {
    window.localStorage.setItem(preferenceStorageKey, preference);
  } catch {
    return;
  }
}
