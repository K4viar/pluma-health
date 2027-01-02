import type { ConnectionSocketEvent, ServerRuntimeEvent } from "../src/connection/supervisor";
import { describe, expect, it } from "bun:test";
import { mock } from "node:test";
import { createConnectionSupervisor } from "../src/connection/supervisor";
import { makeClientRuntime, serverConnectionAtom } from "../src";
import type { ServerEventCache } from "../src/state/server-events";
import { webSocketTicketPath, webSocketTicketProtocol } from "@pluma/contracts/ws";

const profile = {
  id: "local",
  environmentId: "local",
  endpointId: "local",
  label: "Local",
  httpBaseUrl: "http://127.0.0.1:8787",
  wsBaseUrl: "ws://127.0.0.1:8787",
};

describe("connection supervisor", () => {
  it("unwraps v2 server events and reconnects with a fresh ticket after a network drop", async () => {
    FakeWebSocket.reset();
    const statuses: string[] = [];
    const events: ServerRuntimeEvent[] = [];
    let minted = 0;
    const supervisor = createConnectionSupervisor({
      profile,
      onStatus: (status) => statuses.push(status),
      onEvent: (event) => events.push(event),
      webSocketCtor: FakeWebSocket,
      http: {
        fetch: async (url, init) => {
          expect(typeof url === "string" ? url : url instanceof URL ? url.href : url.url).toBe(
            profile.httpBaseUrl + webSocketTicketPath,
          );
          expect(init).toMatchObject({ method: "POST", cache: "no-store", redirect: "error" });
          return ticket(++minted);
        },
      },
      reconnectBaseMs: 1,
    });

    try {
      const firstOpened = nextSocket();
      supervisor.start();
      const first = await firstOpened;
      expect(first.protocols).toEqual([webSocketTicketProtocol + token(1)]);
      expect(supervisor.getStatus()).toBe("connecting");
      expect(first.sent).toEqual([
        JSON.stringify({ type: "connection.hello", protocolVersion: 2 }),
      ]);
      first.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");
      const event = {
        type: "audit.appended",
        auditEventId: "018f35a0-1d83-7d2b-aabb-ccddeeff0011",
      } satisfies ServerRuntimeEvent;
      first.receive({ type: "server.event", event });
      expect(events.at(-1)).toEqual(event);

      const secondOpened = nextSocket();
      first.emit("close", { code: 1006 });
      expect(supervisor.getStatus()).toBe("reconnecting");
      const second = await secondOpened;
      expect(second.protocols).toEqual([webSocketTicketProtocol + token(2)]);
      second.receiveReady();
      expect(statuses).toEqual([
        "connecting",
        "connected",
        "reconnecting",
        "reconnecting",
        "connected",
      ]);
    } finally {
      supervisor.stop();
    }
  });

  it("closes a socket on handshake timeout and retries with a new ticket", async () => {
    FakeWebSocket.reset();
    let minted = 0;
    const supervisor = createConnectionSupervisor({
      profile,
      webSocketCtor: FakeWebSocket,
      http: { fetch: async () => ticket(++minted) },
      reconnectBaseMs: 50,
    });
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const firstOpened = nextSocket();
      supervisor.start();
      const first = await firstOpened;
      first.receive({ type: "connection.ready", protocolVersion: 2 });
      mock.timers.tick(14_999);
      expect(first.closes).toEqual([]);
      mock.timers.tick(1);
      expect(first.closes).toEqual([{ code: 4000, reason: "Tempo de resposta esgotado." }]);
      first.receiveReady();
      expect(supervisor.getStatus()).toBe("connecting");
      await Promise.resolve();
      expect(supervisor.getStatus()).toBe("reconnecting");
      mock.timers.tick(49);
      expect(minted).toBe(1);
      const secondOpened = nextSocket();
      mock.timers.tick(1);
      const second = await secondOpened;
      expect(second.protocols).toEqual([webSocketTicketProtocol + token(2)]);
      second.receiveReady();
      mock.timers.tick(15_000);
      expect(second.closes).toEqual([]);
      expect(supervisor.getStatus()).toBe("connected");
    } finally {
      supervisor.stop();
      mock.timers.reset();
    }
  });

  it("ignores late events after rejecting an incompatible frame and replacing its socket", async () => {
    FakeWebSocket.reset();
    const events: ServerRuntimeEvent[] = [];
    const statuses: string[] = [];
    let minted = 0;
    const supervisor = createConnectionSupervisor({
      profile,
      onEvent: (event) => events.push(event),
      onStatus: (status) => statuses.push(status),
      webSocketCtor: FakeWebSocket,
      http: { fetch: async () => ticket(++minted) },
      reconnectBaseMs: 1,
    });
    try {
      const firstOpened = nextSocket();
      supervisor.start();
      const first = await firstOpened;
      const secondOpened = nextSocket();
      first.receive({ type: "incompatible" });
      expect(first.closes).toEqual([{ code: 4002, reason: "Protocolo incompatível." }]);
      first.receiveReady();
      expect(supervisor.getStatus()).toBe("server-error");
      expect(events).toEqual([]);
      const second = await secondOpened;
      first.receiveReady();
      first.receive({ type: "connection.error", message: "Sessão inválida." });
      first.emit("open", {});
      first.emit("error", {});
      first.emit("close", { code: 1008 });
      expect(first.sent).toHaveLength(1);
      expect(events).toEqual([]);
      expect(statuses).toEqual(["connecting", "server-error", "reconnecting", "reconnecting"]);

      second.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");
      expect(minted).toBe(2);
    } finally {
      supervisor.stop();
    }
  });

  it("projects typed server events into the runtime atom and the query cache", async () => {
    FakeWebSocket.reset();
    const runtime = makeClientRuntime();
    try {
      const connected = Promise.withResolvers<void>();
      const socketStarted = nextSocket();
      const jobId = "018f35a0-1d83-7d2b-aabb-ccddeeff0011";
      type Job = ReturnType<Parameters<ServerEventCache["updateJob"]>[1]>;
      const jobs = new Map<string, Job>();
      runtime.serverEvents.listen({
        profile,
        onConnected: () => connected.resolve(),
        newNonce: () => "synthetic-nonce",
        webSocketCtor: FakeWebSocket,
        http: { fetch: async () => ticket(1) },
        cache: {
          invalidate() {},
          invalidateDraft() {},
          setSession() {},
          clearPrivate() {},
          updateJob(key, update) {
            const id = String(key.at(-1));
            jobs.set(id, update(jobs.get(id)));
          },
        },
      });
      const socket = await socketStarted;
      socket.receiveReady();
      await connected.promise;
      for (const event of [
        { type: "server.status.changed", status: "ready" },
        {
          type: "job.created",
          job: {
            id: jobId,
            type: "backup.create",
            status: "running",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
        { type: "job.failed", jobId, error: { code: "JOB_ERROR", message: "Falhou." } },
      ]) {
        socket.receive({ type: "server.event", event });
      }
      expect(runtime.atoms.get(serverConnectionAtom)).toMatchObject({
        status: "connected",
        serverOk: true,
      });
      expect(jobs.get(jobId)).toMatchObject({ status: "failed", error: "Falhou." });
    } finally {
      await runtime.dispose();
    }
  });
});

class FakeWebSocket {
  static readonly OPEN = 1;
  static last: FakeWebSocket | null = null;
  static onOpen: ((socket: FakeWebSocket) => void) | undefined;

  readonly sent: string[] = [];
  readonly closes: Array<{ code: number | undefined; reason: string | undefined }> = [];
  readyState = FakeWebSocket.OPEN;
  private readonly listeners = new Map<string, Array<(event: ConnectionSocketEvent) => void>>();

  constructor(
    _url: string | URL,
    readonly protocols: string[],
  ) {
    FakeWebSocket.last = this;
    queueMicrotask(() => {
      this.emit("open", {});
      FakeWebSocket.onOpen?.(this);
    });
  }

  static reset(): void {
    FakeWebSocket.last = null;
    FakeWebSocket.onOpen = undefined;
  }

  addEventListener(name: string, listener: (event: ConnectionSocketEvent) => void): void {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), listener]);
  }

  send(message: string): void {
    this.sent.push(message);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
    this.readyState = 2;
    queueMicrotask(() => {
      this.readyState = 3;
      this.emit("close", code === undefined ? {} : { code });
    });
  }

  receive(message: unknown): void {
    this.emit("message", { data: JSON.stringify(message) });
  }

  emit(name: string, event: { data?: unknown; code?: number }): void {
    for (const listener of this.listeners.get(name) ?? []) {
      listener({ type: name, ...event });
    }
  }

  receiveReady(): void {
    for (const message of [
      { type: "connection.ready", protocolVersion: 2 },
      {
        type: "session.status",
        session: {
          authenticated: true,
          user: {
            id: "018f35a0-1d83-7d2b-aabb-ccddeeff0011",
            name: "Synthetic",
            email: "websocket-test@example.invalid",
            crm: null,
            specialty: null,
            role: "admin",
            hasPin: false,
            pinLocked: false,
            pinAttemptsRemaining: 5,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      },
      {
        type: "server.status",
        status: { ok: true, databaseEncrypted: true, time: "2026-01-01T00:00:00.000Z" },
      },
    ]) {
      this.receive(message);
    }
  }
}

function nextSocket() {
  const opened = Promise.withResolvers<FakeWebSocket>();
  FakeWebSocket.onOpen = opened.resolve;
  return opened.promise;
}

function token(number: number) {
  return String(number).padStart(43, "A");
}

function ticket(number: number) {
  return Response.json({ ticket: token(number), expiresAt: "2026-01-01T00:00:00.000Z" });
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
it.each(["ticket refusal", "policy close", "session loss"] as const)(
  "%s blocks automatic retries until an explicit stop and start",
  async (failure) => {
    FakeWebSocket.reset();
    let requested = 0;
    const events: ServerRuntimeEvent[] = [];
    const statuses: string[] = [];
    const rejected = Promise.withResolvers<void>();
    const supervisor = createConnectionSupervisor({
      profile,
      onEvent: (event) => events.push(event),
      onStatus: (status) => {
        statuses.push(status);
        if (status === "auth-error") rejected.resolve();
      },
      webSocketCtor: FakeWebSocket,
      http: {
        fetch: async () => {
          requested++;
          return failure === "ticket refusal" && requested === 1
            ? new Response(null, { status: 401 })
            : ticket(requested);
        },
      },
      reconnectBaseMs: 1,
    });

    try {
      if (failure === "ticket refusal") {
        supervisor.start();
      } else {
        const opened = nextSocket();
        supervisor.start();
        const socket = await opened;
        if (failure === "policy close") {
          socket.emit("close", { code: 1008 });
        } else {
          socket.receive({ type: "session.status", session: { authenticated: false, user: null } });
          socket.receiveReady();
          socket.emit("error", {});
        }
      }
      await rejected.promise;
      supervisor.start();
      await flush();
      expect(requested).toBe(1);
      expect(statuses).toEqual(["connecting", "auth-error"]);
      expect(supervisor.getStatus()).toBe("auth-error");
      expect(events).toEqual([
        { type: "session.status", session: { authenticated: false, user: null } },
      ]);

      supervisor.stop();
      const restarted = nextSocket();
      supervisor.start();
      const socket = await restarted;
      expect(socket.protocols).toEqual([webSocketTicketProtocol + token(2)]);
      socket.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");
    } finally {
      supervisor.stop();
    }
  },
);

it("cancels the pending ticket when a connection is stopped", async () => {
  FakeWebSocket.reset();
  const requested = Promise.withResolvers<AbortSignal>();
  const response = Promise.withResolvers<Response>();
  const supervisor = createConnectionSupervisor({
    profile,
    webSocketCtor: FakeWebSocket,
    http: {
      fetch: (_, input) => {
        if (!input?.signal) throw new Error("Expected abortable ticket request");
        requested.resolve(input.signal);
        return response.promise;
      },
    },
  });
  supervisor.start();
  const signal = await requested.promise;
  supervisor.stop();
  expect(signal.aborted).toBe(true);
  response.resolve(ticket(1));
  await flush();
  expect(FakeWebSocket.last).toBeNull();
  expect(supervisor.getStatus()).toBe("offline");
});

describe("connection supervisor liveness and probeNow", () => {
  it("detects a silently dead OPEN socket when heartbeat pong times out and reconnects", async () => {
    FakeWebSocket.reset();
    let minted = 0;
    const statuses: string[] = [];
    const supervisor = createConnectionSupervisor({
      profile,
      onStatus: (status) => statuses.push(status),
      webSocketCtor: FakeWebSocket,
      http: { fetch: async () => ticket(++minted) },
      reconnectBaseMs: 50,
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 40,
      newNonce: () => "nonce-dead",
    });
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const firstOpened = nextSocket();
      supervisor.start();
      const first = await firstOpened;
      first.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");

      mock.timers.tick(99);
      expect(first.sent).toHaveLength(1);
      mock.timers.tick(1);
      expect(first.sent.at(-1)).toBe(JSON.stringify({ type: "ping", nonce: "nonce-dead" }));

      mock.timers.tick(39);
      expect(supervisor.getStatus()).toBe("connected");
      expect(first.closes).toEqual([]);

      mock.timers.tick(1);
      expect(first.closes).toEqual([{ code: 4001, reason: "Sem resposta do servidor." }]);
      expect(supervisor.getStatus()).toBe("reconnecting");

      // Late frames from the dead socket must be ignored.
      first.receive({ type: "pong", nonce: "nonce-dead" });
      expect(supervisor.getStatus()).toBe("reconnecting");

      const secondOpened = nextSocket();
      mock.timers.tick(50);
      const second = await secondOpened;
      expect(second.protocols).toEqual([webSocketTicketProtocol + token(2)]);
      second.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");
      expect(statuses).toEqual([
        "connecting",
        "connected",
        "reconnecting",
        "reconnecting",
        "connected",
      ]);
    } finally {
      supervisor.stop();
      mock.timers.reset();
    }
  });

  it("probeNow confirms a healthy socket without churn and replaces an unresponsive socket quickly", async () => {
    FakeWebSocket.reset();
    let minted = 0;
    let nonceCount = 0;
    const supervisor = createConnectionSupervisor({
      profile,
      webSocketCtor: FakeWebSocket,
      http: { fetch: async () => ticket(++minted) },
      reconnectBaseMs: 5_000,
      heartbeatIntervalMs: 30_000,
      heartbeatTimeoutMs: 10_000,
      probeTimeoutMs: 60,
      newNonce: () => `probe-${++nonceCount}`,
    });
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const firstOpened = nextSocket();
      supervisor.start();
      const first = await firstOpened;
      first.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");

      // Healthy socket responds to probeNow with pong: duplicate probeNow while awaiting sends only 1 ping.
      const sentBeforeProbe = first.sent.length;
      supervisor.probeNow();
      supervisor.probeNow();
      expect(first.sent.length - sentBeforeProbe).toBe(1);
      expect(first.sent.at(-1)).toBe(JSON.stringify({ type: "ping", nonce: "probe-1" }));
      first.receive({ type: "pong", nonce: "probe-1" });
      mock.timers.tick(100);
      expect(first.closes).toEqual([]);
      expect(minted).toBe(1);
      expect(supervisor.getStatus()).toBe("connected");

      // Inbound server events reset the idle heartbeat timer without sending spurious pings.
      mock.timers.tick(20_000);
      first.receive({
        type: "server.event",
        event: {
          type: "audit.appended",
          auditEventId: "018f35a0-1d83-7d2b-aabb-ccddeeff0022",
        },
      });
      mock.timers.tick(20_000);
      expect(first.sent.length - sentBeforeProbe).toBe(1);

      // Unresponsive socket times out on probeNow and enters backoff.
      supervisor.probeNow();
      expect(first.sent.at(-1)).toBe(JSON.stringify({ type: "ping", nonce: "probe-3" }));
      mock.timers.tick(60);
      expect(first.closes).toEqual([{ code: 4001, reason: "Sem resposta do servidor." }]);
      expect(supervisor.getStatus()).toBe("reconnecting");

      // Calling probeNow during backoff cancels the 5s wait and retries immediately.
      const secondOpened = nextSocket();
      supervisor.probeNow();
      const second = await secondOpened;
      expect(minted).toBe(2);
      second.receiveReady();
      expect(supervisor.getStatus()).toBe("connected");
    } finally {
      supervisor.stop();
      mock.timers.reset();
    }
  });

  it("probeNow does not retry automatically after terminal auth-error", async () => {
    FakeWebSocket.reset();
    let requested = 0;
    const refused = Promise.withResolvers<void>();
    const supervisor = createConnectionSupervisor({
      profile,
      onStatus: (status) => {
        if (status === "auth-error") refused.resolve();
      },
      webSocketCtor: FakeWebSocket,
      http: {
        fetch: async () => {
          requested++;
          return new Response(null, { status: 401 });
        },
      },
    });
    try {
      supervisor.start();
      await refused.promise;
      supervisor.probeNow();
      await flush();
      expect(requested).toBe(1);
      expect(supervisor.getStatus()).toBe("auth-error");
    } finally {
      supervisor.stop();
    }
  });
});
