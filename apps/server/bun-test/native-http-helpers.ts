import { isPatientOverviewSummaryPath } from "../src/bun-listener";
import { Effect, Schema } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeNativeRuntime } from "@medsuite/server-runtime/native-runtime";
import { EncounterCollaboration } from "@medsuite/server-runtime/encounter-collaboration";
import { plainNoteField } from "@medsuite/realtime-sync/browser";
import type { NativeActor } from "@medsuite/contracts/native-patient";
import * as Y from "yjs";
import { WebSocket } from "ws";
import { encounterBinaryKind } from "@medsuite/contracts/realtime/protocol";
import { VaultLifecycleService } from "@medsuite/server-runtime/vault";
import type { DecodedFact } from "@medsuite/vault-store";
import { NativePatientOutputSchema } from "@medsuite/contracts/native-patient";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
  type WebSocketTicketTarget,
} from "@medsuite/contracts/ws";
import { createNativeApp } from "../src/native-app";
import { websocket } from "@hono/bun";
import { restoreNativeCopy } from "../src/native-maintenance";

export const nativeSyntheticPassphrase = "SYNTHETIC_NATIVE_FULL_HTTP_RECOVERY_73e4";

export async function openSyntheticNote(
  runtime: ReturnType<typeof makeNativeRuntime>,
  actor: NativeActor,
  encounterId: string,
) {
  const doc = new Y.Doc();
  const room = await runtime.runPromise(
    Effect.gen(function* () {
      const collaboration = yield* EncounterCollaboration;
      const scope = yield* collaboration.check(actor, encounterId, true);
      return yield* collaboration.joinRoom(actor, scope, {
        clientId: doc.clientID,
        deviceKind: "desktop",
        send: () => {},
      });
    }),
  );
  Y.applyUpdate(doc, room.diff.payload);
  const fixturePayloads = doc.getMap<string>("synthetic-snapshot-payload");
  return {
    text: () => doc.getText(plainNoteField).toString(),
    stateBytes: room.diff.payload.byteLength,
    payload: (key: string) => fixturePayloads.get(key),
    append: async (text: string, payload?: { key: string; value: string }) => {
      const note = doc.getText(plainNoteField);
      note.insert(note.length, text);
      if (payload) fixturePayloads.set(payload.key, payload.value);
      await runtime.runPromise(room.applyUpdate(Y.encodeStateAsUpdate(doc)));
    },
    close: async () => {
      doc.destroy();
      await runtime.runPromise(room.disconnect());
    },
  };
}

export async function issueWebSocketProtocol(
  origin: string,
  credentials: string,
  target: WebSocketTicketTarget = { purpose: "events" },
) {
  const response = await fetch(origin + webSocketTicketPath, {
    method: "POST",
    headers: { Origin: origin, Cookie: credentials, "Content-Type": "application/json" },
    body: JSON.stringify(target),
  });
  if (response.status !== 201) throw new Error("Synthetic WebSocket ticket issuance refused");
  if (response.headers.get("cache-control") !== "no-store")
    throw new Error("Synthetic WebSocket ticket response is cacheable");
  const ticket = Schema.decodeUnknownSync(webSocketTicketSchema)(await response.json());
  return webSocketTicketProtocol + ticket.ticket;
}

export async function readEncounterSocketStateSize(
  origin: string,
  cookie: string,
  encounterId: string,
) {
  const protocol = await issueWebSocketProtocol(origin, cookie, {
    purpose: "encounter",
    encounterId,
  });
  const url = new URL(`/ws/encounters/${encounterId}`, origin);
  url.protocol = "ws:";
  const socket = new WebSocket(url, [protocol], { headers: { Origin: origin, Cookie: cookie } });
  const deadline = AbortSignal.timeout(5000);
  try {
    return await new Promise<number>((resolve, reject) => {
      deadline.addEventListener(
        "abort",
        () => reject(new Error("Timed out reopening the Yjs room")),
        { once: true },
      );
      socket.once("error", reject);
      socket.once("close", () => reject(new Error("Yjs socket closed before sync")));
      socket.once("open", () =>
        socket.send(
          JSON.stringify({
            version: 1,
            type: "join",
            clientId: crypto.getRandomValues(new Uint32Array(1))[0],
            deviceKind: "desktop",
          }),
        ),
      );
      socket.on("message", (data, isBinary) => {
        if (isBinary && Buffer.isBuffer(data) && data[0] === encounterBinaryKind.syncStep2)
          resolve(data.byteLength - 1);
      });
    });
  } finally {
    socket.close();
  }
}

export async function createNativeHttpFixture(
  options?: Parameters<typeof makeNativeRuntime>[1],
  seed?: { snapshot: string; passphrase: string },
  signing?: {
    configuration: NonNullable<Parameters<typeof createNativeApp>[0]["vidaasConfiguration"]>;
    crm: string;
    localSigningAdapter?: NonNullable<Parameters<typeof createNativeApp>[0]["localSigningAdapter"]>;
  },
  tls?: { cert: string; key: string; ca: string },
) {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-full-http-"));
  const vaultPath = join(directory, "clinic.pepvault");
  try {
    if (seed) await restoreNativeCopy(seed.snapshot, vaultPath, { passphrase: seed.passphrase });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const runtime = makeNativeRuntime(vaultPath, options);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    ...(tls ? { tls: { cert: tls.cert, key: tls.key } } : {}),
    fetch: (request, listener) => {
      if (request.method === "POST" && isPatientOverviewSummaryPath(new URL(request.url).pathname))
        listener.timeout(request, 135);
      return app.fetch(request, listener);
    },
    websocket: {
      ...websocket,
      maxPayloadLength: 256 * 1024,
      backpressureLimit: 65536,
      closeOnBackpressureLimit: true,
    },
  });
  const origin = server.url.origin;
  const app = createNativeApp({
    runtime,
    baseUrl: origin,
    webOrigin: origin,
    ...(signing
      ? {
          vidaasConfiguration: signing.configuration,
          ...(signing.localSigningAdapter
            ? { localSigningAdapter: signing.localSigningAdapter }
            : {}),
        }
      : {}),
  });
  let cookie = "";
  const send = (path: string, method = "GET", body?: unknown, overrideCookie?: string) =>
    fetch(origin + path, {
      method,
      ...(tls ? { tls: { ca: tls.ca } } : {}),
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        Cookie: overrideCookie ?? cookie,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const close = async () => {
    try {
      await server.stop(true);
    } finally {
      try {
        await runtime.dispose();
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  };
  try {
    const admin = {
      name: "Administradora Sintética",
      ...(signing ? { crm: signing.crm } : {}),
      email: "synthetic-full@example.invalid",
      password: "SYNTHETIC_FULL_HTTP_PASSWORD_1a09",
    };
    let recoveryKey: string | undefined;
    if (seed) {
      const unlocked = await send("/api/vault/unlock", "POST", { passphrase: seed.passphrase });
      if (!unlocked.ok) throw new Error("Synthetic peer unlock failed");
    } else {
      const created = await send("/api/vault/create", "POST", {
        passphrase: nativeSyntheticPassphrase,
      });
      if (created.status !== 201) throw new Error("Synthetic vault initialization failed");
      recoveryKey = Schema.decodeUnknownSync(Schema.Struct({ recoveryKey: Schema.String }))(
        await created.json(),
      ).recoveryKey;
      if ((await send("/api/setup/admin", "POST", admin)).status !== 201)
        throw new Error("Synthetic administrator initialization failed");
    }
    const login = await send("/api/auth/sign-in/password", "POST", {
      email: admin.email,
      password: admin.password,
    });
    if (!login.ok) throw new Error("Synthetic authentication failed");
    cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const patient = async (documentId = "93541134780") => {
      const response = await send("/api/patients", "POST", {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "SYNTHETIC_FULL_CLINICAL_PATIENT_çã",
          documentId,
          dateOfBirth: "1990-01-01",
          sexGender: "not_disclosed",
        },
      });
      if (response.status !== 201) throw new Error("Synthetic patient creation failed");
      return Schema.decodeUnknownSync(NativePatientOutputSchema)(await response.json()).patient;
    };
    const clinicalFacts = () =>
      runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (service) =>
          service.withVault((vault) =>
            Effect.sync(() => {
              const facts: DecodedFact[] = [];
              vault.visitFacts((fact) => {
                facts.push(fact);
              });
              return facts;
            }),
          ),
        ),
      );
    return {
      directory,
      recoveryKey,
      runtime,
      server,
      origin,
      cookie,
      send,
      close,
      patient,
      admin,
      clinicalFacts,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
