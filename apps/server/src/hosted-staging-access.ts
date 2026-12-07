import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { MiddlewareHandler } from "hono";

export function stagingAccessConfig(env: NodeJS.ProcessEnv) {
  const team = env.PLUMA_ACCESS_TEAM;
  const audience = env.PLUMA_ACCESS_AUDIENCE;
  if (
    !team ||
    !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(team) ||
    !audience ||
    !/^[a-f0-9]{64}$/u.test(audience)
  )
    throw new Error(
      "Hosted HTTPS staging requires a Cloudflare Access team and application audience",
    );
  return { issuer: "https://" + team + ".cloudflareaccess.com", audience };
}

export function requireStagingAccess(
  config: ReturnType<typeof stagingAccessConfig>,
  keys: JWTVerifyGetKey = createRemoteJWKSet(new URL(config.issuer + "/cdn-cgi/access/certs"), {
    timeoutDuration: 5000,
  }),
): MiddlewareHandler {
  return async (c, next) => {
    const token = c.req.header("Cf-Access-Jwt-Assertion");
    c.header("Cache-Control", "no-store");
    if (!token || token.length > 16384)
      return c.json({ ok: false, error: "Acesso ao ambiente de testes não autorizado." }, 403);
    try {
      await jwtVerify(token, keys, {
        issuer: config.issuer,
        audience: config.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub"],
      });
    } catch {
      return c.json({ ok: false, error: "Acesso ao ambiente de testes não autorizado." }, 403);
    }
    await next();
    return undefined;
  };
}
