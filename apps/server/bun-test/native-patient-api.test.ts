import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Deferred, Effect, Stream } from "effect";
import { readNativeSystemAudit } from "@pluma/projections/system-audit";
import { EventBusService } from "@pluma/server-runtime/events";
import {
  createInitialLocalAdmin,
  createLocalUser,
  listLocalUsers,
} from "@pluma/server-runtime/native-auth";
import { makeNativeRuntime } from "@pluma/server-runtime/native-runtime";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { createNativeApp } from "../src/native-app";

const passphrase = "SYNTHETIC_NATIVE_API_RECOVERY_9bc3";
const admin = {
  name: "Administrador sintético",
  email: "admin-native-api@example.invalid",
  password: "SYNTHETIC_NATIVE_API_PASSWORD_6a90",
};
const demographics = {
  fullName: "Pessoa Sintética NATIVE_PATIENT_8bc9",
  documentId: "52998224725",
  dateOfBirth: "1990-01-01",
  sexGender: "female",
  phone: "11999999999",
  email: "",
  address: "",
  notes: "SYNTHETIC_NATIVE_NOTE_b19f",
};
const directories: string[] = [];
const runtimes: ReturnType<typeof makeNativeRuntime>[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop(true)));
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.dispose()));
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function fixture(existingPath?: string, options?: { resolveClientIp?: () => string | null }) {
  const directory = existingPath
    ? join(existingPath, "..")
    : mkdtempSync(join(tmpdir(), "pluma-native-api-"));
  if (!existingPath) directories.push(directory);
  const path = existingPath ?? join(directory, "clinic.plumavault");
  const runtime = makeNativeRuntime(path);
  runtimes.push(runtime);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, listener) => app.fetch(request, listener),
  });
  servers.push(server);
  const origin = server.url.origin;
  const app = createNativeApp({
    runtime,
    baseUrl: origin,
    webOrigin: origin,
    ...(options?.resolveClientIp ? { resolveClientIp: options.resolveClientIp } : {}),
  });
  const post = (
    route: string,
    body: unknown,
    cookie = "",
    method: "POST" | "PATCH" = "POST",
    requestOrigin = origin,
  ) =>
    fetch(origin + route, {
      method,
      headers: { "Content-Type": "application/json", Origin: requestOrigin, Cookie: cookie },
      body: JSON.stringify(body),
    });
  const get = (route: string, cookie = "") =>
    fetch(origin + route, { headers: { Cookie: cookie } });
  const service = await runtime.runPromise(VaultLifecycleService);
  return { path, directory, runtime, origin, post, get, service };
}

async function ready() {
  const api = await fixture();
  expect((await api.post("/api/vault/create", { passphrase })).status).toBe(201);
  expect((await api.post("/api/setup/admin", admin)).status).toBe(201);
  const signed = await api.post("/api/auth/sign-in/password", {
    email: admin.email,
    password: admin.password,
  });
  expect(signed.status).toBe(200);
  expect(JSON.stringify(await signed.json())).not.toContain("token");
  const setCookie = signed.headers.get("set-cookie")!;
  const cookie = setCookie.split(";")[0]!;
  expect(setCookie).toContain("HttpOnly");
  expect(setCookie).toContain("SameSite=Lax");
  expect(setCookie).toContain("Max-Age=604800");
  return { ...api, cookie };
}

async function vaultAudit(api: Awaited<ReturnType<typeof fixture>>) {
  return api.runtime.runPromise(
    api.service.withVault((vault) => Effect.sync(() => readNativeSystemAudit(vault))),
  );
}

test("native HTTP enforces unlock/setup/auth gates, concurrent initial admin race, profile selector scope and login lockout", async () => {
  let clientIp: string | null = "127.0.0.1";
  const api = await fixture(undefined, { resolveClientIp: () => clientIp });
  const initialStatus = await (await api.get("/api/vault/status")).json();
  expect(initialStatus.state).toBe("uninitialized");
  expect(initialStatus.initialized).toBe(false);
  expect((await api.get("/api/patients")).status).toBe(423);
  expect((await api.post("/api/auth/sign-up/email", admin)).status).toBe(403);
  expect((await api.post("/api/vault/create", { passphrase: "short" })).status).toBe(400);
  expect(
    (
      await api.post("/api/vault/create", {
        masterPassword: passphrase,
        profile: { name: admin.name },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api.post("/api/vault/create", {
        passphrase,
        profile: { ...admin, password: passphrase },
      })
    ).status,
  ).toBe(400);
  expect((await api.post("/api/vault/create", { passphrase })).status).toBe(201);
  expect((await api.post("/api/vault/create", { passphrase })).status).toBe(409);
  expect(await (await api.get("/api/setup/status")).json()).toEqual({ needsSetup: true });
  expect((await api.post("/api/setup/admin", { ...admin, role: "viewer" })).status).toBe(400);

  const race = await Promise.all([
    api.post("/api/setup/admin", {
      name: "Dra. Local Apenas",
      email: admin.email,
      password: admin.password,
    }),
    api.post("/api/setup/admin", {
      name: "Dra. Concorrente",
      email: "racing-admin@example.invalid",
      password: admin.password,
    }),
  ]);
  expect(race.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([201, 409]);
  const users = await api.runtime.runPromise(
    api.service.withVault((vault) => Effect.sync(() => listLocalUsers(vault))),
  );
  expect(users).toHaveLength(1);
  const winner = users[0]!;
  expect(winner.role).toBe("admin");

  expect(
    (await api.post("/api/setup/admin", { ...admin, email: "second@example.invalid" })).status,
  ).toBe(409);
  expect(await (await api.get("/api/setup/status")).json()).toEqual({ needsSetup: false });
  expect((await api.post("/api/auth/request-password-reset", { email: admin.email })).status).toBe(
    403,
  );
  expect((await api.get("/api/patients")).status).toBe(401);

  const loopbackProfiles = await (await api.get("/api/auth/profiles")).json();
  expect(loopbackProfiles.profileSelectorEnabled).toBe(true);
  expect(loopbackProfiles.profiles).toHaveLength(1);
  expect(loopbackProfiles.profiles[0].name).toBe(winner.name);
  expect((await (await api.get("/api/vault/status")).json()).publicProfiles).toHaveLength(1);

  clientIp = "192.168.1.42";
  expect(await (await api.get("/api/auth/profiles")).json()).toEqual({
    profiles: [],
    profileSelectorEnabled: false,
  });
  expect((await (await api.get("/api/vault/status")).json()).publicProfiles).toEqual([]);

  const lanLogin = await api.post("/api/auth/sign-in/password", {
    identifier: winner.name,
    password: admin.password,
  });
  expect(lanLogin.status).toBe(200);
  const lanCookieHeader = lanLogin.headers.get("set-cookie")!;
  expect(lanCookieHeader).toContain("HttpOnly");
  expect(lanCookieHeader).toContain("SameSite=Lax");
  expect(lanCookieHeader).toContain("Max-Age=604800");
  const lanCookie = lanCookieHeader.split(";")[0]!;

  expect(
    (await api.post("/api/vault/security", { exposeProfilesOnLan: true }, lanCookie, "PATCH"))
      .status,
  ).toBe(200);
  const optedInLanProfiles = await (await api.get("/api/auth/profiles")).json();
  expect(optedInLanProfiles.profileSelectorEnabled).toBe(true);
  expect(optedInLanProfiles.profiles).toHaveLength(1);
  expect((await (await api.get("/api/vault/status")).json()).publicProfiles).toHaveLength(1);

  expect(
    (await api.post("/api/vault/security", { exposeProfilesOnLan: false }, lanCookie, "PATCH"))
      .status,
  ).toBe(200);
  expect(await (await api.get("/api/auth/profiles")).json()).toEqual({
    profiles: [],
    profileSelectorEnabled: false,
  });

  const publicOrigin = "https://clinic.example.test";
  const proxied = createNativeApp({
    runtime: api.runtime,
    baseUrl: publicOrigin,
    webOrigin: publicOrigin,
    resolveClientIp: () => "127.0.0.1",
  });
  const proxiedRead = (path: string) =>
    proxied.request(publicOrigin + path, { headers: { Host: new URL(publicOrigin).host } });
  expect(await (await proxiedRead("/api/auth/profiles")).json()).toEqual({
    profiles: [],
    profileSelectorEnabled: false,
  });
  expect((await (await proxiedRead("/api/vault/status")).json()).publicProfiles).toEqual([]);

  const failedLogins = await Promise.all(
    Array.from({ length: 5 }, () =>
      api.post("/api/auth/sign-in/password", {
        email: winner.email,
        password: "WRONG_SYNTHETIC_PASSWORD",
      }),
    ),
  );
  for (const response of failedLogins) expect(response.status).toBe(401);
  expect(
    (
      await api.post("/api/auth/sign-in/password", {
        email: winner.email,
        password: admin.password,
      })
    ).status,
  ).toBe(429);
  const failures = (await vaultAudit(api)).filter(
    ({ event }) => event.type === "AuthenticationFailed.v1",
  );
  expect(failures).toHaveLength(6);
  expect(JSON.stringify(failures)).not.toContain(winner.email ?? "");
}, 20000);

test("patient CRUD, POST search, CPF races, post-commit notifications, viewer RBAC and boundary guards work end to end", async () => {
  const api = await ready();

  await api.runtime.runPromise(
    api.service.withVault((vault) =>
      Effect.tryPromise(async () => {
        await expect(
          createInitialLocalAdmin(vault, {
            name: "Segundo administrador sintético",
            email: "forbidden-second@example.invalid",
            password: "SYNTHETIC_SECOND_PASSWORD_9911",
          }),
        ).rejects.toThrow("conflict");
        expect(listLocalUsers(vault)).toHaveLength(1);
      }),
    ),
  );

  const sessionRes = await api.get("/api/session", api.cookie);
  expect(sessionRes.headers.get("cache-control")).toBe("no-store");
  const session = await sessionRes.json();
  const postSearch = await api.post(
    "/api/patients/search",
    { search: "SYNTHETIC_BODY_SEARCH_87ad", limit: 7, offset: 0 },
    api.cookie,
  );
  expect(postSearch.status).toBe(200);
  expect(postSearch.headers.get("cache-control")).toBe("no-store");
  expect(await postSearch.json()).toEqual({ patients: [], total: 0 });
  expect(JSON.stringify(await vaultAudit(api))).not.toContain("SYNTHETIC_BODY_SEARCH_87ad");

  const patient = await api.runtime.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const bus = yield* EventBusService;
        const stream = yield* bus.subscribe();
        const delivered = yield* Deferred.make<{ event: unknown; status: number }>();
        const seen: unknown[] = [];
        yield* Effect.forkScoped(
          Stream.runForEach(stream, (message) =>
            Effect.gen(function* () {
              seen.push(message.event);
              if (message.event.type === "record.changed") {
                const event = message.event;
                const response = yield* Effect.promise(() =>
                  api.get("/api/patients/" + event.entityId, api.cookie),
                );
                yield* Deferred.succeed(delivered, {
                  event: message.event,
                  status: response.status,
                });
              }
            }),
          ),
        );
        const response = yield* Effect.promise(() =>
          api.post("/api/patients", { requestId: crypto.randomUUID(), demographics }, api.cookie),
        );
        expect(response.status).toBe(201);
        const body = yield* Effect.promise(() => response.json());
        const notification = yield* Deferred.await(delivered).pipe(Effect.timeout("3 seconds"));
        expect(notification).toEqual({
          event: {
            type: "record.changed",
            entityType: "patient",
            entityId: body.patient.id,
            patientId: body.patient.id,
          },
          status: 200,
        });
        const rejected = yield* Effect.promise(() =>
          api.post("/api/patients", { requestId: crypto.randomUUID(), demographics }, api.cookie),
        );
        expect(rejected.status).toBe(409);
        yield* Effect.yieldNow;
        expect(seen).toHaveLength(1);
        return body.patient;
      }),
    ),
  );

  const found = await (await api.get("/api/patients?search=native_patient", api.cookie)).json();
  expect(found.total).toBe(1);
  expect(found.patients[0].id).toBe(patient.id);
  const correction = {
    requestId: crypto.randomUUID(),
    demographics: { ...demographics, phone: "11888888888" },
    expectedRevision: patient.revision,
    reason: "Telefone atualizado",
  };
  const changed = await api.post("/api/patients/" + patient.id, correction, api.cookie, "PATCH");
  expect(changed.status).toBe(200);
  expect((await changed.json()).patient.phone).toBe("11888888888");
  expect(
    (
      await api.post(
        "/api/patients/" + patient.id,
        { ...correction, requestId: crypto.randomUUID() },
        api.cookie,
        "PATCH",
      )
    ).status,
  ).toBe(409);
  const audit = await vaultAudit(api);
  expect(audit.filter(({ event }) => event.type === "PatientSearchPerformed.v1")).toHaveLength(2);
  expect(JSON.stringify(audit)).not.toContain("native_patient");
  const verification = await api.runtime.runPromise(
    api.service.withVault((vault) => Effect.sync(() => vault.verify())),
  );
  expect(verification.scopes).toBe(2);

  for (const [first, second, digits] of [
    [
      { fullName: "Paciente Único Alfa", documentId: "935.411.347-80", nameSearch: "unico alfa" },
      {
        fullName: "Cadastro Duplicádo Alfa",
        documentId: "93541134780",
        nameSearch: "duplicado alfa",
      },
      "93541134780",
    ],
    [
      {
        fullName: "Cadastro Duplicádo Beta",
        documentId: "11144477735",
        nameSearch: "duplicado beta",
      },
      { fullName: "Paciente Único Beta", documentId: "111.444.777-35", nameSearch: "unico beta" },
      "11144477735",
    ],
  ] as const) {
    const register = async (request: {
      fullName: string;
      documentId: string;
      nameSearch: string;
    }) => ({
      request,
      response: await api.post(
        "/api/patients",
        {
          requestId: crypto.randomUUID(),
          demographics: {
            ...demographics,
            fullName: request.fullName,
            documentId: request.documentId,
          },
        },
        api.cookie,
      ),
    });
    const outcomes = await Promise.all([register(first), register(second)]);
    expect(outcomes.map(({ response }) => response.status).toSorted((a, b) => a - b)).toEqual([
      201, 409,
    ]);
    const winner = outcomes.find(({ response }) => response.status === 201)!;
    const listed = await (await api.get("/api/patients?search=" + digits, api.cookie)).json();
    expect(listed.total).toBe(1);
    expect(listed.patients[0].fullName).toBe(winner.request.fullName);
    const byName = await (
      await api.get(
        "/api/patients?search=" + encodeURIComponent(winner.request.nameSearch),
        api.cookie,
      )
    ).json();
    expect(byName.total).toBe(1);
    expect(byName.patients[0].fullName).toBe(winner.request.fullName);
  }

  await api.runtime.runPromise(
    api.service.withVault((vault) =>
      Effect.tryPromise(() =>
        createLocalUser(
          vault,
          { id: session.user.id, name: session.user.name, role: "admin" },
          {
            name: "Leitor sintético",
            email: "viewer-native@example.invalid",
            password: admin.password,
            role: "viewer",
          },
        ),
      ),
    ),
  );
  const viewerLogin = await api.post("/api/auth/sign-in/password", {
    email: "viewer-native@example.invalid",
    password: admin.password,
  });
  expect(viewerLogin.status).toBe(200);
  const viewerCookie = viewerLogin.headers.get("set-cookie")!.split(";")[0]!;
  const viewerState = await (await api.get("/api/session", viewerCookie)).json();
  expect(viewerState.user.role).toBe("viewer");
  expect(JSON.stringify(viewerState)).not.toContain("token");
  expect((await api.get("/api/patients", viewerCookie)).status).toBe(200);
  expect(
    (
      await api.post(
        "/api/patients",
        { requestId: crypto.randomUUID(), demographics },
        viewerCookie,
      )
    ).status,
  ).toBe(403);
  expect((await api.post("/api/vault/lock", {}, "")).status).toBe(401);
  const deniedLock = await api.post("/api/vault/lock", {}, viewerCookie);
  expect(deniedLock.status).toBe(403);
  expect(await deniedLock.json()).toMatchObject({ ok: false, error: "Permissão insuficiente." });
  expect((await api.get("/api/patients", viewerCookie)).status).toBe(200);
  expect((await api.get("/api/patients", api.cookie)).status).toBe(200);
  expect(
    (
      await api.post(
        "/api/vault/recovery",
        { currentPassphrase: passphrase, newPassphrase: passphrase + "NEW" },
        viewerCookie,
      )
    ).status,
  ).toBe(403);

  expect(
    (
      await api.post(
        "/api/patients",
        { requestId: crypto.randomUUID(), demographics },
        api.cookie,
        "POST",
        "https://attacker.invalid",
      )
    ).status,
  ).toBe(403);
  expect((await api.get("/api/patients?limit=1&limit=2", api.cookie)).status).toBe(400);
  expect((await api.get("/api/patients?limit=1e2", api.cookie)).status).toBe(400);
  expect((await api.get("/api/patients?search=" + "x".repeat(121), api.cookie)).status).toBe(400);
  expect(
    (await api.post("/api/patients", { oversized: "x".repeat(70000) }, api.cookie)).status,
  ).toBe(413);
  const hostStatus = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(
      api.origin + "/api/vault/status",
      { headers: { Host: "attacker.invalid" } },
      (response) => {
        response.resume();
        resolve(response.statusCode!);
      },
    );
    request.on("error", reject);
    request.end();
  });
  expect(hostStatus).toBe(403);
}, 20000);

test("authorized lock, session-lock separation and recovery preserve legitimate sessions without plaintext sentinels", async () => {
  const api = await ready();
  expect(
    (await api.post("/api/patients", { requestId: crypto.randomUUID(), demographics }, api.cookie))
      .status,
  ).toBe(201);
  const next = passphrase + "NEW";
  expect(
    (
      await api.post(
        "/api/vault/recovery",
        { currentPassphrase: passphrase, newPassphrase: next },
        api.cookie,
      )
    ).status,
  ).toBe(200);
  expect((await api.post("/api/vault/lock", {}, api.cookie)).status).toBe(200);
  expect((await api.get("/api/patients", api.cookie)).status).toBe(423);
  expect((await api.post("/api/vault/unlock", { passphrase })).status).toBe(401);
  expect((await api.post("/api/vault/unlock", { passphrase: next })).status).toBe(200);
  expect((await api.get("/api/patients", api.cookie)).status).toBe(200);
  expect(
    (await vaultAudit(api)).some(({ event }) => event.type === "VaultRecoveryChanged.v1"),
  ).toBe(true);

  const secondLogin = await api.post("/api/auth/sign-in/password", {
    email: admin.email,
    password: admin.password,
  });
  const secondCookie = secondLogin.headers.get("set-cookie")!.split(";")[0]!;
  const lockedSession = await api.post("/api/auth/lock-session", {}, api.cookie);
  expect(lockedSession.status).toBe(200);
  expect(lockedSession.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await api.get("/api/patients", api.cookie)).status).toBe(401);
  expect((await api.get("/api/patients", secondCookie)).status).toBe(200);

  for (const file of readdirSync(api.directory)) {
    const bytes = readFileSync(join(api.directory, file));
    for (const value of [
      admin.email,
      admin.password,
      demographics.fullName,
      demographics.notes,
      demographics.documentId,
      passphrase,
      next,
    ]) {
      expect(bytes.includes(Buffer.from(value))).toBe(false);
      expect(bytes.includes(Buffer.from(value, "utf16le"))).toBe(false);
    }
  }
}, 20000);
