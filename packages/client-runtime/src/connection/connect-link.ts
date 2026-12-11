import type {
  ConnectBundle,
  ConnectRoute,
  ConnectRouteProvider,
} from "@pluma/contracts/pairing-token";
import { connectBundleSchema, connectRouteSchema } from "@pluma/contracts/pairing-token";
import { Schema } from "effect";
import type { Fetch } from "../rpc";

export type RouteOrderPreference = "auto" | "tailscale-first" | "lan-first";

export interface RouteProbeResult {
  readonly route: ConnectRoute;
  readonly reachable: boolean;
  readonly latencyMs: number | null;
  readonly error?: string;
}

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const base64Lookup = new Map<string, number>(
  Array.from(base64Alphabet, (char, index) => [char, index]),
);

function encodeBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const triple = (a << 16) | (b << 8) | c;
    out += base64Alphabet[(triple >> 18) & 63];
    out += base64Alphabet[(triple >> 12) & 63];
    if (i + 1 < bytes.length) out += base64Alphabet[(triple >> 6) & 63];
    if (i + 2 < bytes.length) out += base64Alphabet[triple & 63];
  }
  return out;
}

function decodeBase64Url(input: string): string | null {
  const clean = input.trim().replace(/=+$/u, "");
  if (!clean || clean.length % 4 === 1) return null;
  const output: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = base64Lookup.get(clean[i] ?? "");
    const c1 = base64Lookup.get(clean[i + 1] ?? "");
    const c2 = i + 2 < clean.length ? base64Lookup.get(clean[i + 2] ?? "") : 0;
    const c3 = i + 3 < clean.length ? base64Lookup.get(clean[i + 3] ?? "") : 0;
    if (c0 === undefined || c1 === undefined || c2 === undefined || c3 === undefined) return null;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    output.push((triple >> 16) & 0xff);
    if (i + 2 < clean.length) output.push((triple >> 8) & 0xff);
    if (i + 3 < clean.length) output.push(triple & 0xff);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(output));
  } catch {
    return null;
  }
}

export function normalizeRouteOrigin(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function classifyOriginProvider(origin: string): ConnectRouteProvider {
  try {
    const { hostname } = new URL(origin);
    const lower = hostname.toLowerCase();
    const bare = lower.replace(/^\[|\]$/gu, "");
    if (bare === "localhost" || bare === "::1" || isLoopbackIpv4(bare)) {
      return "loopback";
    }
    if (bare.endsWith(".ts.net") || isTailscaleCgnatIp(bare)) {
      return "tailscale";
    }
    if (isPrivateLanIp(bare) || bare.endsWith(".local")) {
      return "lan";
    }
    return "manual";
  } catch {
    return "manual";
  }
}

function isLoopbackIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  return parts[0] === 127;
}

function isTailscaleCgnatIp(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  return parts[0] === 100 && (parts[1] ?? -1) >= 64 && (parts[1] ?? -1) <= 127;
}

function isPrivateLanIp(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255))
    return false;
  const [a, b] = parts;
  return a === 10 || (a === 172 && (b ?? 0) >= 16 && (b ?? 0) <= 31) || (a === 192 && b === 168);
}

export function deduplicateConnectRoutes(routes: readonly ConnectRoute[]): ConnectRoute[] {
  const seen = new Set<string>();
  const result: ConnectRoute[] = [];
  for (const route of routes) {
    const origin = normalizeRouteOrigin(route.url);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    result.push({
      url: origin,
      provider: route.provider,
      ...(route.label ? { label: route.label } : {}),
    });
  }
  return result;
}

function routeRank(route: ConnectRoute, preference: RouteOrderPreference): number {
  const https = route.url.startsWith("https://");
  if (preference === "lan-first") {
    if (route.provider === "lan") return https ? 0 : 1;
    if (route.provider === "tailscale") return https ? 2 : 3;
    if (route.provider === "manual") return https ? 4 : 5;
    return 6;
  }
  if (preference === "tailscale-first") {
    if (route.provider === "tailscale") return https ? 0 : 1;
    if (route.provider === "lan") return https ? 2 : 3;
    if (route.provider === "manual") return https ? 4 : 5;
    return 6;
  }
  if (route.provider === "tailscale" && https) return 0;
  if (route.provider === "manual" && https) return 1;
  if (route.provider === "lan" && https) return 2;
  if (route.provider === "lan") return 3;
  if (route.provider === "tailscale") return 4;
  if (route.provider === "manual") return 5;
  return 6;
}

export function prioritizeConnectRoutes(
  routes: readonly ConnectRoute[],
  preference: RouteOrderPreference = "auto",
): ConnectRoute[] {
  return deduplicateConnectRoutes(routes).toSorted(
    (left, right) => routeRank(left, preference) - routeRank(right, preference),
  );
}

export function encodeConnectLink(
  input: {
    token?: string | undefined;
    endpoints: readonly ConnectRoute[];
    label?: string | undefined;
    scheme?: "web" | "app";
  },
  preference: RouteOrderPreference = "auto",
): string {
  const ordered = prioritizeConnectRoutes(input.endpoints, preference);
  if (!ordered.length) throw new Error("Nenhum endereço de servidor disponível para o QR Code.");
  const token = input.token?.trim();
  const bundle: ConnectBundle = Schema.decodeUnknownSync(connectBundleSchema)({
    v: 1,
    ...(token ? { token } : {}),
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    endpoints: ordered,
  });
  const encoded = encodeBase64Url(JSON.stringify(bundle));
  if (input.scheme === "app") return `plumahealth://connect#connect=${encoded}`;
  const primary = ordered[0]!.url;
  return `${primary}/pairing#connect=${encoded}`;
}

export function parseConnectLink(raw: string): ConnectBundle | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const isCustomAppScheme = url.protocol === "plumahealth:" && url.hostname === "connect";
  const isHttpPairing =
    (url.protocol === "https:" || url.protocol === "http:") &&
    !url.username &&
    !url.password &&
    url.pathname === "/pairing";
  if (!isCustomAppScheme && !isHttpPairing) return null;

  const fragmentParams = new URLSearchParams(url.hash.replace(/^#/u, ""));
  const queryParams = url.searchParams;
  const payloadParam = fragmentParams.get("connect") ?? queryParams.get("connect");
  if (payloadParam) {
    const decodedText = decodeBase64Url(payloadParam);
    if (!decodedText) return null;
    try {
      const parsed: unknown = JSON.parse(decodedText);
      const bundle = Schema.decodeUnknownSync(connectBundleSchema)(parsed);
      const validEndpoints = deduplicateConnectRoutes(bundle.endpoints);
      if (!validEndpoints.length) return null;
      return {
        ...bundle,
        endpoints: validEndpoints,
      };
    } catch {
      return null;
    }
  }

  const directToken = fragmentParams.get("token") ?? queryParams.get("token");
  if (isHttpPairing && directToken && directToken.trim().length >= 24) {
    const origin = normalizeRouteOrigin(url.origin);
    if (!origin) return null;
    return {
      v: 1,
      token: directToken.trim(),
      endpoints: [{ url: origin, provider: classifyOriginProvider(origin) }],
    };
  }
  return null;
}

export function serializeSavedRoutes(routes: readonly ConnectRoute[]): string {
  return JSON.stringify(deduplicateConnectRoutes(routes));
}

export function parseSavedRoutes(raw: string | null | undefined): ConnectRoute[] {
  if (!raw?.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const decoded = Schema.decodeUnknownSync(Schema.Array(connectRouteSchema))(parsed);
    return deduplicateConnectRoutes(decoded);
  } catch {
    return [];
  }
}

export async function probeConnectRoutes(
  routes: readonly ConnectRoute[],
  options: {
    fetch: Fetch;
    requireHttps?: boolean;
    timeoutMs?: number;
    preference?: RouteOrderPreference;
  },
): Promise<{ active: ConnectRoute | null; results: RouteProbeResult[] }> {
  const candidates = prioritizeConnectRoutes(routes, options.preference ?? "auto").filter(
    (route) => (options.requireHttps ? route.url.startsWith("https://") : true),
  );
  const timeoutMs = options.timeoutMs ?? 2500;
  const results: RouteProbeResult[] = [];
  let active: ConnectRoute | null = null;

  for (const route of candidates) {
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // eslint-disable-next-line no-await-in-loop -- Probe endpoints sequentially in priority order so the first reachable route wins without waking fallback paths.
      const response = await options.fetch(`${route.url}/healthz`, {
        method: "GET",
        signal: controller.signal,
        credentials: "omit",
        cache: "no-store",
      });
      const latencyMs = Math.max(1, Date.now() - started);
      if (response.ok) {
        results.push({ route, reachable: true, latencyMs });
        active = route;
        break;
      }
      results.push({
        route,
        reachable: false,
        latencyMs,
        error: `Servidor respondeu ${response.status}`,
      });
    } catch (error) {
      results.push({
        route,
        reachable: false,
        latencyMs: null,
        error: error instanceof Error ? error.message : "Indisponível",
      });
    } finally {
      clearTimeout(timer);
    }
  }

  return { active, results };
}
