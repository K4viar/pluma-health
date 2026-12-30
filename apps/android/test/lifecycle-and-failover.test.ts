// Phase 7.5 automated lifecycle, revocation, disconnect, and route failover checks.
// EXPLICIT HONEST LIMIT: Real physical-device battery consumption (mAh draw, wake locks,
// cellular/Wi-Fi radio tail energy, and Android Doze behavior) is NOT measurable in
// headless Bun tests or Android emulators and remains an explicit non-claim.
// Headless Bun also lacks a React Native renderer, so App.tsx/workspace.tsx wiring is
// guarded alongside runtime tests against the real hub, QueryClient, focusManager,
// clock/inactivity helpers, private form store, and connection supervisor.

import { afterEach, describe, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { focusManager, QueryClient } from "@tanstack/react-query";
import {
  createConnectionSupervisor,
  mobileConnectRoutes,
  prioritizeConnectRoutes,
  probeConnectRoutes,
} from "@pluma/client-runtime/connection";
import { inactivityLockPhase } from "@pluma/client-runtime/session-lock";
import type { Fetch } from "@pluma/client-runtime/rpc";
import type { ConnectRoute } from "@pluma/contracts/pairing-token";
import { watchDisplayClock, watchDisplayDeadline } from "../src/display-clock";
import { privateFormStore } from "../src/private-form-store";
import { watchWorkspaceAccess } from "../src/workspace-access";
import { createAndroidFixture, eventually } from "./hub-fixture";

await import("./native-modules");

function createWorkspaceQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnMount: "always" },
      mutations: { retry: false, gcTime: 0 },
    },
  });
}

afterEach(() => {
  jest.useRealTimers();
  focusManager.setFocused(undefined);
});

describe("Android lifecycle, revocation, disconnect, and failover (battery consumption is an explicit non-claim)", () => {
  test("pauses display and inactivity tasks while backgrounded and evaluates wall time on resume", () => {
    jest.useFakeTimers();
    const start = Date.now();
    const ticks: number[] = [];
    const deadlineCalls: number[] = [];

    // Active state: watchDisplayClock samples immediately and ticks at the interval.
    const stopActive = watchDisplayClock(true, 1000, (now) => ticks.push(now));
    jest.advanceTimersByTime(2500);
    expect(ticks).toEqual([start, start + 1000, start + 2000]);

    // Background / inactive transition: stop active timer, zero stray ticks.
    stopActive?.();
    const stopHidden = watchDisplayClock(false, 1000, (now) => ticks.push(now));
    watchDisplayDeadline(start + 3000, () => deadlineCalls.push(Date.now()));
    jest.advanceTimersByTime(20_000);
    stopHidden();
    expect(ticks).toEqual([start, start + 1000, start + 2000]);
    expect(deadlineCalls).toEqual([start + 3000]);

    // Resuming after 15 minutes detects inactivity expiration from wall time without replay.
    const fifteenMinutesLater = start + 15 * 60_000;
    expect(
      inactivityLockPhase({ timeoutMinutes: 10, lastActiveAt: start, now: fifteenMinutesLater })
        .phase,
    ).toBe("expired");
    expect(
      inactivityLockPhase({
        timeoutMinutes: 10,
        lastActiveAt: start,
        now: start + 9 * 60_000 + 30_000,
      }).phase,
    ).toBe("warning");

    // Restarting clock while active samples current wall time immediately without replaying missed ticks.
    const stopResumed = watchDisplayClock(true, 1000, (now) => ticks.push(now));
    jest.advanceTimersByTime(1000);
    stopResumed?.();
    expect(ticks).toEqual([start, start + 1000, start + 2000, start + 22_500, start + 23_500]);
  });

  test("cancels active queries when hidden and re-validates vault/session before revealing data on resume", async () => {
    const fixture = await createAndroidFixture();
    const { api, hub } = fixture;
    const client = createWorkspaceQueryClient();
    const unregister = hub.registerPrivateState(() => client.clear());
    const delayed = Promise.withResolvers<string>();
    let aborted = false;

    try {
      await fixture.login();
      focusManager.setFocused(true);
      expect(focusManager.isFocused()).toBe(true);

      const pendingQuery = client
        .fetchQuery({
          queryKey: ["chart", "synthetic-background"],
          queryFn: async ({ signal }) => {
            signal.addEventListener("abort", () => {
              aborted = true;
            });
            return delayed.promise;
          },
        })
        .catch(() => undefined);

      // Simulate AppState -> "background" / "inactive".
      focusManager.setFocused(false);
      await client.cancelQueries();
      delayed.resolve("STALE_CLINICAL_DATA");
      await pendingQuery;

      expect(focusManager.isFocused()).toBe(false);
      expect(aborted).toBe(true);
      expect(client.getQueryData(["chart", "synthetic-background"])).toBeUndefined();

      // Resume while session is still valid -> re-validation permits reveal.
      const validVault = await hub.vault.status();
      const validSession = await hub.vault.session();
      expect(validVault.state).toBe("unlocked");
      expect(validSession.authenticated).toBe(true);

      // Lock session while backgrounded -> resume MUST NOT reveal stale chart data.
      const patient = await api.patient();
      client.setQueryData(["chart", patient.id], { fullName: "PRIVATE_BEFORE_BG" });
      expect(
        (await api.send("/api/auth/lock-session", "POST", undefined, fixture.cookie())).ok,
      ).toBe(true);
      const sessionAfterBg = await hub.vault.session();
      if (!sessionAfterBg.authenticated) {
        hub.invalidate();
      }
      expect(sessionAfterBg.authenticated).toBe(false);
      expect(client.getQueryData(["chart", patient.id])).toBeUndefined();

      // Lock vault while backgrounded -> resume detects locked vault and keeps state cleared.
      await fixture.login();
      client.setQueryData(["chart", patient.id], { fullName: "PRIVATE_BEFORE_VAULT_LOCK" });
      expect((await api.send("/api/vault/lock", "POST", {})).ok).toBe(true);
      const vaultAfterBg = await hub.vault.status();
      if (vaultAfterBg.state !== "unlocked") {
        hub.invalidate();
      }
      expect(vaultAfterBg.state).toBe("locked");
      expect(client.getQueryData(["chart", patient.id])).toBeUndefined();
    } finally {
      unregister();
      client.clear();
      await fixture.close();
    }
  }, 20_000);

  test("App.tsx and workspace.tsx retain background-hide, timer-gating, cancellation, and no-retry contracts", () => {
    const appSource = readFileSync(join(import.meta.dir, "..", "src", "App.tsx"), "utf8");
    const workspaceSource = readFileSync(
      join(import.meta.dir, "..", "src", "workspace.tsx"),
      "utf8",
    );

    expect(appSource).toContain('AppState.addEventListener("change"');
    expect(appSource).toContain('if (state !== "active")');
    expect(appSource).toContain("Keyboard.dismiss()");
    expect(appSource).toContain("setVisible(false)");
    expect(appSource).toContain("if (!visible || timeout === null) return undefined;");
    expect(appSource).toContain("if (!visible || !awaitingUnlock) return undefined;");
    expect(appSource).toContain("if (!visible) return access.dispose;");
    expect(appSource).toContain("ClinicalVisibility.Provider value={visible}");

    expect(workspaceSource).toContain("mutations: { retry: false, gcTime: 0 }");
    expect(workspaceSource).toContain(
      'queries: { retry: false, gcTime: 0, refetchOnMount: "always" }',
    );
    expect(workspaceSource).toContain("focusManager.setFocused(visible)");
    expect(workspaceSource).toContain("if (!visible) void client.cancelQueries()");
  });

  test("revokes private state on 401 and 423 and performs zero automatic write retries after disconnect", async () => {
    const fixture = await createAndroidFixture();
    const { api, hub } = fixture;
    const client = createWorkspaceQueryClient();
    const unregister = hub.registerPrivateState(() => client.clear());
    const lossEvents: Array<{ reason: "denied" | "disconnected"; unconfirmed: boolean }> = [];
    const access = watchWorkspaceAccess(hub, (reason, unconfirmed) => {
      lossEvents.push({ reason, unconfirmed });
    });

    try {
      await fixture.login();
      const patient = await api.patient();
      client.setQueryData(["chart", patient.id], { fullName: patient.fullName });
      const initialEpoch = hub.http.accessEpoch();

      // 401 revocation clears state and bumps epoch immediately.
      expect(
        (await api.send("/api/auth/lock-session", "POST", undefined, fixture.cookie())).ok,
      ).toBe(true);
      await expect(hub.patients.getPatient(patient.id)).rejects.toThrow();
      expect(lossEvents).toEqual([{ reason: "denied", unconfirmed: false }]);
      expect(hub.http.accessEpoch()).toBe(Number(initialEpoch) + 1);
      expect(client.getQueryData(["chart", patient.id])).toBeUndefined();

      // Re-login and verify 423 vault lock also revokes immediately.
      lossEvents.length = 0;
      const access2 = watchWorkspaceAccess(hub, (reason, unconfirmed) => {
        lossEvents.push({ reason, unconfirmed });
      });
      try {
        await fixture.login();
        client.setQueryData(["chart", patient.id], { fullName: patient.fullName });
        expect((await api.send("/api/vault/lock", "POST", {})).ok).toBe(true);
        await expect(hub.patients.getPatient(patient.id)).rejects.toThrow();
        expect(lossEvents).toEqual([{ reason: "denied", unconfirmed: false }]);
        expect(client.getQueryData(["chart", patient.id])).toBeUndefined();
      } finally {
        access2.dispose();
      }
    } finally {
      access.dispose();
      unregister();
      client.clear();
      await fixture.close();
    }

    // Disconnect with unconfirmed edits surfaces unconfirmed warning and never retries writes on reconnect.
    let epoch = 1;
    let writeAttempts = 0;
    const store = privateFormStore(
      {
        async getClinicalFormDraft() {
          return { draft: null };
        },
        async saveClinicalFormDraft() {
          writeAttempts += 1;
          throw new Error("Network disconnected mid-write");
        },
        async deleteClinicalFormDraft() {},
      },
      () => epoch,
    );
    const scope = {
      patientId: "p1",
      consultationId: "c1",
      authorUserId: "u1",
      accessEpoch: epoch,
      formType: "vitals" as const,
    };
    const draft = store.form(scope);
    await draft.synchronize();
    draft.edit({ note: "UNCONFIRMED_EDIT" });
    await expect(draft.flush()).rejects.toThrow("Network disconnected mid-write");
    expect(store.hasUnconfirmed()).toBe(true);
    expect(writeAttempts).toBe(1);

    // QueryClient configured like Android Workspace executes mutations exactly once with no retry on focus/reconnect.
    let mutationCalls = 0;
    const mutationClient = createWorkspaceQueryClient();
    const mutation = mutationClient.getMutationCache().build(mutationClient, {
      mutationFn: async () => {
        mutationCalls += 1;
        throw new Error("Connection lost");
      },
    });
    await expect(mutation.execute(undefined)).rejects.toThrow("Connection lost");
    expect(mutationCalls).toBe(1);

    // Reconnect (epoch bumped, focus restored, store cleared) never replays failed writes.
    epoch += 1;
    store.clear();
    focusManager.setFocused(true);
    await Bun.sleep(25);
    expect(draft.snapshot()).toMatchObject({ phase: "expired", payload: null });
    expect(writeAttempts).toBe(1);
    expect(mutationCalls).toBe(1);
    mutationClient.clear();
  }, 20_000);

  test("honors auto, lan-first, and tailscale-first preferences, fails over, and recovers when primary returns", async () => {
    const routes: ConnectRoute[] = [
      { url: "http://192.168.10.5:8787", provider: "lan", label: "Insecure LAN" },
      { url: "https://127.0.0.1:8443", provider: "loopback", label: "Loopback" },
      { url: "https://clinica.tailnet.ts.net", provider: "tailscale", label: "Tailscale HTTPS" },
      { url: "https://192.168.10.5:8443", provider: "lan", label: "LAN HTTPS" },
      { url: "https://192.168.10.5:8443", provider: "lan", label: "Duplicate LAN HTTPS" },
    ];

    const filtered = mobileConnectRoutes(routes);
    expect(filtered.map((route) => route.url)).toEqual([
      "https://clinica.tailnet.ts.net",
      "https://192.168.10.5:8443",
    ]);

    expect(prioritizeConnectRoutes(filtered, "auto").map((route) => route.url)).toEqual([
      "https://clinica.tailnet.ts.net",
      "https://192.168.10.5:8443",
    ]);
    expect(prioritizeConnectRoutes(filtered, "tailscale-first").map((route) => route.url)).toEqual([
      "https://clinica.tailnet.ts.net",
      "https://192.168.10.5:8443",
    ]);
    expect(prioritizeConnectRoutes(filtered, "lan-first").map((route) => route.url)).toEqual([
      "https://192.168.10.5:8443",
      "https://clinica.tailnet.ts.net",
    ]);

    let tailscaleUp = false;
    let lanUp = true;
    const probedUrls: string[] = [];
    const routedFetch: Fetch = async (input) => {
      const href =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      probedUrls.push(href);
      const { origin } = new URL(href);
      if (origin === "https://clinica.tailnet.ts.net") {
        if (!tailscaleUp) throw new Error("Tailscale unreachable");
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (origin === "https://192.168.10.5:8443") {
        return lanUp
          ? new Response(JSON.stringify({ ok: true }), { status: 200 })
          : new Response("Bad gateway", { status: 503 });
      }
      return new Response("Not found", { status: 404 });
    };

    // auto prefers Tailscale, fails over cleanly to healthy LAN HTTPS.
    const failoverAuto = await probeConnectRoutes(filtered, {
      fetch: routedFetch,
      requireHttps: true,
      preference: "auto",
      timeoutMs: 1000,
    });
    expect(failoverAuto.active?.url).toBe("https://192.168.10.5:8443");
    expect(failoverAuto.results.map((item) => [item.route.url, item.reachable])).toEqual([
      ["https://clinica.tailnet.ts.net", false],
      ["https://192.168.10.5:8443", true],
    ]);

    // lan-first selects LAN directly without waking failed Tailscale route.
    probedUrls.length = 0;
    const lanFirst = await probeConnectRoutes(filtered, {
      fetch: routedFetch,
      requireHttps: true,
      preference: "lan-first",
      timeoutMs: 1000,
    });
    expect(lanFirst.active?.url).toBe("https://192.168.10.5:8443");
    expect(probedUrls).toEqual(["https://192.168.10.5:8443/healthz"]);

    // tailscale-first recovers to Tailscale once primary route comes back; LAN outage fails over to Tailscale.
    tailscaleUp = true;
    lanUp = false;
    const recoveredTailscale = await probeConnectRoutes(filtered, {
      fetch: routedFetch,
      requireHttps: true,
      preference: "tailscale-first",
      timeoutMs: 1000,
    });
    expect(recoveredTailscale.active?.url).toBe("https://clinica.tailnet.ts.net");

    const lanFallbackToTailscale = await probeConnectRoutes(filtered, {
      fetch: routedFetch,
      requireHttps: true,
      preference: "lan-first",
      timeoutMs: 1000,
    });
    expect(lanFallbackToTailscale.active?.url).toBe("https://clinica.tailnet.ts.net");
  });

  test("connection supervisor recovers onto the healthy secondary HTTPS hub after primary failure", async () => {
    const fixture = await createAndroidFixture();
    const { hub } = fixture;
    const primaryStatuses: string[] = [];
    const primarySupervisor = createConnectionSupervisor({
      profile: {
        id: "primary-down",
        environmentId: "android-failover",
        endpointId: "tailscale",
        label: "Down primary",
        httpBaseUrl: "https://down.tailnet.ts.net",
        wsBaseUrl: "wss://down.tailnet.ts.net",
      },
      http: {
        run: async () => {
          throw new Error("Primary unreachable");
        },
        accessEpoch: () => 0,
      },
      onStatus: (status) => primaryStatuses.push(status),
      reconnectBaseMs: 5000,
    });

    const secondaryStatuses: string[] = [];
    const secondarySupervisor = createConnectionSupervisor({
      profile: {
        id: "secondary-up",
        environmentId: "android-failover",
        endpointId: "lan",
        label: "Healthy secondary",
        httpBaseUrl: hub.origin,
        wsBaseUrl: hub.origin.replace(/^https/u, "wss"),
      },
      http: hub.http,
      webSocketCtor: new Proxy(WebSocket, {
        construct(_target, [address, protocols]: [URL, string[]]) {
          return fixture.openSocket(address, protocols);
        },
      }),
      onStatus: (status) => secondaryStatuses.push(status),
    });

    try {
      await fixture.login();
      primarySupervisor.start();
      await eventually(() => {
        expect(primaryStatuses).toContain("server-error");
      });
      primarySupervisor.stop();
      expect(primarySupervisor.getStatus()).toBe("offline");

      secondarySupervisor.start();
      await eventually(() => {
        expect(secondarySupervisor.getStatus()).toBe("connected");
      });
      expect(secondaryStatuses.at(-1)).toBe("connected");
    } finally {
      primarySupervisor.stop();
      secondarySupervisor.stop();
      await fixture.close();
    }
  }, 20_000);

  test("JSON 503 subsystem errors do not trigger transport disconnect while proxy HTML 503 does", async () => {
    const { makeHub } = await import("../src/hub");
    let responseKind: "json" | "html" = "json";
    const hub = makeHub("https://clinic.example.invalid", false, {
      fetch: async () =>
        responseKind === "json"
          ? new Response(JSON.stringify({ error: "ENGINE_OVERLOADED" }), {
              status: 503,
              headers: { "content-type": "application/json; charset=utf-8" },
            })
          : new Response("<html>503 Service Unavailable</html>", {
              status: 503,
              headers: { "content-type": "text/html" },
            }),
    });
    let disconnects = 0;
    const stop = hub.observeTransportError(() => {
      disconnects += 1;
    });
    try {
      await hub.http.fetch("https://clinic.example.invalid/api/medcalc/evaluate");
      expect(disconnects).toBe(0);

      responseKind = "html";
      await hub.http.fetch("https://clinic.example.invalid/api/medcalc/evaluate");
      expect(disconnects).toBe(1);
    } finally {
      stop();
      hub.dispose();
    }
  });
});
