import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import type {
  ConnectBundle,
  ConnectRoute,
  ConnectRouteProvider,
} from "@pluma/contracts/pairing-token";
import { connectLinkSchema, connectRouteSchema } from "@pluma/contracts/pairing-token";
import { Schema } from "effect";
import type { Fetch } from "../rpc";

export type RouteOrderPreference = "auto" | "tailscale-first" | "lan-first";

export interface RouteProbeResult {
  readonly route: ConnectRoute;
  readonly reachable: boolean;
  readonly latencyMs: number | null;
  readonly environmentId?: string;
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
    if (
      bare === "localhost" ||
      bare.endsWith(".localhost") ||
      bare === "::1" ||
      bare === "::" ||
      bare === "0.0.0.0" ||
      isLoopbackIpv4(bare)
    ) {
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

export function mobileConnectRoutes(routes: readonly ConnectRoute[]): ConnectRoute[] {
  return deduplicateConnectRoutes(routes).filter(
    (route) =>
      route.url.startsWith("https://") &&
      route.provider !== "loopback" &&
      classifyOriginProvider(route.url) !== "loopback",
  );
}

export function encodeConnectLink(
  input: {
    token?: string | undefined;
    endpoints: readonly ConnectRoute[];
    label?: string | undefined;
    environmentId?: string | undefined;
  },
  preference?: RouteOrderPreference,
): string {
  const routes = mobileConnectRoutes(input.endpoints);
  const ordered = preference ? prioritizeConnectRoutes(routes, preference) : routes;
  if (!ordered.length) throw new Error("Configure um endereço HTTPS para conectar o celular.");
  const token = input.token?.trim();
  const environmentId = input.environmentId?.trim();
  const bundle = Schema.decodeUnknownSync(connectLinkSchema)({
    v: 1,
    ...(token ? { token } : {}),
    ...(input.label?.trim() ? { label: input.label.trim() } : {}),
    ...(environmentId ? { environmentId } : {}),
    origins: ordered.map((route) => route.url),
  });
  const encoded = encodeBase64Url(JSON.stringify(bundle));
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
  if (url.username || url.password || url.search) return null;
  if (url.protocol !== "https:" || url.pathname !== "/pairing") return null;

  const payload = /^#connect=([A-Za-z0-9_-]+)$/u.exec(url.hash)?.[1];
  const decoded = payload && decodeBase64Url(payload);
  if (!decoded) return null;
  try {
    const { origins, ...bundle } = Schema.decodeUnknownSync(connectLinkSchema)(JSON.parse(decoded));
    if (origins[0] !== url.origin) return null;
    const endpoints = mobileConnectRoutes(
      origins.map((origin) => ({ url: origin, provider: classifyOriginProvider(origin) })),
    );
    if (endpoints.length !== origins.length) return null;
    return { ...bundle, endpoints };
  } catch {
    return null;
  }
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

const decodeEnvironmentResponse = Schema.decodeUnknownResult(PlumaEnvironmentResponseSchema);

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("Tempo de resposta esgotado."));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Tempo de resposta esgotado."));
    signal.addEventListener("abort", onAbort, { once: true });
    void (async () => {
      try {
        const value = await promise;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      } catch (error: unknown) {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error("Indisponível"));
      }
    })();
  });
}

async function probeSingleRoute(
  route: ConnectRoute,
  options: {
    fetch: Fetch;
    timeoutMs: number;
    expectedEnvironmentId: string | null;
    controller: AbortController;
  },
): Promise<RouteProbeResult> {
  const started = Date.now();
  const timer = setTimeout(() => options.controller.abort(), options.timeoutMs);
  try {
    const response = await raceAbort(
      options.fetch(`${route.url}/api/environment`, {
        method: "GET",
        signal: options.controller.signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      }),
      options.controller.signal,
    );
    const latencyMs = Math.max(1, Date.now() - started);
    if (!response.ok) {
      return {
        route,
        reachable: false,
        latencyMs,
        error: `Servidor respondeu ${response.status}`,
      };
    }
    let payload: unknown;
    try {
      payload = await raceAbort(response.json(), options.controller.signal);
    } catch {
      return {
        route,
        reachable: false,
        latencyMs,
        error: "Resposta incompatível do servidor.",
      };
    }
    const decoded = decodeEnvironmentResponse(payload);
    if (decoded._tag === "Failure") {
      return {
        route,
        reachable: false,
        latencyMs,
        error: "Resposta incompatível do servidor.",
      };
    }
    const environmentId = decoded.success.environment.environmentId;
    if (options.expectedEnvironmentId && environmentId !== options.expectedEnvironmentId) {
      return {
        route,
        reachable: false,
        latencyMs,
        environmentId,
        error: "Outro servidor Pluma respondeu neste endereço.",
      };
    }
    return {
      route,
      reachable: true,
      latencyMs,
      environmentId,
    };
  } catch (error) {
    return {
      route,
      reachable: false,
      latencyMs: null,
      error: error instanceof Error ? error.message : "Indisponível",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probeConnectRoutes(
  routes: readonly ConnectRoute[],
  options: {
    fetch: Fetch;
    requireHttps?: boolean;
    timeoutMs?: number;
    preference?: RouteOrderPreference;
    probeAll?: boolean;
    expectedEnvironmentId?: string | null | undefined;
    headStartMs?: number;
  },
): Promise<{
  active: ConnectRoute | null;
  environmentId: string | null;
  results: RouteProbeResult[];
}> {
  const unique = options.requireHttps
    ? mobileConnectRoutes(routes)
    : deduplicateConnectRoutes(routes);
  const candidates = options.preference
    ? prioritizeConnectRoutes(unique, options.preference)
    : unique;
  const timeoutMs = options.timeoutMs ?? 2500;
  const expectedEnvironmentId = options.expectedEnvironmentId?.trim() || null;

  if (!candidates.length) {
    return { active: null, environmentId: null, results: [] };
  }

  if (options.probeAll || candidates.length === 1) {
    const results = await Promise.all(
      candidates.map((route) =>
        probeSingleRoute(route, {
          fetch: options.fetch,
          timeoutMs,
          expectedEnvironmentId,
          controller: new AbortController(),
        }),
      ),
    );
    const winner = results.find((result) => result.reachable) ?? null;
    return {
      active: winner?.route ?? null,
      environmentId: winner?.environmentId ?? null,
      results,
    };
  }

  const headStartMs = Math.max(0, options.headStartMs ?? 250);
  const controllers = candidates.map(() => new AbortController());
  const results = Array.from<RouteProbeResult | undefined>({ length: candidates.length });
  const probeState: { winner: RouteProbeResult | null } = { winner: null };
  let fallbacksStarted = false;
  let headStartTimer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = 0;
  const done = Promise.withResolvers<void>();

  const abortLosers = (winnerIndex: number) => {
    for (let index = 0; index < controllers.length; index += 1) {
      if (index !== winnerIndex) controllers[index]?.abort();
    }
  };

  const maybeFinish = () => {
    if (inFlight === 0 && (probeState.winner !== null || fallbacksStarted)) {
      clearTimeout(headStartTimer);
      done.resolve();
    }
  };

  const startProbe = (index: number) => {
    const route = candidates[index];
    const controller = controllers[index];
    if (!route || !controller || probeState.winner !== null) return;
    inFlight += 1;
    void (async () => {
      const result = await probeSingleRoute(route, {
        fetch: options.fetch,
        timeoutMs,
        expectedEnvironmentId,
        controller,
      });
      results[index] = result;
      inFlight -= 1;
      if (result.reachable && probeState.winner === null) {
        probeState.winner = result;
        clearTimeout(headStartTimer);
        abortLosers(index);
      } else if (
        index === 0 &&
        !result.reachable &&
        !fallbacksStarted &&
        probeState.winner === null
      ) {
        clearTimeout(headStartTimer);
        startFallbacks();
      }
      maybeFinish();
    })();
  };

  const startFallbacks = () => {
    if (fallbacksStarted || probeState.winner !== null) return;
    fallbacksStarted = true;
    for (let index = 1; index < candidates.length; index += 1) {
      startProbe(index);
    }
    maybeFinish();
  };

  startProbe(0);
  if (headStartMs === 0) {
    startFallbacks();
  } else {
    headStartTimer = setTimeout(startFallbacks, headStartMs);
  }

  await done.promise;
  clearTimeout(headStartTimer);

  return {
    active: probeState.winner?.route ?? null,
    environmentId: probeState.winner?.environmentId ?? null,
    results: results.filter((entry): entry is RouteProbeResult => entry !== undefined),
  };
}
