import { expect, test } from "bun:test";
import { onlineManager, QueryClient } from "@tanstack/react-query";
import { createConnectionSupervisor, probeConnectRoutes } from "@pluma/client-runtime/connection";
import { Effect, Schema } from "effect";
import { TransportError } from "@pluma/contracts/errors";
import { WebSocketConnectionsService } from "../../../packages/server-runtime/src/services/websocket-connections";
import { watchWorkspaceAccess } from "../src/workspace-access";
import { createAndroidFixture, eventually } from "./hub-fixture";
import { snapshotSelectors } from "./native-modules";

const { makeHub } = await import("../src/hub");

function envResponse(origin: string, environmentId: string) {
  return Response.json({
    environment: {
      deploymentMode: "local",
      environmentId,
      label: "Pluma Health",
      serverVersion: "0.0.6-alpha",
      databaseLabel: "clinic.plumavault",
      platform: { os: "windows", arch: "x64" },
      capabilities: {
        encryptedDatabase: true,
        localOnly: false,
        lanAccess: true,
        tailscaleAccess: true,
        backup: true,
        restore: true,
        localAi: true,
        desktopShell: true,
      },
    },
    endpoints: [
      {
        id: "primary",
        label: "Primary",
        provider: "manual",
        httpBaseUrl: origin,
        wsBaseUrl: origin.replace(/^https/u, "wss"),
        reachability: "lan",
        status: "available",
      },
    ],
    status: "ready",
  });
}

test("Android clears private data and rejects late transfers on hub shutdown, session lock and vault lock", async () => {
  const fixture = await createAndroidFixture();
  const { api, hub } = fixture;
  const queries = new QueryClient();
  const unregister = hub.registerPrivateState(() => queries.clear());
  try {
    await fixture.login();
    const patient = await api.patient();
    for (const trigger of ["shutdown", "session", "vault"] as const) {
      const key = ["chart", patient.id];
      queries.setQueryData(key, await hub.patients.getPatient(patient.id));
      const epoch = hub.http.accessEpoch();
      const pending = Promise.withResolvers<string | null>();
      const started = Promise.withResolvers<void>();
      snapshotSelectors.set(hub.origin, () => {
        started.resolve();
        return pending.promise;
      });
      const transfer = hub.snapshotFiles.save(crypto.randomUUID()).catch((error: unknown) => error);
      const losses: string[] = [];
      const access = watchWorkspaceAccess(hub, (reason) => losses.push(reason));
      try {
        await Promise.race([
          started.promise,
          transfer.then(() => {
            throw new Error("Transfer settled before the Android picker opened");
          }),
        ]);
        if (trigger === "shutdown") {
          const supervisor = createConnectionSupervisor({
            profile: {
              id: "android",
              environmentId: "android-fixture",
              endpointId: "remote",
              label: "Synthetic Android hub",
              httpBaseUrl: hub.origin,
              wsBaseUrl: hub.origin.replace(/^https/u, "wss"),
            },
            http: hub.http,
            webSocketCtor: new Proxy(WebSocket, {
              construct(_target, [address, protocols]: [URL, string[]]) {
                return fixture.openSocket(address, protocols);
              },
            }),
            onStatus: access.connectionChanged,
          });
          try {
            supervisor.start();
            await eventually(() => expect(supervisor.getStatus()).toBe("connected"));
            await api.runtime.runPromise(
              Effect.flatMap(WebSocketConnectionsService, (ws) =>
                ws.closeAll(1001, "Servidor encerrando"),
              ),
            );
            await eventually(() => expect(losses).toEqual(["disconnected"]));
          } finally {
            supervisor.stop();
          }
        } else {
          const response =
            trigger === "session"
              ? await api.send("/api/auth/lock-session", "POST", undefined, fixture.cookie())
              : await api.send("/api/vault/lock", "POST", {});
          expect(response.ok).toBe(true);
          const denied = await hub.http.fetch(hub.origin + "/api/patients/" + patient.id);
          expect(denied.status).toBe(trigger === "session" ? 401 : 423);
          expect(losses).toEqual(["denied"]);
          if (trigger === "session") {
            expect(await hub.vault.session()).toMatchObject({ authenticated: false });
            await fixture.login();
          } else {
            expect(await hub.vault.status()).toMatchObject({ state: "locked" });
          }
        }
        expect(hub.http.accessEpoch()).toBe(Number(epoch) + 1);
        expect(queries.getQueryData(key)).toBeUndefined();
        pending.resolve(null);
        expect(await transfer).toMatchObject({ message: "O contexto de acesso mudou." });
      } finally {
        pending.resolve(null);
        access.dispose();
      }
    }
  } finally {
    unregister();
    queries.clear();
    await fixture.close();
  }
}, 20_000);

class NativeXhr extends EventTarget {
  status = 200;
  readyState = 0;
  responseText = "";
  responseType = "";
  withCredentials = false;
  readonly started = Promise.withResolvers<void>();
  readonly headers = new Headers();
  aborted = false;

  open(method: string, url: string, asynchronous: boolean) {
    expect(method).toBe("POST");
    expect(new URL(url).pathname).toMatch(/^\/api\/assistant\/threads\/.+\/messages$/u);
    expect(asynchronous).toBe(true);
  }

  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }

  getResponseHeader(name: string) {
    return name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null;
  }

  send(body: string) {
    expect(JSON.parse(body)).toMatchObject({ content: "Pergunta sintética" });
    expect(this.withCredentials).toBe(true);
    expect(this.headers.get("Accept")).toBe("text/event-stream");
    this.started.resolve();
  }

  progress(text: string) {
    this.readyState = 3;
    this.responseText += text;
    this.dispatchEvent(new Event("progress"));
  }

  abort() {
    this.aborted = true;
    this.dispatchEvent(new Event("abort"));
  }
}

test.each(["cancel", "session loss"] as const)(
  "Android Assistant ignores late SSE chunks after %s",
  async (interruption) => {
    const xhr = new NativeXhr();
    const hub = makeHub("https://clinic.example.invalid", false, {
      fetch: async () => Response.json({ error: "unauthorized" }, { status: 401 }),
      createXhr: () => xhr,
    });
    const access = watchWorkspaceAccess(hub, () => {});
    const controller = new AbortController();
    try {
      const deltas: string[] = [];
      const stream = hub
        .streamAssistantMessage(
          crypto.randomUUID(),
          { content: "Pergunta sintética" },
          { signal: controller.signal, onDelta: (delta) => deltas.push(delta) },
        )
        .catch((error: unknown) => error);
      await Promise.race([
        xhr.started.promise,
        stream.then(() => {
          throw new Error("SSE completed before receiving any chunks");
        }),
      ]);
      xhr.progress('event: delta\r\ndata: {"delta":"Revi');
      xhr.progress('são"}\r\n\r\n');
      expect(deltas).toEqual(["Revisão"]);
      if (interruption === "cancel") controller.abort();
      else await hub.http.fetch(hub.origin + "/api/patients");
      expect(await stream).toBeInstanceOf(Error);
      expect(xhr.aborted).toBe(true);
      xhr.progress('event: delta\ndata: {"delta":"stale"}\n\n');
      expect(deltas).toEqual(["Revisão"]);
    } finally {
      controller.abort();
      access.dispose();
      hub.dispose();
    }
  },
);

test("JSON 503 subsystem errors do not trigger transport disconnect while proxy HTML 503 does", async () => {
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

test("mobile route probing skips insecure endpoints, rejects mismatched clinics, and recovers the preferred HTTPS route", async () => {
  const tailscale = "https://clinic.tailnet.ts.net";
  const lan = "https://192.168.10.5:8443";
  let primaryUp = false;
  let primaryEnvId = "clinic-android-1";
  const routes = [
    { url: "http://192.168.10.5:8787", provider: "lan" },
    { url: tailscale, provider: "tailscale" },
    { url: lan, provider: "lan" },
  ] as const;
  const probe = (preference: "auto" | "lan-first" | "tailscale-first") =>
    probeConnectRoutes(routes, {
      preference,
      requireHttps: true,
      expectedEnvironmentId: "clinic-android-1",
      fetch: async (input) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === lan + "/api/environment") return envResponse(lan, "clinic-android-1");
        if (primaryUp && url === tailscale + "/api/environment")
          return envResponse(tailscale, primaryEnvId);
        return new Response(null, { status: 503 });
      },
    });
  const failed = await probe("auto");
  expect(failed.active?.url).toBe(lan);
  expect(failed.environmentId).toBe("clinic-android-1");
  expect(failed.results.map(({ route, reachable }) => [route.url, reachable])).toEqual([
    [tailscale, false],
    [lan, true],
  ]);

  // A 200 response from another Pluma clinic on the primary route must be rejected before failover.
  primaryUp = true;
  primaryEnvId = "other-clinic-99";
  const mismatched = await probe("tailscale-first");
  expect(mismatched.active?.url).toBe(lan);
  expect(mismatched.results[0]).toMatchObject({
    reachable: false,
    environmentId: "other-clinic-99",
  });

  primaryEnvId = "clinic-android-1";
  expect((await probe("tailscale-first")).active?.url).toBe(tailscale);
  expect((await probe("lan-first")).results.map(({ route }) => route.url)).toEqual([lan]);
});

test("QueryClient with networkMode always executes clinic LAN operations even when browser/OS onlineManager reports offline", async () => {
  const previousOnline = onlineManager.isOnline();
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, networkMode: "always" },
      mutations: { retry: false, gcTime: 0, networkMode: "always" },
    },
  });
  onlineManager.setOnline(false);
  try {
    const queryResult = await client.fetchQuery({
      queryKey: ["lan-hub-check"],
      queryFn: async () => "lan-ok",
    });
    expect(queryResult).toBe("lan-ok");

    const mutation = client
      .getMutationCache()
      .build(client, { mutationFn: async (value: string) => `saved:${value}` });
    expect(await mutation.execute("nota")).toBe("saved:nota");
    expect(mutation.state.isPaused).toBe(false);
  } finally {
    onlineManager.setOnline(previousOnline);
    client.clear();
  }
});

test("Android reports a disconnected write once without resending it when the hub responds again", async () => {
  let attempts = 0;
  let online = false;
  const hub = makeHub("https://clinic.example.invalid", false, {
    fetch: async (_input, init) => {
      if (init?.method === "POST") attempts++;
      if (!online) throw new TypeError("Synthetic connection lost");
      return Response.json({ ok: true });
    },
  });
  const losses: string[] = [];
  const access = watchWorkspaceAccess(hub, (reason) => losses.push(reason));
  try {
    await expect(
      hub.agenda.createAppointment({
        requestId: hub.newRequestId(),
        patientId: crypto.randomUUID(),
        patientName: "Paciente sintético",
        startsAt: "2030-05-07T12:15:00.000Z",
        durationMinutes: 30,
        reason: "",
        notes: "",
      }),
    ).rejects.toThrow();
    expect(losses).toEqual(["disconnected"]);
    expect(attempts).toBe(1);
    online = true;
    expect((await hub.http.fetch(hub.origin + "/healthz")).ok).toBe(true);
    expect(attempts).toBe(1);
  } finally {
    access.dispose();
    hub.dispose();
  }
});

test("Android silent HTTP timeouts trigger transport disconnect with Portuguese error while caller aborts do not", async () => {
  const hub = makeHub("https://clinic.example.invalid", false, {
    fetch: (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      }),
  });
  const losses: string[] = [];
  const access = watchWorkspaceAccess(hub, (reason) => losses.push(reason));
  try {
    const callerAbort = new AbortController();
    const cancelled = hub.request("/api/patient-groups", Schema.Unknown, {
      signal: callerAbort.signal,
      timeoutMs: 5_000,
    });
    callerAbort.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(losses).toEqual([]);

    const aiTimedOut = hub.request("/api/assistant/patients/1/overview-summary", Schema.Unknown, {
      method: "POST",
      timeoutMs: 30,
      disconnectOnTimeout: false,
    });
    await expect(aiTimedOut).rejects.toBeInstanceOf(TransportError);
    expect(losses).toEqual([]);

    const timedOut = hub.request("/api/patient-groups", Schema.Unknown, {
      timeoutMs: 30,
    });
    await expect(timedOut).rejects.toBeInstanceOf(TransportError);
    await expect(timedOut).rejects.toMatchObject({
      status: 0,
      message:
        "O servidor não respondeu a tempo. Verifique a conexão ou tente uma rota alternativa.",
    });
    expect(losses).toEqual(["disconnected"]);
  } finally {
    access.dispose();
    hub.dispose();
  }
});

test("Android captureOnly hub omits cookies and marks OkHttp omit header so pre-switch probes stay isolated", async () => {
  const seen: Array<{
    url: string;
    credentials: RequestCredentials | undefined;
    omitHeader: string | null;
  }> = [];
  const probeHub = makeHub("https://clinic-b.example.invalid", true, {
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      seen.push({
        url,
        credentials: init?.credentials,
        omitHeader: headers.get("X-Pluma-Android-Omit-Cookies"),
      });
      if (url.endsWith("/api/pairing-tokens/consume")) {
        return Response.json({
          ok: true,
          tokenId: crypto.randomUUID(),
          message: "Token validado.",
        });
      }
      return Response.json({ state: "restoring", vaultId: crypto.randomUUID() });
    },
  });
  try {
    await probeHub.vault.status();
    await probeHub.pairing.consumePairingToken({
      token: "pluma-" + "a".repeat(24),
      deviceName: "Pluma Health Android",
    });
    expect(seen).toEqual([
      {
        url: "https://clinic-b.example.invalid/api/vault/status",
        credentials: "omit",
        omitHeader: "1",
      },
      {
        url: "https://clinic-b.example.invalid/api/pairing-tokens/consume",
        credentials: "omit",
        omitHeader: "1",
      },
    ]);
  } finally {
    probeHub.dispose();
  }
});
