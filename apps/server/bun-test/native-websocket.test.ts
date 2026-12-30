import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import {
  clinicalFormDraftOutputSchema,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { afterEach, expect, spyOn, test } from "bun:test";
import { Effect, Schema } from "effect";
import { EventBusService } from "@pluma/server-runtime/events";
import { userListOutputSchema } from "@pluma/contracts/auth";
import { serverWebSocketMessageSchema, webSocketTicketPath } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import {
  createNativeHttpFixture,
  issueWebSocketProtocol,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";
import { WebSocket } from "ws";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [],
  sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  const results = await Promise.allSettled(fixtures.splice(0).map((entry) => entry.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});
async function fixture() {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  return api;
}
function cookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}
async function connection(
  api: Awaited<ReturnType<typeof fixture>>,
  credentials: string,
  origin = api.origin,
  protocols?: string[],
  path = "/ws",
) {
  const socket = new WebSocket(
    api.origin.replace("http:", "ws:") + path,
    protocols ?? [await issueWebSocketProtocol(api.origin, credentials)],
    { headers: { Cookie: credentials, Origin: origin } },
  );
  sockets.push(socket);
  const messages: ServerWebSocketMessage[] = [];
  const waiters = new Set<(message: ServerWebSocketMessage) => void>();
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    socket.addEventListener("close", resolve, { once: true }),
  );
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") throw new Error("Expected a text WebSocket frame");
    const message = Schema.decodeUnknownSync(serverWebSocketMessageSchema)(JSON.parse(event.data));
    messages.push(message);
    for (const callback of waiters) callback(message);
  });
  const opened = new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener(
      "error",
      () => reject(new Error("Synthetic websocket upgrade refused")),
      { once: true },
    );
  });
  await opened;
  const wait = (
    predicate: (message: ServerWebSocketMessage) => boolean,
  ): Promise<ServerWebSocketMessage> => {
    const saved = messages.find(predicate);
    if (saved) return Promise.resolve(saved);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(callback);
        reject(new Error("Synthetic websocket message deadline"));
      }, 5000);
      const callback = (message: ServerWebSocketMessage) => {
        if (predicate(message)) {
          clearTimeout(timer);
          waiters.delete(callback);
          resolve(message);
        }
      };
      waiters.add(callback);
    });
  };
  socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
  await wait((message) => message.type === "connection.ready");
  return { socket, messages, closed, wait };
}

test("native WebSocket authenticates a real session and only broadcasts committed, permitted metadata", async () => {
  const api = await fixture();
  const owner = await connection(api, api.cookie);
  expect(owner.messages[0]?.type).toBe("connection.ready");
  const patient = await api.patient();
  const changed = await owner.wait(
    (message) =>
      message.type === "server.event" &&
      message.event.type === "record.changed" &&
      message.event.entityId === patient.id,
  );
  expect(changed.type).toBe("server.event");
  expect((await api.send("/api/patients/" + patient.id)).status).toBe(200);
  expect(JSON.stringify(owner.messages)).not.toContain(patient.fullName);
  const account = {
    name: "Leitora WebSocket",
    email: "socket-viewer@example.invalid",
    password: "SYNTHETIC_WS_VIEWER_PASSWORD",
    role: "viewer",
  };
  const created = await api.send("/api/users", "POST", account);
  expect(created.status).toBe(201);
  const viewerId = Schema.decodeUnknownSync(userListOutputSchema)(await created.json()).users[0]!
    .id;
  const viewerLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: account.email, password: account.password },
    "",
  );
  const viewer = await connection(api, cookie(viewerLogin));
  expect(
    (await api.send("/api/vault/security", "PATCH", { inactivityTimeoutMinutes: 5 })).status,
  ).toBe(200);
  await Promise.all(
    [owner, viewer].map((client) =>
      client.wait(
        (message) =>
          message.type === "server.event" && message.event.type === "vault.security.changed",
      ),
    ),
  );
  expect((await (await api.send("/api/vault/status")).json()).inactivityTimeoutMinutes).toBe(5);
  const auditEventId = crypto.randomUUID();
  await api.runtime.runPromise(
    Effect.gen(function* () {
      yield* (yield* EventBusService).publish({ type: "audit.appended", auditEventId });
    }),
  );
  await owner.wait(
    (message) =>
      message.type === "server.event" &&
      message.event.type === "audit.appended" &&
      message.event.auditEventId === auditEventId,
  );
  viewer.socket.send(JSON.stringify({ type: "ping", nonce: "audience-barrier" }));
  await viewer.wait((message) => message.type === "pong" && message.nonce === "audience-barrier");
  expect(
    viewer.messages.some(
      (message) => message.type === "server.event" && message.event.type === "audit.appended",
    ),
  ).toBe(false);
  expect(
    (
      await api.send("/api/users/" + viewerId + "/reset-password", "POST", {
        newPassword: "SYNTHETIC_WS_REPLACEMENT_PASSWORD",
        reason: "Revogação sintética solicitada",
      })
    ).status,
  ).toBe(200);
  expect((await viewer.closed).code).toBe(1008);
  const viewerSecondLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: account.email, password: "SYNTHETIC_WS_REPLACEMENT_PASSWORD" },
    "",
  );
  const viewerSecondCookie = cookie(viewerSecondLogin);
  const viewerSecond = await connection(api, viewerSecondCookie);
  expect((await api.send("/api/auth/lock-session", "POST", {}, viewerSecondCookie)).status).toBe(
    200,
  );
  expect((await viewerSecond.closed).code).toBe(1008);
  owner.socket.send(JSON.stringify({ type: "ping", nonce: "vault-still-open" }));
  await owner.wait((message) => message.type === "pong" && message.nonce === "vault-still-open");
  expect((await (await api.send("/api/vault/status")).json()).state).toBe("unlocked");
  expect((await api.send("/api/vault/lock", "POST", {})).status).toBe(200);
  expect((await owner.closed).code).toBe(1008);
}, 20000);

test("WebSocket refuses bad credentials, origins, protocols and enforces single-use ticket binding across locks", async () => {
  const api = await fixture();
  const credentials = api.cookie;
  const otherCredentials = cookie(
    await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: api.admin.email, password: api.admin.password },
      "",
    ),
  );
  await expect(connection(api, "", api.origin, [])).rejects.toThrow("upgrade refused");
  const unauthenticated = await api.send(webSocketTicketPath, "POST", { purpose: "events" }, "");
  expect(unauthenticated.status).toBe(401);
  await expect(connection(api, credentials, "http://foreign.invalid")).rejects.toThrow(
    "upgrade refused",
  );
  const badProtocolClient = await connection(api, credentials);
  badProtocolClient.socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 1 }));
  expect((await badProtocolClient.closed).code).toBe(1008);

  const protocol = await issueWebSocketProtocol(api.origin, credentials);
  const alias = api.origin.replace("127.0.0.1", "localhost");
  const wrongRoute = "/ws/encounters/" + crypto.randomUUID();
  await expect(connection(api, credentials, api.origin, [])).rejects.toThrow("upgrade refused");
  await expect(connection(api, "", api.origin, [protocol])).rejects.toThrow("upgrade refused");
  await expect(connection(api, otherCredentials, api.origin, [protocol])).rejects.toThrow(
    "upgrade refused",
  );
  await expect(connection(api, credentials, alias, [protocol])).rejects.toThrow("upgrade refused");
  await expect(connection(api, credentials, api.origin, [protocol], wrongRoute)).rejects.toThrow(
    "upgrade refused",
  );
  const redemptions = await Promise.allSettled([
    connection(api, credentials, api.origin, [protocol]),
    connection(api, credentials, api.origin, [protocol]),
  ]);
  expect(redemptions.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);

  const expired = await issueWebSocketProtocol(api.origin, credentials);
  const afterExpiry = Date.now() + 31_000;
  const now = spyOn(Date, "now").mockReturnValue(afterExpiry);
  try {
    await expect(connection(api, credentials, api.origin, [expired])).rejects.toThrow(
      "upgrade refused",
    );
  } finally {
    now.mockRestore();
  }

  const preLock = await issueWebSocketProtocol(api.origin, credentials);
  expect((await api.send("/api/vault/lock", "POST", {})).ok).toBe(true);
  expect(
    (await api.send("/api/vault/unlock", "POST", { passphrase: nativeSyntheticPassphrase })).ok,
  ).toBe(true);
  await expect(connection(api, credentials, api.origin, [preLock])).rejects.toThrow(
    "upgrade refused",
  );
  const fresh = await connection(api, credentials);
  expect(fresh.messages[0]?.type).toBe("connection.ready");
}, 20000);

test("draft notices reach only their author's clients and reveal no draft contents", async () => {
  const api = await fixture();
  const author = await connection(api, api.cookie);
  const peer = await connection(
    api,
    cookie(
      await api.send(
        "/api/auth/sign-in/password",
        "POST",
        {
          email: api.admin.email,
          password: api.admin.password,
        },
        "",
      ),
    ),
  );
  const account = {
    name: "Outro clínico sintético",
    email: "draft-peer@example.invalid",
    password: "SYNTHETIC_DRAFT_PEER_PASSWORD",
    role: "clinician",
  };
  expect((await api.send("/api/users", "POST", account)).status).toBe(201);
  const outsider = await connection(
    api,
    cookie(
      await api.send(
        "/api/auth/sign-in/password",
        "POST",
        {
          email: account.email,
          password: account.password,
        },
        "",
      ),
    ),
  );
  const auditAccount = { ...account, email: "audit-only@example.invalid", role: "admin" };
  expect((await api.send("/api/users", "POST", auditAccount)).status).toBe(201);
  const auditCookie = cookie(
    await api.send(
      "/api/auth/sign-in/password",
      "POST",
      {
        email: auditAccount.email,
        password: auditAccount.password,
      },
      "",
    ),
  );
  const auditor = await connection(api, auditCookie);
  const patient = await api.patient();
  const response = await api.send("/api/consultations/start", "POST", { patientId: patient.id });
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await response.json(),
  );
  const path = "/api/consultations/" + consultation.id + "/form-drafts/vitals";
  const saved = await api.send(path, "PATCH", {
    expectedRevision: null,
    payload: { note: "SYNTHETIC_DRAFT_CONTENT" },
  });
  const { draft } = Schema.decodeUnknownSync(clinicalFormDraftOutputSchema)(await saved.json());
  if (!draft) throw new Error("Expected synthetic draft");
  const draftEvent = (message: ServerWebSocketMessage) =>
    message.type === "server.event" &&
    message.event.type === "record.changed" &&
    message.event.entityId === consultation.id &&
    message.event.draft;
  for (const client of [author, peer]) {
    const message = await client.wait((m) => Boolean(draftEvent(m)));
    expect(message).toMatchObject({
      event: {
        draft: {
          kind: "clinicalFormDraft",
          formType: "vitals",
          authorUserId: draft.authorUserId,
          revision: draft.revision,
        },
      },
    });
    expect(JSON.stringify(message)).not.toContain("SYNTHETIC_DRAFT_CONTENT");
  }
  const savedAudit = (m: ServerWebSocketMessage) =>
    m.type === "server.event" &&
    m.event.type === "audit.appended" &&
    m.event.auditEventId === draft.revision;
  for (const socket of [author, auditor])
    expect(await socket.wait(savedAudit)).toMatchObject({
      event: { type: "audit.appended", auditEventId: draft.revision },
    });
  expect((await api.send(path, "DELETE", { expectedRevision: draft.revision })).ok).toBe(true);
  await peer.wait((m) => {
    const item = draftEvent(m);
    return !!item && item.revision === null;
  });
  const deletedNotice = await auditor.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "audit.appended" &&
      m.event.auditEventId !== draft.revision,
  );
  if (deletedNotice.type !== "server.event" || deletedNotice.event.type !== "audit.appended")
    throw new Error("Expected deletion audit notice");
  const deletedId = deletedNotice.event.auditEventId;
  expect(deletedNotice.event).toEqual({ type: "audit.appended", auditEventId: deletedId });
  const audit = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (await api.send("/api/audit-events", "GET", undefined, auditCookie)).json(),
  );
  for (const [id, nativeType] of [
    [draft.revision, "ClinicalFormDraftSaved.v1"],
    [deletedId, "ClinicalFormDraftDiscarded.v1"],
  ] as const) {
    expect(audit.auditEvents.find((item) => item.id === id)).toMatchObject({
      actorUserId: draft.authorUserId,
      metadata: { nativeType },
    });
  }
  // This marker traverses the same event stream after the committed deletion.
  await api.runtime.runPromise(
    Effect.flatMap(EventBusService, (events) => events.publish({ type: "vault.security.changed" })),
  );
  await outsider.wait(
    (m) => m.type === "server.event" && m.event.type === "vault.security.changed",
  );
  expect(auditor.messages.some((m) => Boolean(draftEvent(m)))).toBe(false);
  expect(
    outsider.messages.some((m) => m.type === "server.event" && m.event.type === "audit.appended"),
  ).toBe(false);
  expect(outsider.messages.some((m) => Boolean(draftEvent(m)))).toBe(false);
  expect(
    outsider.messages.some(
      (m) =>
        m.type === "server.event" &&
        m.event.type === "record.changed" &&
        m.event.entityId === consultation.id,
    ),
  ).toBe(true);
}, 60000);
