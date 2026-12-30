import { _electron as electron, expect, test } from "@playwright/test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startSyntheticGoogleTlsServer } from "../../apps/server/bun-test/google-oidc-fixture";
import { vaultRecoveryPassphrase } from "../e2e/helpers";
import { startFakeGoogleCalendar } from "../fixtures/google-calendar";

const root = resolve(import.meta.dir, "../..");
const desktop = join(root, "apps/desktop");
const packaged = process.env["PLUMA_DESKTOP_EXECUTABLE"];

test("remote Electron completes Google OIDC system-browser handoff and Google Calendar consent flow", async () => {
  test.skip(
    Boolean(packaged),
    "Runs against Electron with a disposable in-process fixture server.",
  );
  const profileDir = realpathSync(mkdtempSync(join(tmpdir(), "pluma-desktop-google-profile-")));
  const busyDay = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
  }).format(new Date(Date.now() + 86_400_000));
  const fakeCalendar = startFakeGoogleCalendar(busyDay);
  const fixture = await startSyntheticGoogleTlsServer({
    clientId: "synthetic-desktop.apps.googleusercontent.com",
    masterPassword: vaultRecoveryPassphrase,
    googleSubject: "1234567890",
    googleCalendar: (origin) =>
      fakeCalendar.options(`${origin}/api/integrations/google-calendar/callback`),
  });

  const env: Record<string, string> = {};
  for (const [entryKey, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PLUMA_|ELECTRON_RUN_AS_NODE$|MEDCALC_LEAN_)/iu.test(entryKey)) {
      env[entryKey] = value;
    }
  }
  env["PLUMA_DISABLE_OS_KEYRING"] = "1";
  env["PLUMA_TELEMETRY_ENABLED"] = "false";

  const electronApp = await electron.launch({
    executablePath: String(createRequire(join(desktop, "package.json"))("electron")),
    args: [
      desktop,
      `--user-data-dir=${profileDir}`,
      `--remote-url=${fixture.origin}`,
      `--ignore-certificate-errors-spki-list=${fixture.spkiFingerprint}`,
    ],
    cwd: root,
    env,
    chromiumSandbox: true,
  });

  try {
    await electronApp.evaluate(({ shell }) => {
      const opened: string[] = [];
      Reflect.set(globalThis, "__plumaOpenedUrls", opened);
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });

    const readOpened = () =>
      electronApp.evaluate(() => {
        const stored: unknown = Reflect.get(globalThis, "__plumaOpenedUrls");
        return Array.isArray(stored)
          ? stored.filter((entry): entry is string => typeof entry === "string")
          : [];
      });

    const page = await electronApp.firstWindow();
    page.context().setDefaultNavigationTimeout(15_000);
    await page.goto(`${fixture.origin}/login`);
    await expect(
      page.getByRole("button", { name: "Entrar com Google", exact: true }),
    ).toBeVisible();

    const rejected = await page.evaluate(async () => {
      const candidate: unknown = Reflect.get(window, "plumaRemoteAuth");
      if (!candidate || typeof candidate !== "object") return "missing";
      const openGoogle: unknown = Reflect.get(candidate, "openGoogleSignIn");
      if (typeof openGoogle !== "function") return "missing";
      try {
        await Promise.resolve(
          Reflect.apply(openGoogle, candidate, [
            `https://evil.example/api/auth/google/handoff/${"A".repeat(43)}/start`,
          ]),
        );
        return "allowed";
      } catch {
        return "rejected";
      }
    });
    expect(rejected).toBe("rejected");
    expect(await readOpened()).toEqual([]);

    await page.getByRole("button", { name: "Entrar com Google", exact: true }).click();
    await expect(page.getByText("Aguardando autorização no navegador…")).toBeVisible();
    await expect.poll(async () => (await readOpened()).length).toBe(1);
    const handoffStartUrl = (await readOpened())[0]!;
    expect(handoffStartUrl.startsWith(`${fixture.origin}/api/auth/google/handoff/`)).toBe(true);

    const startRes = await fixture.app.fetch(
      new Request(handoffStartUrl, { headers: { Host: fixture.host } }),
    );
    expect(startRes.status).toBe(302);
    const callbackHref = fixture.oidc.approve(startRes.headers.get("location") ?? "", "1234567890");
    const browserCookies = startRes.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
    expect(browserCookies).toContain("__Host-pluma-google-state=");

    const callbackRes = await fixture.app.fetch(
      new Request(callbackHref, { headers: { Host: fixture.host, Cookie: browserCookies } }),
    );
    expect(callbackRes.status).toBe(303);
    expect(callbackRes.headers.get("location")).toBe("/api/auth/google/handoff/complete");
    expect(
      callbackRes.headers.getSetCookie().some((cookie) => cookie.startsWith("pluma_session=")),
    ).toBe(false);

    const completeRes = await fixture.app.fetch(
      new Request(`${fixture.origin}/api/auth/google/handoff/complete`, {
        headers: { Host: fixture.host },
      }),
    );
    expect(completeRes.headers.get("content-security-policy")).toContain("default-src 'none'");

    await expect(page.getByRole("heading", { name: "Painel do dia" })).toBeVisible({
      timeout: 15_000,
    });
    expect(new URL(page.url()).origin).toBe(fixture.origin);

    await page.goto(`${fixture.origin}/settings`);
    const connectBtn = page.getByRole("button", { name: "Conectar Google Agenda", exact: true });
    await expect(connectBtn).toBeVisible();
    await connectBtn.click();
    const authorizeLink = page.getByRole("link", { name: "Autorizar no Google" });
    await expect(authorizeLink).toBeVisible();
    await authorizeLink.click();

    await expect.poll(async () => (await readOpened()).length).toBe(2);
    const calendarConsentUrl = new URL((await readOpened())[1]!);
    expect(calendarConsentUrl.origin).toBe("https://accounts.google.com");
    expect(electronApp.windows()).toHaveLength(1);

    const calCallback = new URL(calendarConsentUrl.searchParams.get("redirect_uri") ?? "");
    calCallback.searchParams.set("state", calendarConsentUrl.searchParams.get("state") ?? "");
    calCallback.searchParams.set(
      "code",
      calendarConsentUrl.searchParams.get("code_challenge") ?? "",
    );
    const calCallbackRes = await fixture.app.fetch(
      new Request(calCallback.href, { headers: { Host: fixture.host } }),
    );
    expect(calCallbackRes.status).toBe(303);
    expect(calCallbackRes.headers.get("location")).toBe(
      "/api/integrations/google-calendar/complete",
    );

    const calCompleteRes = await fixture.app.fetch(
      new Request(`${fixture.origin}/api/integrations/google-calendar/complete`, {
        headers: { Host: fixture.host },
      }),
    );
    expect(calCompleteRes.headers.get("content-security-policy")).toContain("default-src 'none'");

    await page
      .getByRole("combobox", { name: "Calendário", exact: true })
      .selectOption({ label: "Agenda sintética (principal)" });
    await page.getByRole("button", { name: "Salvar calendário", exact: true }).click();
    await page.getByRole("button", { name: "Sincronizar agora", exact: true }).click();
    await expect(page.getByText(/Última sincronização em/u)).toBeVisible();

    await page.goto(`${fixture.origin}/agenda`);
    await expect(page.getByText("Ocupado · Google Agenda", { exact: true })).toBeVisible();
    await expect(page.getByText("SYNTHETIC_PRIVATE_GOOGLE_SUMMARY")).toHaveCount(0);

    await page.goto(`${fixture.origin}/settings`);
    await page.getByRole("button", { name: "Desconectar Google Agenda", exact: true }).click();
    await expect(page.getByText("Não conectado", { exact: true })).toBeVisible();
  } finally {
    await electronApp.close().catch(() => undefined);
    await fixture.close();
    await fakeCalendar.close();
    rmSync(profileDir, { recursive: true, force: true });
  }
});
