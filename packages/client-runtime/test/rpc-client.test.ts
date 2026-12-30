import { describe, expect, it } from "bun:test";
import { ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { createAgendaOperations } from "../src/operations/agenda";
import { createRpcClient, readJson } from "../src/rpc/index";
import { createNativeVaultClient } from "../src/rpc/native-vault";

describe("RPC client", () => {
  it("waits for the vault integrity check while retaining the ordinary session deadline", async () => {
    const runtime = ManagedRuntime.make(TestClock.layer());
    const received = Promise.withResolvers<void>();
    const signals = new Map<string, AbortSignal>();
    const client = createNativeVaultClient("http://127.0.0.1", {
      run: runtime.runPromise,
      fetch: (url, init) =>
        new Promise<Response>((_, reject) => {
          const signal = init?.signal;
          if (!signal) throw new Error("Missing abort signal");
          signals.set(
            new URL(typeof url === "string" || url instanceof URL ? url : url.url).pathname,
            signal,
          );
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          if (signals.size === 5) received.resolve();
        }),
    });
    try {
      const requests = Promise.allSettled([
        client.session(),
        client.unlock("synthetic"),
        client.unlockOs(),
        client.unlockRecovery({ recoveryKey: "synthetic", newMasterPassword: "synthetic" }),
        client.lock(),
      ]);
      await received.promise;
      await runtime.runPromise(TestClock.adjust("16 seconds"));
      for (const [path, signal] of signals) expect(signal.aborted).toBe(path === "/api/session");
      await runtime.runPromise(TestClock.adjust("15 minutes"));
      expect((await requests).every((result) => result.status === "rejected")).toBe(true);
      expect([...signals.values()].every((signal) => signal.aborted)).toBe(true);
    } finally {
      await runtime.dispose();
    }
  });

  it("uses the current base URL, path parameters, query, body, and credentials", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    let baseUrl = "http://127.0.0.1:8787";
    const client = createRpcClient(() => baseUrl, {
      fetch: async (url, init) => {
        requests.push({
          url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
          init: init ?? {},
        });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    await expect(
      client.api.patients[":id"].$patch({
        param: { id: "patient-1" },
        query: { view: "summary" },
        json: { fullName: "Ada" },
      }),
    ).resolves.toEqual({ ok: true });

    baseUrl = "http://pluma.local:8787";
    await client.api.settings.$put({ json: { enabled: true } });

    expect(requests[0]?.url).toBe("http://127.0.0.1:8787/api/patients/patient-1?view=summary");
    expect(requests[0]?.init.credentials).toBe("include");
    expect(requests[0]?.init.method).toBe("PATCH");
    expect(requests[1]?.url).toBe("http://pluma.local:8787/api/settings");
    expect(requests[1]?.init.method).toBe("PUT");
  });

  it("reads bounded calendar pages on old and new hubs, without returning mixed access or duplicate rows", async () => {
    const baseUrl = "http://127.0.0.1";
    const startsFrom = "2026-11-01T00:00:00Z";
    const startsBefore = "2026-12-01T00:00:00Z";
    const rows = Array.from({ length: 449 }, () => ({
      id: crypto.randomUUID(),
      patientId: null,
      patientName: "Sintético",
      startsAt: startsFrom,
      durationMinutes: 30,
      reason: "",
      status: "scheduled",
      statusReason: "",
      notes: "",
      createdAt: startsFrom,
      updatedAt: startsFrom,
    }));
    let modern = true;
    let epoch = 1;
    let rotateAtPageTwo = false;
    const offsets: number[] = [];
    const rpc = createRpcClient(baseUrl, {
      fetch: (url) => {
        const params = new URL(typeof url === "string" || url instanceof URL ? url : url.url)
          .searchParams;
        const offset = Number(params.get("offset"));
        offsets.push(offset);
        if (offset && rotateAtPageTwo) epoch++;
        const limit = Number(params.get(modern ? "windowLimit" : "limit"));
        return Promise.resolve(
          Response.json({ appointments: rows.slice(offset, offset + limit), total: rows.length }),
        );
      },
    });
    const agenda = createAgendaOperations(rpc, { baseUrl, accessEpoch: () => epoch });
    const load = () => agenda.listCalendarAppointments({ startsFrom, startsBefore });
    await expect(agenda.listCalendarAppointments({ startsFrom })).rejects.toThrow();
    expect(offsets).toEqual([]);
    expect((await load()).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(offsets.splice(0)).toEqual([0]);

    modern = false;
    rows[100] = rows[99]!;
    expect((await load()).map((r) => r.id)).toEqual(Array.from(new Set(rows.map((r) => r.id))));
    expect(offsets.splice(0)).toEqual([0, 100, 200, 300, 400]);

    rotateAtPageTwo = true;
    await expect(load()).rejects.toMatchObject({ status: 409 });
    expect(offsets).toEqual([0, 100]);
  });

  it("normalizes HTTP and malformed-response errors", async () => {
    const client = createRpcClient("http://127.0.0.1:8787", {
      fetch: async () =>
        new Response(JSON.stringify({ ok: false, error: "Sessão encerrada." }), { status: 401 }),
    });

    await expect(client.api.session.$get()).rejects.toMatchObject({
      _tag: "TransportError",
      status: 401,
      message: "Sessão encerrada.",
    });
    await expect(readJson(new Response("<html>", { status: 200 }))).rejects.toMatchObject({
      _tag: "TransportError",
      status: 200,
      message: "Resposta inválida do servidor.",
    });
    const disconnected = createRpcClient("http://127.0.0.1:8787", {
      fetch: async () =>
        new Response(new ReadableStream({ start: (body) => body.error(new TypeError("EOF")) })),
    });
    await expect(disconnected.api.session.$get()).rejects.toMatchObject({
      _tag: "TransportError",
      status: 0,
    });
  });
});

it("accepts the lock acknowledgement after access ends at the same endpoint", async () => {
  let epoch = 0;
  const pending = Promise.withResolvers<Response>();
  const client = createRpcClient("http://127.0.0.1:8787", {
    accessEpoch: () => epoch,
    fetch: () => pending.promise,
  });
  const locked = client.api.auth["lock-session"].$post({ json: {} });
  epoch++;
  pending.resolve(Response.json({ ok: true }));
  await expect(locked).resolves.toEqual({ ok: true });
});
it("refuses late private results after the access epoch changes", async () => {
  let epoch = 0,
    finish: (() => void) | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      finish = () => {
        controller.enqueue(
          new TextEncoder().encode(JSON.stringify({ notes: "SYNTHETIC_LATE_PRIVATE_DATA" })),
        );
        controller.close();
      };
    },
  });
  const client = createRpcClient("http://127.0.0.1:8787", {
    accessEpoch: () => epoch,
    fetch: async () => new Response(stream),
  });
  const result = client.api.patients.$get();
  epoch++;
  finish?.();
  await expect(result).rejects.toMatchObject({ status: 409 });
});

it("distinguishes intentional request cancellation from secure connection loss", async () => {
  const controller = new AbortController();
  const started = Promise.withResolvers<void>();
  const client = createRpcClient("http://127.0.0.1:8787", {
    fetch: (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Missing signal");
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        started.resolve();
      }),
  });
  const pending = client.api.session.$get({ signal: controller.signal });
  const result = pending.then(
    () => null,
    (error: unknown) => error,
  );
  await started.promise;
  controller.abort();
  expect(await result).toMatchObject({
    name: "AbortError",
    message: "Operação cancelada.",
  });
});
