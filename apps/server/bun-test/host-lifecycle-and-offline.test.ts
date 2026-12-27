import { afterEach, expect, test } from "bun:test";
import { websocket } from "@hono/bun";
import { Schema } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { serverWebSocketMessageSchema } from "@pluma/contracts/ws";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import {
  confirmSyntheticDocument,
  prepareSyntheticDocument,
  readActiveSyntheticEditorScope,
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import { createNativeApp } from "../src/native-app";
import {
  createNativeHttpFixture,
  issueWebSocketProtocol,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";

const ShutdownImpactSchema = Schema.Struct({
  totalConnections: Schema.Number,
  remoteConnections: Schema.Number,
  distinctSessions: Schema.Number,
  distinctUsers: Schema.Number,
  encounterConnections: Schema.Number,
  activeRecordings: Schema.Number,
  activeJobs: Schema.Number,
});
type ShutdownImpact = Schema.Schema.Type<typeof ShutdownImpactSchema>;

function rawSocketText(data: unknown): string {
  if (typeof data === "string") return data;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  throw new Error("Unexpected WebSocket payload type");
}

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const sockets: WebSocket[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const cleanup of cleanups.splice(0)) await cleanup();
  const results = await Promise.allSettled(fixtures.splice(0).map((entry) => entry.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});

function sessionCookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

async function openSocket(
  origin: string,
  credentials: string,
  path: string,
  target: { purpose: "events" } | { purpose: "encounter"; encounterId: string },
) {
  const protocol = await issueWebSocketProtocol(origin, credentials, target);
  const socket = new WebSocket(origin.replace("http:", "ws:") + path, [protocol], {
    headers: { Origin: origin, Cookie: credentials },
  });
  sockets.push(socket);
  const closed = new Promise<void>((resolve) =>
    socket.addEventListener("close", () => resolve(), { once: true }),
  );
  const ready = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("WebSocket refused")), { once: true });
  });
  await ready;
  if (target.purpose === "events") {
    const acknowledged = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("connection.ready timeout")), 5000);
      socket.on("message", (data) => {
        const message = Schema.decodeUnknownSync(serverWebSocketMessageSchema)(
          JSON.parse(rawSocketText(data)),
        );
        if (message.type === "connection.ready") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
    await acknowledged;
  } else {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("encounter ready timeout")), 5000);
      socket.on("message", (data, isBinary) => {
        if (isBinary) return;
        const parsed: unknown = JSON.parse(rawSocketText(data));
        if (parsed && typeof parsed === "object" && "type" in parsed && parsed.type === "ready") {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  }
  return { socket, closed };
}

async function waitForImpact(url: string, predicate: (impact: ShutdownImpact) => boolean) {
  const deadline = Date.now() + 3000;
  let last: ShutdownImpact = {
    totalConnections: 0,
    remoteConnections: 0,
    distinctSessions: 0,
    distinctUsers: 0,
    encounterConnections: 0,
    activeRecordings: 0,
    activeJobs: 0,
  };
  while (Date.now() < deadline) {
    const response = await fetch(url, { headers: { "Cache-Control": "no-store" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    last = Schema.decodeUnknownSync(ShutdownImpactSchema)(await response.json());
    if (predicate(last)) return last;
    await Bun.sleep(25);
  }
  throw new Error(`Timed out waiting for shutdown-impact state, last=${JSON.stringify(last)}`);
}

test("GET /api/desktop/shutdown-impact restricts to loopback, omits PII, and tracks WS connections", async () => {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  const impactUrl = api.origin + "/api/desktop/shutdown-impact";

  const spoofed = await fetch(impactUrl, {
    headers: { "X-Forwarded-For": "192.0.2.25" },
  });
  expect(spoofed.status).toBe(403);

  const initial = await waitForImpact(
    impactUrl,
    (data) => data["totalConnections"] === 0 && data["activeJobs"] === 0,
  );
  expect(initial).toEqual({
    totalConnections: 0,
    remoteConnections: 0,
    distinctSessions: 0,
    distinctUsers: 0,
    encounterConnections: 0,
    activeRecordings: 0,
    activeJobs: 0,
  });

  const patient = await api.patient("93541134780");
  const startRes = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  expect(startRes.status).toBe(201);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await startRes.json(),
  );

  const secondLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: api.admin.email, password: api.admin.password },
    "",
  );
  const secondCookie = sessionCookie(secondLogin);

  const eventsA = await openSocket(api.origin, api.cookie, "/ws", { purpose: "events" });
  const eventsB = await openSocket(api.origin, secondCookie, "/ws", { purpose: "events" });
  const encounterB = await openSocket(
    api.origin,
    secondCookie,
    `/ws/encounters/${consultation.id}`,
    { purpose: "encounter", encounterId: consultation.id },
  );

  const active = await waitForImpact(
    impactUrl,
    (data) =>
      data["totalConnections"] === 3 &&
      data["distinctSessions"] === 2 &&
      data["distinctUsers"] === 1 &&
      data["encounterConnections"] === 1,
  );
  expect(active).toEqual({
    totalConnections: 3,
    remoteConnections: 0,
    distinctSessions: 2,
    distinctUsers: 1,
    encounterConnections: 1,
    activeRecordings: 0,
    activeJobs: 0,
  });
  const serialized = JSON.stringify(active);
  expect(serialized).not.toContain(patient.fullName);
  expect(serialized).not.toContain(api.admin.name);
  expect(serialized).not.toContain(api.admin.email);

  eventsA.socket.close();
  eventsB.socket.close();
  encounterB.socket.close();
  await Promise.all([eventsA.closed, eventsB.closed, encounterB.closed]);

  await waitForImpact(impactUrl, (data) => data["totalConnections"] === 0);

  expect((await api.send("/api/vault/lock", "POST", {})).status).toBe(200);
  const locked = await waitForImpact(
    impactUrl,
    (data) => data["totalConnections"] === 0 && data["activeJobs"] === 0,
  );
  expect(locked["activeJobs"]).toBe(0);
}, 20000);

test("remote WebSocket connections increment remoteConnections in shutdown-impact", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-remote-impact-"));
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"));
  let remoteClient = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, listener) => app.fetch(request, listener),
    websocket: { ...websocket, maxPayloadLength: 256 * 1024 },
  });
  const origin = server.url.origin;
  const app = createNativeApp({
    runtime,
    baseUrl: origin,
    webOrigin: origin,
    resolveClientIp: () => (remoteClient ? "100.64.0.42" : "127.0.0.1"),
  });
  cleanups.push(async () => {
    try {
      await server.stop(true);
    } finally {
      try {
        await runtime.dispose();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });

  const post = (path: string, body: unknown, cookie = "") =>
    fetch(origin + path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify(body),
    });

  expect((await post("/api/vault/create", { passphrase: nativeSyntheticPassphrase })).status).toBe(
    201,
  );
  const admin = {
    name: "Admin Remoto Sintético",
    email: "remote-admin@example.invalid",
    password: "SYNTHETIC_REMOTE_PASSWORD_9f12",
  };
  expect((await post("/api/setup/admin", admin)).status).toBe(201);
  const login = await post("/api/auth/sign-in/password", {
    email: admin.email,
    password: admin.password,
  });
  const cookie = sessionCookie(login);

  remoteClient = true;
  const denied = await fetch(origin + "/api/desktop/shutdown-impact");
  expect(denied.status).toBe(403);
  const ws = await openSocket(origin, cookie, "/ws", { purpose: "events" });

  remoteClient = false;
  const impact = await waitForImpact(
    origin + "/api/desktop/shutdown-impact",
    (data) => data["totalConnections"] === 1 && data["remoteConnections"] === 1,
  );
  expect(impact["remoteConnections"]).toBe(1);
  ws.socket.close();
  await ws.closed;
}, 20000);

test("full password login and manual clinical flow succeeds with zero third-party network calls", async () => {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  const realFetch = globalThis.fetch;
  const blockedUrls: string[] = [];
  const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const hostname = new URL(raw).hostname;
      if (!allowedHosts.has(hostname)) {
        blockedUrls.push(raw);
        throw new Error(`Blocked third-party fetch: ${raw}`);
      }
      return realFetch(input, init);
    },
    { preconnect: realFetch.preconnect },
  );

  try {
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: api.admin.email, password: api.admin.password },
      "",
    );
    expect(login.status).toBe(200);
    const cookie = sessionCookie(login);

    const patientRes = await api.send(
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Offline Sintético",
          documentId: "93541134780",
          dateOfBirth: "1988-05-12",
          sexGender: "not_disclosed",
        },
      },
      cookie,
    );
    expect(patientRes.status).toBe(201);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await patientRes.json(),
    );

    const startRes = await api.send(
      "/api/consultations/start",
      "POST",
      { patientId: patient.id },
      cookie,
    );
    expect(startRes.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await startRes.json(),
    );

    const patchRes = await api.send(
      `/api/consultations/${consultation.id}`,
      "PATCH",
      {
        expectedUpdatedAt: consultation.updatedAt,
        reasonForEncounter: "Cefaleia tensional leve",
        assessment: "Cefaleia primária sem sinais de alarme",
        plan: "Analgesia simples e orientações de retorno",
        plainTextNotes: "Paciente orientado offline sem serviços externos.",
      },
      cookie,
    );
    expect(patchRes.status).toBe(200);
    const { consultation: updated } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await patchRes.json(),
    );

    const vitalsRes = await api.send(
      "/api/vital-signs",
      "POST",
      {
        patientId: patient.id,
        consultationId: consultation.id,
        bloodPressure: "120/80",
        heartRateBpm: 72,
      },
      cookie,
    );
    expect(vitalsRes.status).toBe(201);

    const sendAsUser = (path: string, method = "GET", body?: unknown) =>
      api.send(path, method, body, cookie);
    const editorScope = await readActiveSyntheticEditorScope(
      sendAsUser,
      patient.id,
      consultation.id,
      "prescription",
    );
    const prepared = requireReviewableDocument(
      await prepareSyntheticDocument(sendAsUser, {
        target: { operation: "create" },
        editorScope,
        mode: "clinical_record",
        content: syntheticPrescriptionContent({
          medications: [
            {
              medicationName: "Dipirona",
              dosage: "500 mg",
              route: "oral",
              frequency: "de 6/6h se dor",
              duration: "3 dias",
              quantity: "1 caixa",
            },
          ],
        }),
      }),
    );
    const reviewedWarnings = syntheticReviewWarnings(prepared);
    const issued = await confirmSyntheticDocument(sendAsUser, prepared, {
      requestId: crypto.randomUUID(),
      ...(reviewedWarnings.length > 0
        ? {
            warningOverride: {
              acknowledged: true,
              reviewedWarnings,
              reason: "Revisão clínica sintética offline",
            },
          }
        : {}),
    });
    expect(issued.kind).toBe("prescription");
    expect(issued.entity.id.length).toBeGreaterThan(0);

    const completeRes = await api.send(
      `/api/consultations/${consultation.id}/complete`,
      "POST",
      { expectedUpdatedAt: updated.updatedAt },
      cookie,
    );
    expect(completeRes.status).toBe(200);
    expect(blockedUrls).toEqual([]);
  } finally {
    globalThis.fetch = realFetch;
  }
}, 20000);
