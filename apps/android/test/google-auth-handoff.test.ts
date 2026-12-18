import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  generateGoogleHandoffPkce,
  googleHandoffPaths,
  googleHandoffSchemas,
  isValidGoogleHandoffStartUrl,
} from "@pluma/client-runtime/google-auth";
import { PlumaEnvironmentResponseSchema } from "@pluma/contracts/environment";
import type { Fetch } from "@pluma/client-runtime/rpc";
import { createSyntheticGoogleApp } from "../../server/bun-test/google-oidc-fixture";
await import("./native-modules");

const { makeHub } = await import("../src/hub");

test("Android hub completes Google OIDC system-browser handoff with PKCE and gets a session cookie", async () => {
  const origin = "https://staging.example.invalid";
  const fixture = await createSyntheticGoogleApp({
    origin,
    clientId: "synthetic-android.apps.googleusercontent.com",
    masterPassword: "SYNTHETIC_ANDROID_VAULT_PASSWORD_1234",
    adminName: "Dra. Android OIDC",
    adminEmail: "android-oidc@example.invalid",
    googleSubject: "555666777",
  });

  let appCookie = "";
  const fetchNative: Fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    expect(url.origin).toBe(origin);
    const headers = new Headers(init?.headers);
    headers.set("Host", fixture.host);
    if (appCookie) headers.set("Cookie", appCookie);
    const response = await fixture.app.fetch(new Request(url.href, { ...init, headers }));
    const setCookies = response.headers.getSetCookie();
    if (setCookies.length) appCookie = setCookies.map((item) => item.split(";")[0]).join("; ");
    return response;
  };
  const hub = makeHub(origin, false, { fetch: fetchNative });

  try {
    const env = await hub.request("/api/environment", PlumaEnvironmentResponseSchema);
    expect(env.environment.capabilities.googleSignIn).toBe(true);

    const { verifier, challenge } = await generateGoogleHandoffPkce((value) =>
      createHash("sha256").update(value).digest("base64url"),
    );
    const started = await hub.request(googleHandoffPaths.start, googleHandoffSchemas.start, {
      method: "POST",
      body: { challenge, client: "android" },
    });
    expect(isValidGoogleHandoffStartUrl(started.authorizeUrl, origin)).toBe(true);

    const pending = await hub.request(googleHandoffPaths.exchange, googleHandoffSchemas.exchange, {
      method: "POST",
      body: { handoffId: started.handoffId, verifier },
    });
    expect(pending).toEqual({ status: "pending" });

    const browserStart = await fixture.app.fetch(
      new Request(started.authorizeUrl, { headers: { Host: fixture.host } }),
    );
    expect(browserStart.status).toBe(302);
    const callbackHref = fixture.oidc.approve(
      browserStart.headers.get("location") ?? "",
      "555666777",
    );
    const browserCookie = browserStart.headers
      .getSetCookie()
      .map((item) => item.split(";")[0])
      .join("; ");

    const browserCb = await fixture.app.fetch(
      new Request(callbackHref, { headers: { Host: fixture.host, Cookie: browserCookie } }),
    );
    expect(browserCb.status).toBe(303);
    expect(browserCb.headers.get("location")).toBe(
      "/api/auth/google/handoff/complete?client=android",
    );
    expect(
      browserCb.headers.getSetCookie().some((cookie) => cookie.startsWith("pluma_session=")),
    ).toBe(false);

    const completePage = await fixture.app.fetch(
      new Request(`${origin}/api/auth/google/handoff/complete?client=android`, {
        headers: { Host: fixture.host },
      }),
    );
    expect(await completePage.text()).toContain("intent://auth-return");

    const exchanged = await hub.request(
      googleHandoffPaths.exchange,
      googleHandoffSchemas.exchange,
      {
        method: "POST",
        body: { handoffId: started.handoffId, verifier },
      },
    );
    expect(exchanged).toEqual({ status: "authenticated" });

    const session = await hub.vault.session();
    expect(session).toMatchObject({ authenticated: true, user: { id: fixture.adminUserId } });
  } finally {
    hub.dispose();
    await fixture.close();
  }
});
