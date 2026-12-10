import type { PlumaAccessEndpoint, PlumaEnvironment } from "@medsuite/contracts/environment";
import { endpointToProfile, hasTrustedOrigin } from "../environment/endpoint";
import type { ConnectionProfile } from "./model";

const endpointPriority = {
  loopback: 0,
  lan: 1,
  tailscale: 2,
  manual: 3,
} satisfies Record<PlumaAccessEndpoint["provider"], number>;

export function resolveConnectionProfile(input: {
  environment: PlumaEnvironment;
  endpoints: readonly PlumaAccessEndpoint[];
  savedEndpointId?: string | null | undefined;
  trustedOrigin?: string;
}): ConnectionProfile | null {
  const endpoints = input.endpoints.filter(
    (endpoint) =>
      endpoint.status !== "unavailable" &&
      (input.trustedOrigin === undefined || hasTrustedOrigin(endpoint, input.trustedOrigin)),
  );
  const saved = input.savedEndpointId
    ? endpoints.find((endpoint) => endpoint.id === input.savedEndpointId)
    : null;
  const endpoint =
    saved ??
    endpoints.toSorted(
      (first, second) => endpointPriority[first.provider] - endpointPriority[second.provider],
    )[0];

  return endpoint ? endpointToProfile(endpoint, input.environment.environmentId) : null;
}
