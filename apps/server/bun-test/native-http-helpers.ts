import { isPatientOverviewSummaryPath } from "../src/bun-listener";
import { Effect, Schema } from "effect";
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { plainNoteField } from "@pluma/realtime-sync/browser";
import type { NativeActor } from "@pluma/contracts/native-patient";
import * as Y from "yjs";
import { WebSocket } from "ws";
import { encounterBinaryKind } from "@pluma/contracts/realtime/protocol";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import type { DecodedFact } from "@pluma/vault-store";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import {
  webSocketTicketPath,
  webSocketTicketProtocol,
  webSocketTicketSchema,
  type WebSocketTicketTarget,
} from "@pluma/contracts/ws";
import { createNativeApp } from "../src/native-app";
import { websocket } from "@hono/bun";
import { restoreNativeCopy } from "../src/native-maintenance";

export const nativeSyntheticPassphrase = "SYNTHETIC_NATIVE_FULL_HTTP_RECOVERY_73e4";

interface ClonedVaultTemplate {
  readonly directory: string;
  readonly files: readonly string[];
  readonly recoveryKey: string;
  readonly cookie: string;
}

const vaultTemplates = new Map<string, Promise<ClonedVaultTemplate>>();
const activeTemplateClones = new Map<string, number>();
const templateDirs: string[] = [];
let cleanupRegistered = false;

function registerTemplateCleanup(directory: string) {
  templateDirs.push(directory);
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  process.once("exit", () => {
    for (const dir of templateDirs) rmSync(dir, { recursive: true, force: true });
  });
}

async function buildVaultTemplate(crm?: string): Promise<ClonedVaultTemplate> {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-http-template-"));
  registerTemplateCleanup(directory);
  const vaultPath = join(directory, "clinic.plumavault");
  const runtime = makeNativeRuntime(vaultPath);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => app.fetch(request),
    websocket,
  });
  const origin = server.url.origin;
  const app = createNativeApp({ runtime, baseUrl: origin, webOrigin: origin });
  const send = (path: string, body: unknown) =>
    fetch(origin + path, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const created = await send("/api/vault/create", { passphrase: nativeSyntheticPassphrase });
    if (created.status !== 201) throw new Error("Synthetic template vault initialization failed");
    const recoveryKey = Schema.decodeUnknownSync(Schema.Struct({ recoveryKey: Schema.String }))(
      await created.json(),
    ).recoveryKey;
    const admin = {
      name: "Administradora Sintética",
      ...(crm ? { crm } : {}),
      email: "synthetic-full@example.invalid",
      password: "SYNTHETIC_FULL_HTTP_PASSWORD_1a09",
    };
    if ((await send("/api/setup/admin", admin)).status !== 201)
      throw new Error("Synthetic template administrator initialization failed");
    const login = await send("/api/auth/sign-in/password", {
      email: admin.email,
      password: admin.password,
    });
    if (!login.ok) throw new Error("Synthetic template authentication failed");
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    await server.stop(true);
    await runtime.dispose();
    const files = readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() && entry.name !== "environment-id" && !entry.name.endsWith(".lock"),
      )
      .map((entry) => entry.name);
    return { directory, files, recoveryKey, cookie };
  } catch (error) {
    await server.stop(true);
    await runtime.dispose();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function getVaultTemplate(crm?: string): Promise<ClonedVaultTemplate> {
  const key = crm ?? "";
  const existing = vaultTemplates.get(key);
  if (existing) return existing;
  const created = buildVaultTemplate(crm).catch((error) => {
    vaultTemplates.delete(key);
    throw error;
  });
  vaultTemplates.set(key, created);
  return created;
}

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
  options?: Parameters<typeof makeNativeRuntime>[1] & { readonly freshVault?: boolean },
  seed?: { snapshot: string; passphrase: string },
  signing?: {
    configuration: NonNullable<Parameters<typeof createNativeApp>[0]["vidaasConfiguration"]>;
    crm: string;
    localSigningAdapter?: NonNullable<Parameters<typeof createNativeApp>[0]["localSigningAdapter"]>;
  },
  tls?: { cert: string; key: string; ca: string },
) {
  const { freshVault, ...runtimeOptions } = options ?? {};
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-full-http-"));
  const vaultPath = join(directory, "clinic.plumavault");
  const templateKey = signing?.crm ?? "";
  const canCloneTemplate =
    !freshVault &&
    !seed &&
    !runtimeOptions.checkpointPath &&
    !runtimeOptions.metaPath &&
    !runtimeOptions.osKeyring &&
    (activeTemplateClones.get(templateKey) ?? 0) === 0;
  let template: ClonedVaultTemplate | undefined;
  let claimedTemplate = false;
  if (canCloneTemplate) {
    activeTemplateClones.set(templateKey, (activeTemplateClones.get(templateKey) ?? 0) + 1);
    claimedTemplate = true;
  }
  const releaseTemplateClaim = () => {
    if (!claimedTemplate) return;
    claimedTemplate = false;
    const remaining = (activeTemplateClones.get(templateKey) ?? 1) - 1;
    if (remaining <= 0) activeTemplateClones.delete(templateKey);
    else activeTemplateClones.set(templateKey, remaining);
  };
  try {
    if (seed) {
      await restoreNativeCopy(seed.snapshot, vaultPath, { passphrase: seed.passphrase });
    } else if (canCloneTemplate) {
      template = await getVaultTemplate(signing?.crm);
      for (const name of template.files) {
        copyFileSync(join(template.directory, name), join(directory, name));
      }
    }
  } catch (error) {
    releaseTemplateClaim();
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  const runtime = makeNativeRuntime(vaultPath, runtimeOptions);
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
        releaseTemplateClaim();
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
      const login = await send("/api/auth/sign-in/password", "POST", {
        email: admin.email,
        password: admin.password,
      });
      if (!login.ok) throw new Error("Synthetic authentication failed");
      cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; ");
    } else if (template) {
      const unlocked = await send("/api/vault/unlock", "POST", {
        passphrase: nativeSyntheticPassphrase,
      });
      if (!unlocked.ok) throw new Error("Synthetic cloned vault unlock failed");
      recoveryKey = template.recoveryKey;
      cookie = template.cookie;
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
      const login = await send("/api/auth/sign-in/password", "POST", {
        email: admin.email,
        password: admin.password,
      });
      if (!login.ok) throw new Error("Synthetic authentication failed");
      cookie = login.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; ");
    }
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
