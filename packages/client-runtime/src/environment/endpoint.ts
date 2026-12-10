import type { PlumaAccessEndpoint } from "@medsuite/contracts/environment";
import type { ConnectionProfile } from "../connection/model";

export function endpointToProfile(
  endpoint: PlumaAccessEndpoint,
  environmentId: string,
): ConnectionProfile {
  return {
    id: `${environmentId}:${endpoint.id}`,
    environmentId,
    endpointId: endpoint.id,
    label: endpoint.label,
    httpBaseUrl: endpoint.httpBaseUrl,
    wsBaseUrl: endpoint.wsBaseUrl,
  };
}

export function hasTrustedOrigin(endpoint: PlumaAccessEndpoint, origin: string): boolean {
  try {
    const expected = new URL(origin);
    const http = new URL(endpoint.httpBaseUrl);
    const socket = new URL(endpoint.wsBaseUrl);
    const secure = expected.protocol === "https:";
    return (
      (secure || expected.protocol === "http:") &&
      http.origin === expected.origin &&
      !http.username &&
      !http.password &&
      socket.protocol === (secure ? "wss:" : "ws:") &&
      socket.host === expected.host &&
      !socket.username &&
      !socket.password
    );
  } catch {
    return false;
  }
}
