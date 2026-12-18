import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Hono, Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  googleHandoffCancelOutputSchema,
  googleHandoffExchangeInputSchema,
  googleHandoffExchangeOutputSchema,
  googleHandoffStartInputSchema,
  googleHandoffStartOutputSchema,
} from "@pluma/contracts/auth";
import { UuidString } from "@pluma/contracts/schema";
import { buildSessionCookie, createSessionForUser } from "@pluma/server-runtime/native-auth";
import { AppError } from "@pluma/shared/errors";
import {
  decodeNativeRequest,
  requestSessionMetadata,
  type NativeRouteAccess,
} from "./native-route-access";

const callbackPath = "/api/auth/google/callback";
const handoffRoot = "/api/auth/google/handoff";
const cookieName = "__Host-pluma-google-state";
const ttlMs = 5 * 60_000;
const startTokenTtlMs = 2 * 60_000;
const exchangeReadyTtlMs = 60_000;
const maxHandoffs = 128;
const rateWindowMs = 5 * 60_000;
const maxStartsPerWindow = 20;
const googleIssuer = ["https://accounts.google.com", "accounts.google.com"];
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const authorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const jwksEndpoint = new URL("https://www.googleapis.com/oauth2/v3/certs");
const tokenResponse = Schema.Struct({ id_token: Schema.String.check(Schema.isMaxLength(16384)) });
const bindingSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[0-9]{1,255}$/u)),
  UuidString,
);
const token43Pattern = /^[A-Za-z0-9_-]{43}$/u;

export interface GoogleLoginConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly bindings: Readonly<Record<string, string>>;
}

export interface GoogleLoginDependencies {
  readonly send?: typeof fetch;
  readonly keys?: JWTVerifyGetKey;
  readonly now?: () => number;
}

export type GoogleHandoffClient = "desktop" | "android";

export function googleLoginConfig(
  env: NodeJS.ProcessEnv,
  publicUrl: string,
): GoogleLoginConfig | undefined {
  const clientId = env.PLUMA_GOOGLE_LOGIN_CLIENT_ID;
  const clientSecret = env.PLUMA_GOOGLE_LOGIN_CLIENT_SECRET;
  const raw = env.PLUMA_GOOGLE_LOGIN_BINDINGS;
  if (!clientId && !clientSecret && !raw) return undefined;
  if (!clientId || !clientSecret || !raw || new URL(publicUrl).protocol !== "https:")
    throw new Error("Google login requires HTTPS and explicit account bindings");
  if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/u.test(clientId))
    throw new Error("Invalid Google client ID");
  const bindings = Schema.decodeUnknownSync(bindingSchema)(JSON.parse(raw));
  if (!Object.keys(bindings).length || Object.keys(bindings).length > 1000)
    throw new Error("Invalid Google identity bindings");
  return { clientId, clientSecret, bindings };
}

const secret = () => randomBytes(32).toString("base64url");
const sha256Base64Url = (value: string) => createHash("sha256").update(value).digest("base64url");
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

interface PendingHandoff {
  readonly id: string;
  readonly challenge: string;
  readonly client: GoogleHandoffClient;
  readonly createdAt: number;
  expiresAt: number;
  startToken: string | null;
  startExpiresAt: number;
  oidcState: string | null;
  status: "pending" | "ready" | "failed";
  userId?: string;
}

export function makeGoogleLoginFlow(
  config: GoogleLoginConfig,
  origin: string,
  dependencies?: GoogleLoginDependencies,
) {
  const send = dependencies?.send ?? fetch;
  const now = dependencies?.now ?? Date.now;
  const keys = dependencies?.keys ?? createRemoteJWKSet(jwksEndpoint, { timeoutDuration: 5000 });
  const normalizedOrigin = new URL(origin).origin;
  const redirectUri = normalizedOrigin + callbackPath;
  const pending = new Map<
    string,
    { nonce: string; verifier: string; expires: number; handoffId?: string }
  >();
  const handoffs = new Map<string, PendingHandoff>();
  const startTokens = new Map<string, string>();

  function prune(timestamp: number) {
    for (const [state, value] of pending) if (value.expires <= timestamp) pending.delete(state);
    for (const [id, entry] of handoffs) {
      if (entry.expiresAt <= timestamp) {
        if (entry.startToken) startTokens.delete(entry.startToken);
        if (entry.oidcState) pending.delete(entry.oidcState);
        handoffs.delete(id);
      }
    }
  }

  function removeHandoff(id: string) {
    const entry = handoffs.get(id);
    if (!entry) return;
    if (entry.startToken) startTokens.delete(entry.startToken);
    if (entry.oidcState) pending.delete(entry.oidcState);
    handoffs.delete(id);
  }

  function begin(handoffId?: string) {
    const timestamp = now();
    prune(timestamp);
    if (pending.size >= 256)
      throw new AppError("Muitas tentativas de autenticação. Tente novamente.", 429);
    const state = secret(),
      nonce = secret(),
      verifier = secret();
    pending.set(state, {
      nonce,
      verifier,
      expires: timestamp + ttlMs,
      ...(handoffId ? { handoffId } : {}),
    });
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid",
      state,
      nonce,
      code_challenge: sha256Base64Url(verifier),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return { state, url: url.href };
  }

  async function finishInternal(
    state: string | undefined,
    browserState: string | undefined,
    code: string | undefined,
  ): Promise<{ readonly userId: string; readonly handoffId?: string }> {
    const request = state && token43Pattern.test(state) ? pending.get(state) : undefined;
    const handoffId = request?.handoffId;
    if (
      !state ||
      !browserState ||
      !token43Pattern.test(state) ||
      !token43Pattern.test(browserState) ||
      !same(state, browserState)
    )
      throw new AppError("Autenticação Google inválida.", 401);
    pending.delete(state);
    if (!code || code.length > 4096) {
      markHandoffFailed(handoffId);
      throw new AppError("Autenticação Google inválida.", 401);
    }
    if (!request || request.expires <= now()) {
      markHandoffFailed(handoffId);
      throw new AppError("Autenticação Google expirada.", 401);
    }
    try {
      const response = await send(tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: request.verifier,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new AppError("Não foi possível autenticar com Google.", 401);
      }
      const { id_token } = Schema.decodeUnknownSync(tokenResponse)(await response.json());
      const { payload } = await jwtVerify(id_token, keys, {
        issuer: googleIssuer,
        audience: config.clientId,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "iat", "nonce"],
        maxTokenAge: "5 minutes",
        currentDate: new Date(now()),
      });
      if (
        payload.nonce !== request.nonce ||
        (payload.azp !== undefined && payload.azp !== config.clientId) ||
        (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== config.clientId) ||
        typeof payload.sub !== "string"
      )
        throw new AppError("Identidade Google inválida.", 401);
      const userId = Object.hasOwn(config.bindings, payload.sub)
        ? config.bindings[payload.sub]
        : undefined;
      if (!userId) throw new AppError("Conta Google não vinculada a este ambiente.", 403);
      return { userId, ...(handoffId ? { handoffId } : {}) };
    } catch (error) {
      markHandoffFailed(handoffId);
      throw error;
    }
  }

  function markHandoffFailed(handoffId: string | undefined) {
    if (!handoffId) return;
    const entry = handoffs.get(handoffId);
    if (!entry || entry.status !== "pending") return;
    entry.status = "failed";
    entry.oidcState = null;
    entry.expiresAt = Math.min(entry.expiresAt, now() + exchangeReadyTtlMs);
  }

  function markHandoffReady(handoffId: string, userId: string): PendingHandoff | null {
    const entry = handoffs.get(handoffId);
    const timestamp = now();
    if (!entry || entry.status !== "pending" || entry.expiresAt <= timestamp) {
      removeHandoff(handoffId);
      return null;
    }
    entry.status = "ready";
    entry.userId = userId;
    entry.oidcState = null;
    entry.expiresAt = Math.min(entry.expiresAt, timestamp + exchangeReadyTtlMs);
    return entry;
  }

  function beginHandoff(challenge: string, client: GoogleHandoffClient) {
    if (!token43Pattern.test(challenge))
      throw new AppError("Solicitação de autenticação inválida.", 400);
    const timestamp = now();
    prune(timestamp);
    if (handoffs.size >= maxHandoffs)
      throw new AppError("Muitas tentativas de autenticação. Tente novamente.", 429);
    const id = secret();
    const startToken = secret();
    const expiresAt = timestamp + ttlMs;
    handoffs.set(id, {
      id,
      challenge,
      client,
      createdAt: timestamp,
      expiresAt,
      startToken,
      startExpiresAt: timestamp + startTokenTtlMs,
      oidcState: null,
      status: "pending",
    });
    startTokens.set(startToken, id);
    return {
      handoffId: id,
      authorizeUrl: `${normalizedOrigin}${handoffRoot}/${startToken}/start`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  function startHandoff(startToken: string | undefined) {
    if (!startToken || !token43Pattern.test(startToken)) return null;
    const timestamp = now();
    prune(timestamp);
    const id = startTokens.get(startToken);
    if (!id) return null;
    startTokens.delete(startToken);
    const entry = handoffs.get(id);
    if (
      !entry ||
      entry.status !== "pending" ||
      entry.startToken !== startToken ||
      entry.startExpiresAt <= timestamp ||
      entry.expiresAt <= timestamp
    ) {
      removeHandoff(id);
      return null;
    }
    entry.startToken = null;
    const started = begin(id);
    entry.oidcState = started.state;
    return started;
  }

  function handoffForState(state: string | undefined): PendingHandoff | null {
    if (!state || !token43Pattern.test(state)) return null;
    const request = pending.get(state);
    if (!request?.handoffId) return null;
    return handoffs.get(request.handoffId) ?? null;
  }

  function requireVerifiedHandoff(handoffId: string, verifier: string): PendingHandoff {
    const timestamp = now();
    prune(timestamp);
    const entry = token43Pattern.test(handoffId) ? handoffs.get(handoffId) : undefined;
    if (
      !entry ||
      !token43Pattern.test(verifier) ||
      entry.expiresAt <= timestamp ||
      !same(entry.challenge, sha256Base64Url(verifier))
    ) {
      throw new AppError("Autenticação Google inválida ou expirada.", 401);
    }
    return entry;
  }

  function exchangeHandoff(
    handoffId: string,
    verifier: string,
  ):
    | { readonly status: "pending" }
    | { readonly status: "failed" }
    | { readonly status: "authenticated"; readonly userId: string } {
    const entry = requireVerifiedHandoff(handoffId, verifier);
    if (entry.status === "pending") return { status: "pending" };
    if (entry.status === "failed" || !entry.userId) {
      removeHandoff(entry.id);
      return { status: "failed" };
    }
    const userId = entry.userId;
    removeHandoff(entry.id);
    return { status: "authenticated", userId };
  }

  function cancelHandoff(handoffId: string, verifier: string) {
    const entry = token43Pattern.test(handoffId) ? handoffs.get(handoffId) : undefined;
    if (!entry || !token43Pattern.test(verifier)) return;
    if (same(entry.challenge, sha256Base64Url(verifier))) {
      removeHandoff(entry.id);
    }
  }

  async function finish(
    state: string | undefined,
    browserState: string | undefined,
    code: string | undefined,
  ) {
    return (await finishInternal(state, browserState, code)).userId;
  }

  return {
    begin,
    finish,
    finishInternal,
    beginHandoff,
    startHandoff,
    handoffForState,
    markHandoffReady,
    markHandoffFailed,
    exchangeHandoff,
    cancelHandoff,
  };
}

function handoffResultHtml(title: string, message: string, androidReturn: boolean): string {
  const button = androidReturn
    ? '<p><a href="intent://auth-return#Intent;scheme=plumahealth;package=br.com.plumahealth.alpha;end">Voltar ao aplicativo</a></p>'
    : "";
  return (
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' +
    title +
    " · Pluma Health</title><main><h1>" +
    title +
    "</h1><p>" +
    message +
    "</p>" +
    button +
    "</main></html>"
  );
}

export function registerNativeGoogleAuth(
  app: Hono,
  config: GoogleLoginConfig,
  origin: string,
  access: NativeRouteAccess,
  resolveClientIp: (c: Context) => string | null,
  dependencies?: GoogleLoginDependencies,
) {
  const parsedOrigin = new URL(origin);
  if (parsedOrigin.protocol !== "https:") throw new Error("Google login requires an HTTPS origin");
  const flow = makeGoogleLoginFlow(config, parsedOrigin.origin, dependencies);
  const now = dependencies?.now ?? Date.now;
  const startsByIp = new Map<string, { count: number; resetAt: number }>();

  function checkStartRate(c: Context) {
    const key = resolveClientIp(c) ?? "unknown";
    const timestamp = now();
    const record = startsByIp.get(key);
    if (!record || record.resetAt <= timestamp) {
      if (startsByIp.size >= 1024) startsByIp.clear();
      startsByIp.set(key, { count: 1, resetAt: timestamp + rateWindowMs });
      return;
    }
    if (record.count >= maxStartsPerWindow)
      throw new AppError("Muitas tentativas de autenticação. Aguarde alguns minutos.", 429);
    record.count += 1;
  }

  app.get("/api/auth/google/start", async (c) => {
    // This is user authentication only; an unlocked, initialized vault is still required.
    await access.withVault(() => undefined);
    const { state, url } = flow.begin();
    setCookie(c, cookieName, state, {
      secure: true,
      httpOnly: true,
      path: "/",
      sameSite: "Lax",
      maxAge: 300,
    });
    c.header("Referrer-Policy", "no-referrer");
    return c.redirect(url, 302);
  });

  app.post(handoffRoot, async (c) => {
    checkStartRate(c);
    await access.withVault(() => undefined);
    const input = decodeNativeRequest(googleHandoffStartInputSchema, await c.req.json());
    const result = flow.beginHandoff(input.challenge, input.client);
    c.header("Referrer-Policy", "no-referrer");
    return c.json(Schema.encodeSync(googleHandoffStartOutputSchema)(result), 201);
  });

  app.get(`${handoffRoot}/:token/start`, async (c) => {
    c.header("Referrer-Policy", "no-referrer");
    try {
      await access.withVault(() => undefined);
    } catch {
      return c.redirect(`${handoffRoot}/incomplete`, 303);
    }
    const started = flow.startHandoff(c.req.param("token"));
    if (!started) return c.redirect(`${handoffRoot}/incomplete`, 303);
    setCookie(c, cookieName, started.state, {
      secure: true,
      httpOnly: true,
      path: "/",
      sameSite: "Lax",
      maxAge: 300,
    });
    return c.redirect(started.url, 302);
  });

  app.post(`${handoffRoot}/exchange`, async (c) => {
    await access.withVault(() => undefined);
    const input = decodeNativeRequest(googleHandoffExchangeInputSchema, await c.req.json());
    const outcome = flow.exchangeHandoff(input.handoffId, input.verifier);
    c.header("Referrer-Policy", "no-referrer");
    if (outcome.status === "authenticated") {
      const session = await access.withVault((vault) =>
        createSessionForUser(vault, outcome.userId, requestSessionMetadata(c, resolveClientIp)),
      );
      c.header("Set-Cookie", buildSessionCookie(session.token, { secure: true }), { append: true });
      return c.json(
        Schema.encodeSync(googleHandoffExchangeOutputSchema)({ status: "authenticated" }),
      );
    }
    return c.json(Schema.encodeSync(googleHandoffExchangeOutputSchema)({ status: outcome.status }));
  });

  app.post(`${handoffRoot}/cancel`, async (c) => {
    const input = decodeNativeRequest(googleHandoffExchangeInputSchema, await c.req.json());
    flow.cancelHandoff(input.handoffId, input.verifier);
    c.header("Referrer-Policy", "no-referrer");
    return c.json(Schema.encodeSync(googleHandoffCancelOutputSchema)({ ok: true }));
  });

  for (const [path, title, message] of [
    [
      "/complete",
      "Acesso autorizado",
      "Autenticação Google concluída. Volte ao Pluma Health para continuar.",
    ],
    [
      "/incomplete",
      "Acesso não concluído",
      "A autenticação com Google não foi concluída. Volte ao Pluma Health e tente novamente.",
    ],
  ] as const) {
    app.get(`${handoffRoot}${path}`, (c) => {
      c.header("Referrer-Policy", "no-referrer");
      c.header(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
      );
      const androidReturn = c.req.query("client") === "android";
      return c.html(handoffResultHtml(title, message, androidReturn));
    });
  }

  app.get(callbackPath, async (c) => {
    const state = c.req.query("state");
    const browserState = getCookie(c, cookieName);
    const matchesBrowser = Boolean(state && browserState) && same(state!, browserState!);
    deleteCookie(c, cookieName, { secure: true, httpOnly: true, path: "/", sameSite: "Lax" });
    c.header("Referrer-Policy", "no-referrer");
    const linkedHandoff = matchesBrowser ? flow.handoffForState(state) : null;
    try {
      const { userId, handoffId } = await flow.finishInternal(
        state,
        browserState,
        c.req.query("error") ? undefined : c.req.query("code"),
      );
      if (handoffId) {
        await access.withVault(() => undefined);
        const ready = flow.markHandoffReady(handoffId, userId);
        if (!ready) return c.redirect(`${handoffRoot}/incomplete`, 303);
        const suffix = ready.client === "android" ? "?client=android" : "";
        return c.redirect(`${handoffRoot}/complete${suffix}`, 303);
      }
      const session = await access.withVault((vault) =>
        createSessionForUser(vault, userId, requestSessionMetadata(c, resolveClientIp)),
      );
      c.header("Set-Cookie", buildSessionCookie(session.token, { secure: true }), { append: true });
      return c.redirect("/", 303);
    } catch {
      if (linkedHandoff) {
        const suffix = linkedHandoff.client === "android" ? "?client=android" : "";
        return c.redirect(`${handoffRoot}/incomplete${suffix}`, 303);
      }
      return c.redirect("/login?google=failed", 303);
    }
  });
}
