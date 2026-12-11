import type { PlumaAccessEndpoint } from "@pluma/contracts/environment";
import type { ConnectRoute } from "@pluma/contracts/pairing-token";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isLoopbackHost(hostname: string): boolean {
  return loopbackHosts.has(hostname.toLowerCase());
}

function isTailscaleCgnat(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  return parts[0] === 100 && (parts[1] ?? -1) >= 64 && (parts[1] ?? -1) <= 127;
}

function isPrivateLanIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && (b ?? 0) >= 16 && (b ?? 0) <= 31) || (a === 192 && b === 168);
}

function toAccessEndpoint(id: string, origin: string): PlumaAccessEndpoint {
  const url = new URL(origin);
  const host = url.hostname.toLowerCase();
  const https = url.protocol === "https:";
  const loopback = isLoopbackHost(host);
  const tailscale = host.endsWith(".ts.net") || isTailscaleCgnat(host);
  const provider: PlumaAccessEndpoint["provider"] = loopback
    ? "loopback"
    : tailscale
      ? "tailscale"
      : isPrivateLanIpv4(host) || host.endsWith(".local")
        ? "lan"
        : "manual";
  const reachability: PlumaAccessEndpoint["reachability"] = loopback
    ? "loopback"
    : tailscale
      ? "tailnet"
      : "lan";
  const label = loopback
    ? "Neste computador"
    : tailscale
      ? https
        ? "Tailscale HTTPS"
        : "Tailscale"
      : provider === "lan"
        ? https
          ? "Rede local (HTTPS)"
          : "Rede local (LAN)"
        : https
          ? "Endereço HTTPS"
          : "Rede local";
  return {
    id,
    label,
    provider,
    httpBaseUrl: url.origin,
    wsBaseUrl: url.origin.replace(/^http/u, "ws"),
    reachability,
    status: "available",
  };
}

export interface DiscoverServerEndpointsInput {
  readonly baseUrl: string;
  readonly requestHost?: string | undefined;
  readonly extraOrigins?: readonly string[] | undefined;
}

export function discoverServerEndpoints(input: DiscoverServerEndpointsInput): {
  readonly endpoints: PlumaAccessEndpoint[];
  readonly connectRoutes: ConnectRoute[];
  readonly authorizedHosts: string[];
  readonly authorizedOrigins: string[];
  readonly capabilities: {
    readonly localOnly: boolean;
    readonly lanAccess: boolean;
    readonly tailscaleAccess: boolean;
  };
} {
  const seen = new Map<string, PlumaAccessEndpoint>();
  const addEndpoint = (id: string, origin: string) => {
    try {
      const url = new URL(origin);
      if (url.protocol !== "https:" && !isLoopbackHost(url.hostname)) return;
      const normalized = url.origin;
      if (seen.has(normalized)) return;
      seen.set(normalized, toAccessEndpoint(id, normalized));
    } catch {
      return;
    }
  };

  addEndpoint("native-primary", input.baseUrl);

  for (const [index, raw] of (input.extraOrigins ?? []).entries()) {
    addEndpoint(`configured-${index + 1}`, raw);
  }

  const endpoints = [...seen.values()];
  const primary =
    endpoints.find((endpoint) => new URL(endpoint.httpBaseUrl).host === input.requestHost) ??
    endpoints[0];
  const allEndpoints = primary
    ? [{ ...primary, isDefault: true }, ...endpoints.filter((endpoint) => endpoint !== primary)]
    : endpoints;
  const hasRemote = allEndpoints.some((endpoint) => endpoint.provider !== "loopback");
  const lanAccess = allEndpoints.some((endpoint) => endpoint.provider === "lan");
  const tailscaleAccess = allEndpoints.some((endpoint) => endpoint.provider === "tailscale");

  const connectCandidates = hasRemote
    ? allEndpoints.filter((endpoint) => endpoint.provider !== "loopback")
    : allEndpoints;

  const connectRoutes: ConnectRoute[] = connectCandidates.map((endpoint) => ({
    url: endpoint.httpBaseUrl,
    provider: endpoint.provider,
    label: endpoint.label,
  }));

  const authorizedOrigins: string[] = [];
  const authorizedHosts: string[] = [];
  for (const endpoint of allEndpoints) {
    const parsed = new URL(endpoint.httpBaseUrl);
    if (!authorizedOrigins.includes(parsed.origin)) authorizedOrigins.push(parsed.origin);
    if (!authorizedHosts.includes(parsed.host)) authorizedHosts.push(parsed.host);
  }

  return {
    endpoints:
      input.requestHost && primary?.provider !== "loopback"
        ? allEndpoints.filter((endpoint) => endpoint.provider !== "loopback")
        : allEndpoints,
    connectRoutes,
    authorizedHosts,
    authorizedOrigins,
    capabilities: {
      localOnly: !hasRemote,
      lanAccess,
      tailscaleAccess,
    },
  };
}
