import { websocket } from "@hono/bun";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Schema } from "effect";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { GoogleCalendarOptions } from "@pluma/server-runtime/google-calendar";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { createNativeApp } from "../src/native-app";
import { registerStaticSite } from "../src/static-site";

const sessionUserSchema = Schema.Struct({
  user: Schema.Struct({ id: Schema.String }),
});

async function createSyntheticGoogleOidc(clientId: string) {
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  const keys = createLocalJWKSet({ keys: [{ ...jwk, kid: "synthetic-oidc", alg: "RS256" }] });
  const bindings: Record<string, string> = {};
  const codes = new Map<string, { nonce: string; challenge: string; subject: string }>();

  function approve(authorizationUrl: string, subject = "1234567890") {
    const auth = new URL(authorizationUrl);
    if (auth.origin !== "https://accounts.google.com") {
      throw new Error(`Unexpected OIDC authorization origin: ${auth.origin}`);
    }
    const code = "synthetic-code-" + crypto.randomUUID();
    codes.set(code, {
      nonce: auth.searchParams.get("nonce") ?? "",
      challenge: auth.searchParams.get("code_challenge") ?? "",
      subject,
    });
    const callback = new URL(auth.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("state", auth.searchParams.get("state") ?? "");
    callback.searchParams.set("code", code);
    return callback.href;
  }

  const send: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = typeof input === "string" || input instanceof URL ? String(input) : input.url;
      if (url !== "https://oauth2.googleapis.com/token" || init?.redirect !== "error") {
        throw new Error(`Unexpected OIDC token request: ${url}`);
      }
      const form = new URLSearchParams(await new Response(init.body).text());
      const code = form.get("code") ?? "";
      const grant = codes.get(code);
      codes.delete(code);
      if (!grant) return Response.json({ error: "invalid_grant" }, { status: 400 });
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (challenge !== grant.challenge) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      const idToken = await new SignJWT({ nonce: grant.nonce })
        .setProtectedHeader({ alg: "RS256", kid: "synthetic-oidc" })
        .setIssuer("https://accounts.google.com")
        .setAudience(clientId)
        .setSubject(grant.subject)
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
      return Response.json({ id_token: idToken });
    },
    { preconnect() {} },
  );

  return {
    config: { clientId, clientSecret: "SYNTHETIC_GOOGLE_LOGIN_SECRET", bindings },
    dependencies: { send, keys },
    bindings,
    approve,
  };
}

function findOpenSslExecutable(): string {
  const fromPath = Bun.which("openssl");
  if (fromPath) return fromPath;
  for (const candidate of [
    "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
    "C:\\dev\\scoop\\apps\\git\\current\\usr\\bin\\openssl.exe",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("OpenSSL is required to generate a disposable localhost TLS certificate.");
}

function generateLocalTls(directory: string) {
  const certPath = join(directory, "cert.pem");
  const keyPath = join(directory, "key.pem");
  const result = Bun.spawnSync(
    [
      findOpenSslExecutable(),
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdout: "ignore", stderr: "pipe" },
  );
  if (result.exitCode !== 0) {
    throw new Error(`OpenSSL failed: ${result.stderr.toString("utf8")}`);
  }
  const cert = readFileSync(certPath, "utf8");
  const key = readFileSync(keyPath, "utf8");
  const spkiFingerprint = createHash("sha256")
    .update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  return { cert, key, spkiFingerprint };
}

export async function createSyntheticGoogleApp(options: {
  readonly origin: string;
  readonly clientId: string;
  readonly masterPassword: string;
  readonly adminName: string;
  readonly adminEmail: string;
  readonly googleSubject: string;
}) {
  const directory = mkdtempSync(join(tmpdir(), "pluma-google-app-"));
  const host = new URL(options.origin).host;
  const oidc = await createSyntheticGoogleOidc(options.clientId);
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"));
  const app = createNativeApp({
    runtime,
    baseUrl: options.origin,
    webOrigin: options.origin,
    googleLogin: { config: oidc.config, dependencies: oidc.dependencies },
  });
  const created = await app.fetch(
    new Request(`${options.origin}/api/vault/create`, {
      method: "POST",
      headers: { Host: host, Origin: options.origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        masterPassword: options.masterPassword,
        enableOsUnlock: false,
        profile: {
          name: options.adminName,
          email: options.adminEmail,
          password: "SYNTHETIC_GOOGLE_PROFILE_PASSWORD_851a",
        },
      }),
    }),
  );
  if (created.status !== 201) {
    throw new Error(`Failed to create fixture vault (${created.status}): ${await created.text()}`);
  }
  const seedCookie = created.headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");
  const sessionRes = await app.fetch(
    new Request(`${options.origin}/api/session`, { headers: { Host: host, Cookie: seedCookie } }),
  );
  const { user } = Schema.decodeUnknownSync(sessionUserSchema)(await sessionRes.json());
  oidc.bindings[options.googleSubject] = user.id;
  return {
    app,
    host,
    oidc,
    adminUserId: user.id,
    async close() {
      await runtime.dispose();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

export async function startSyntheticGoogleTlsServer(options: {
  readonly clientId: string;
  readonly masterPassword: string;
  readonly googleSubject: string;
  readonly googleCalendar?: (origin: string) => GoogleCalendarOptions;
}) {
  const directory = mkdtempSync(join(tmpdir(), "pluma-google-tls-"));
  const { cert, key, spkiFingerprint } = generateLocalTls(directory);
  const oidc = await createSyntheticGoogleOidc(options.clientId);
  const holder: { app?: ReturnType<typeof createNativeApp> } = {};
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { cert, key },
    fetch: (request, listener) => holder.app!.fetch(request, listener),
    websocket,
  });
  const origin = `https://127.0.0.1:${server.port}`;
  const host = new URL(origin).host;
  const runtime = makeNativeRuntime(
    join(directory, "clinic.plumavault"),
    options.googleCalendar ? { googleCalendar: options.googleCalendar(origin) } : undefined,
  );
  const app = createNativeApp({
    runtime,
    baseUrl: origin,
    webOrigin: origin,
    googleLogin: { config: oidc.config, dependencies: oidc.dependencies },
  });
  await registerStaticSite(app, [origin]);
  holder.app = app;

  const created = await app.fetch(
    new Request(`${origin}/api/vault/create`, {
      method: "POST",
      headers: { Host: host, Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        masterPassword: options.masterPassword,
        enableOsUnlock: false,
        profile: {
          name: "Dra. E2E Google",
          email: "google-e2e@example.invalid",
          password: "SYNTHETIC_GOOGLE_PROFILE_PASSWORD_851a",
        },
      }),
    }),
  );
  if (created.status !== 201) {
    throw new Error(`Failed to create fixture vault (${created.status}): ${await created.text()}`);
  }
  const seedCookie = created.headers
    .getSetCookie()
    .map((item) => item.split(";")[0])
    .join("; ");
  const sessionRes = await app.fetch(
    new Request(`${origin}/api/session`, { headers: { Host: host, Cookie: seedCookie } }),
  );
  const { user } = Schema.decodeUnknownSync(sessionUserSchema)(await sessionRes.json());
  oidc.bindings[options.googleSubject] = user.id;

  return {
    origin,
    host,
    spkiFingerprint,
    app,
    oidc,
    adminUserId: user.id,
    async close() {
      await server.stop(true);
      await runtime.dispose();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
