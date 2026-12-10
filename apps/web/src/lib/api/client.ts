import {
  createConnectionRegistry,
  resolveConnectionProfile,
} from "@medsuite/client-runtime/connection";
import { createClinicalHttpClient, createRpcClient } from "@medsuite/client-runtime/rpc";
import type { PlumaEnvironmentResponse } from "@medsuite/contracts/environment";
import { configureMedCalcBaseUrl } from "@medsuite/medcalc-core/lean/http";
import { clientRuntime } from "../../connection/runtime";
import { fetchWithNativeDelegation } from "../native-delegation";
import { setAccessEndpoint } from "../access-scope";

const apiBaseUrl = new URL(
  import.meta.env.DEV
    ? (import.meta.env.VITE_API_BASE_URL ?? getDefaultApiBaseUrl())
    : window.location.origin,
).origin;

export const connectionRegistry = createConnectionRegistry();
export const api = createRpcClient(getActiveApiBaseUrl, clientRuntime.http);
export const clinicalApi = createClinicalHttpClient(getActiveApiBaseUrl, {
  ...clientRuntime.http,
  fetch: fetchWithNativeDelegation,
});

export function resolveEnvironmentConnection(environment: PlumaEnvironmentResponse) {
  const { environmentId } = environment.environment;
  const profile = resolveConnectionProfile({
    environment: environment.environment,
    endpoints: environment.endpoints,
    trustedOrigin: apiBaseUrl,
    savedEndpointId: connectionRegistry.getActive()?.endpointId,
  }) ?? {
    id: `${environmentId}:same-origin`,
    environmentId,
    endpointId: "same-origin",
    label: "Endereço atual",
    httpBaseUrl: apiBaseUrl,
    wsBaseUrl: apiBaseUrl.replace(/^http/u, "ws"),
  };
  connectionRegistry.upsert(profile);
  connectionRegistry.activate(profile.id);
}

function getDefaultApiBaseUrl(): string {
  if (!import.meta.env.DEV) return window.location.origin;
  const host = window.location.hostname || "localhost";
  return `${window.location.protocol}//${host}:8787`;
}
export function getActiveApiBaseUrl(): string {
  return connectionRegistry.getActive()?.httpBaseUrl ?? apiBaseUrl;
}
function updateAccessEndpoint() {
  const profile = connectionRegistry.getActive();
  setAccessEndpoint(apiBaseUrl, profile?.environmentId ?? null);
}
updateAccessEndpoint();
connectionRegistry.subscribe(updateAccessEndpoint);
configureMedCalcBaseUrl(getActiveApiBaseUrl);
