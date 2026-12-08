import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Schema } from "effect";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Hono, Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { UuidString } from "@medsuite/contracts/schema";
import { buildSessionCookie, createSessionForUser } from "@medsuite/server-runtime/native-auth";
import { AppError } from "@medsuite/shared/errors";
import { requestSessionMetadata, type NativeRouteAccess } from "./native-route-access";

const callbackPath = "/api/auth/google/callback";
const cookieName = "__Host-pluma-google-state";
const ttlMs = 5 * 60_000;
const googleIssuer = ["https://accounts.google.com", "accounts.google.com"];
const tokenEndpoint = "https://oauth2.googleapis.com/token";
const authorizationEndpoint = "https://accounts.google.com/o/oauth2/v2/auth";
const jwksEndpoint = new URL("https://www.googleapis.com/oauth2/v3/certs");
const tokenResponse = Schema.Struct({ id_token: Schema.String.check(Schema.isMaxLength(16384)) });
const bindingSchema = Schema.Record(
  Schema.String.check(Schema.isPattern(/^[0-9]{1,255}$/u)),
  UuidString,
);

export interface GoogleLoginConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly bindings: Readonly<Record<string, string>>;
}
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
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function makeGoogleLoginFlow(
  config: GoogleLoginConfig,
  origin: string,
  dependencies?: {
    send?: typeof fetch;
    keys?: JWTVerifyGetKey;
    now?: () => number;
  },
) {
  const send = dependencies?.send ?? fetch;
  const now = dependencies?.now ?? Date.now;
  const keys = dependencies?.keys ?? createRemoteJWKSet(jwksEndpoint, { timeoutDuration: 5000 });
  const redirectUri = origin + callbackPath;
  const pending = new Map<string, { nonce: string; verifier: string; expires: number }>();
  function begin() {
    const timestamp = now();
    for (const [state, value] of pending) if (value.expires <= timestamp) pending.delete(state);
    if (pending.size >= 256)
      throw new AppError("Muitas tentativas de autenticação. Tente novamente.", 429);
    const state = secret(),
      nonce = secret(),
      verifier = secret();
    pending.set(state, { nonce, verifier, expires: timestamp + ttlMs });
    const url = new URL(authorizationEndpoint);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "openid",
      state,
      nonce,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return { state, url: url.href };
  }
  async function finish(
    state: string | undefined,
    browserState: string | undefined,
    code: string | undefined,
  ) {
    if (
      !state ||
      !browserState ||
      !code ||
      !/^[A-Za-z0-9_-]{43}$/u.test(state) ||
      !/^[A-Za-z0-9_-]{43}$/u.test(browserState) ||
      code.length > 4096 ||
      !same(state, browserState)
    )
      throw new AppError("Autenticação Google inválida.", 401);
    const request = pending.get(state);
    pending.delete(state);
    if (!request || request.expires <= now())
      throw new AppError("Autenticação Google expirada.", 401);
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
    return userId;
  }
  return { begin, finish };
}

export function registerNativeGoogleAuth(
  app: Hono,
  config: GoogleLoginConfig,
  origin: string,
  access: NativeRouteAccess,
  resolveClientIp: (c: Context) => string | null,
) {
  const flow = makeGoogleLoginFlow(config, origin);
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
  app.get(callbackPath, async (c) => {
    const browserState = getCookie(c, cookieName);
    deleteCookie(c, cookieName, { secure: true, httpOnly: true, path: "/", sameSite: "Lax" });
    c.header("Referrer-Policy", "no-referrer");
    try {
      const userId = await flow.finish(c.req.query("state"), browserState, c.req.query("code"));
      const session = await access.withVault((vault) =>
        createSessionForUser(vault, userId, requestSessionMetadata(c, resolveClientIp)),
      );
      c.header("Set-Cookie", buildSessionCookie(session.token, { secure: true }), { append: true });
      return c.redirect("/", 303);
    } catch {
      return c.redirect("/login?google=failed", 303);
    }
  });
}
