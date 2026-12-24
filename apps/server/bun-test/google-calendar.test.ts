import { scheduleConflictSchema } from "@pluma/contracts/clinical/schedule";
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fakeAccessToken,
  fakeCalendarPath,
  fakeRefreshToken,
  startFakeGoogleCalendar,
  syntheticBusyEvent,
  syntheticCalendar,
} from "../../../quality/fixtures/google-calendar";
import { createNativeHttpFixture, nativeSyntheticPassphrase } from "./native-http-helpers";
import {
  googleCalendarConsentSchema,
  googleCalendarIntegrationSchema,
} from "@pluma/contracts/clinical/workspace-ops";
import { scheduleBlockSchema } from "@pluma/contracts/clinical/schedule";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { Effect, Schema } from "effect";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { applyDelta, inspectDelta, publishSnapshot } from "@pluma/vault-store";
import { nativeVaultReducer } from "@pluma/projections/system-audit";

const route = "/api/integrations/google-calendar";
const date = "2031-03-09";
const fakeRedirect = "http://127.0.0.1:18700" + route + "/callback";
type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;

async function json(response: Response, expected = 200): Promise<unknown> {
  const body = await response.text();
  expect(response.status, body).toBe(expected);
  return JSON.parse(body);
}

async function read<A>(schema: Schema.Decoder<A>, response: Response, expected = 200) {
  return Schema.decodeUnknownSync(schema)(await json(response, expected));
}

async function consent(api: Fixture) {
  const result = await read(
    googleCalendarConsentSchema,
    await api.send(route + "/connect", "POST"),
  );
  const url = new URL(result.authorizationUrl);
  expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("redirect_uri")).toBe(fakeRedirect);
  expect(url.searchParams.get("access_type")).toBe("offline");
  expect(url.searchParams.get("scope")?.split(" ")).toEqual([
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events",
  ]);
  const code = url.searchParams.get("code_challenge");
  const state = url.searchParams.get("state");
  expect(code).not.toBe(state);
  return (changedState = state) =>
    fetch(
      api.origin +
        route +
        "/callback?" +
        new URLSearchParams({
          state: changedState ?? "",
          code: code ?? "",
        }),
      { redirect: "manual" },
    );
}

function status(api: Fixture, cookie?: string) {
  return api
    .send(route, "GET", undefined, cookie)
    .then((response) => read(googleCalendarIntegrationSchema, response));
}

const configuration = {
  calendarId: syntheticCalendar,
  direction: "bidirectional_busy_only",
  syncBusyBlocksOnly: true,
};

async function authorize(api: Fixture, direction = configuration.direction) {
  const callback = await consent(api);
  const completed = await callback();
  expect(completed.status).toBe(303);
  expect(completed.headers.get("location")).toBe(route + "/complete");
  await json(await api.send(route, "PUT", { ...configuration, direction }));
}

async function waitUntil<A>(work: () => Promise<A>, condition: (value: A) => boolean) {
  const until = Date.now() + 7000;
  const poll = async (): Promise<A> => {
    const result = await work();
    if (condition(result) || Date.now() > until) return result;
    await Bun.sleep(20);
    return poll();
  };
  return poll();
}

async function triggerSync(api: Fixture) {
  return api.send(route + "/sync", "POST", { requestId: crypto.randomUUID() });
}

async function sync(api: Fixture) {
  await json(await triggerSync(api), 202);
  const settled = await waitUntil(
    () => status(api),
    (data) => !data.syncing,
  );
  expect(settled.syncing).toBe(false);
  return settled;
}

async function blocks(api: Fixture) {
  return read(Schema.Array(scheduleBlockSchema), await api.send("/api/schedule/blocks?scope=all"));
}

function eventsPage(items: unknown[], nextSyncToken: string) {
  return Response.json({ items, nextSyncToken, timeZone: "America/New_York" });
}

test("authorizes without a callback cookie, consumes state once, refreshes concurrently and seals credentials", async () => {
  const fake = startFakeGoogleCalendar(date);
  const api = await createNativeHttpFixture({ googleCalendar: fake.options(fakeRedirect) });
  try {
    expect((await api.send(route + "/connect", "POST", undefined, "")).status).toBe(401);
    const discarded = await consent(api);
    const callback = await consent(api);
    expect((await discarded()).headers.get("location")).toBe(route + "/incomplete");
    expect((await callback("x".repeat(43))).headers.get("location")).toBe(route + "/incomplete");
    expect((await callback()).headers.get("location")).toBe(route + "/complete");
    expect((await callback()).headers.get("location")).toBe(route + "/incomplete");
    expect(fake.requests.filter(({ url }) => url.pathname === "/token")).toHaveLength(1);

    fake.rejectAccess();
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => api.send(route + "/calendars")),
    );
    const calendars = await Promise.all(replies.map((reply) => json(reply)));
    for (const result of calendars) {
      expect(result).toEqual([
        { id: syntheticCalendar, label: "Agenda sintética", primary: true, writable: true },
      ]);
    }
    expect(fake.refreshes).toBe(1);
    const serialized = JSON.stringify(await status(api));
    expect(serialized).not.toContain(fakeAccessToken);
    expect(serialized).not.toContain(fakeRefreshToken);
    const vault = join(api.directory, "clinic.plumavault");
    expect(existsSync(vault + "-wal")).toBe(true);
    for (const file of [vault, vault + "-wal"]) {
      const bytes = readFileSync(file);
      expect(bytes.includes(fakeAccessToken)).toBe(false);
      expect(bytes.includes(fakeRefreshToken)).toBe(false);
    }
    fake.rejectAccess();
    fake.respond(({ url, body }) =>
      url.pathname === "/token" && new URLSearchParams(body).get("grant_type") === "refresh_token"
        ? Response.json(
            { error: "invalid_grant", error_description: "SYNTHETIC_RAW_PROVIDER_ERROR" },
            { status: 400 },
          )
        : undefined,
    );
    expect((await api.send(route + "/calendars")).status).toBe(409);
    const expired = await status(api);
    expect(expired.status).toBe("token_expired");
    expect(expired.lastError).not.toContain("SYNTHETIC_RAW_PROVIDER_ERROR");
    fake.respond(undefined);
    await json(await api.send(route + "/disconnect", "POST"));
    expect(fake.requests.filter(({ url }) => url.pathname === "/revoke")).toHaveLength(1);
    expect((await status(api)).status).toBe("disconnected");
    expect((await api.send(route + "/calendars")).status).toBe(409);

    const revoked = await consent(api);
    const login = await api.send("/api/auth/sign-in/password", "POST", {
      email: api.admin.email,
      password: api.admin.password,
    });
    const secondCookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    expect((await api.send("/api/auth/sign-out", "POST")).ok).toBe(true);
    expect((await revoked()).headers.get("location")).toBe(route + "/incomplete");
    expect((await status(api, secondCookie)).status).toBe("error");
    expect(fake.requests.filter(({ url }) => url.pathname === "/token")).toHaveLength(3);
  } finally {
    await api.close();
    await fake.close();
  }
}, 30000);

test("applies every page atomically, recovers from 410, synchronizes owned mirrors and keeps patient fields local", async () => {
  const fake = startFakeGoogleCalendar(date);
  const api = await createNativeHttpFixture({ googleCalendar: fake.options(fakeRedirect) });
  try {
    await authorize(api);
    const professionals = await read(
      Schema.Array(Schema.Struct({ id: Schema.String })),
      await api.send("/api/schedule/professionals"),
    );
    const clinician = professionals[0]?.id;
    expect(clinician).toBeTruthy();
    const pii = {
      name: "SYNTHETIC_CALENDAR_PATIENT_4701",
      cpf: "93541134780",
      phone: "11900012345",
      email: "synthetic-calendar-patient@example.invalid",
      reason: "SYNTHETIC_CALENDAR_REASON_4701",
    };
    const { patient } = await read(
      NativePatientOutputSchema,
      await api.send("/api/patients", "POST", {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: pii.name,
          documentId: pii.cpf,
          phone: pii.phone,
          email: pii.email,
          dateOfBirth: "1990-01-01",
          sexGender: "not_disclosed",
        },
      }),
      201,
    );
    const created = await read(
      appointmentOutputSchema,
      await api.send("/api/appointments", "POST", {
        requestId: crypto.randomUUID(),
        patientId: patient.id,
        patientName: pii.name,
        clinicianUserId: clinician,
        startsAt: date + "T13:15:00Z",
        durationMinutes: 30,
        reason: pii.reason,
        notes: Object.values(pii).join(" "),
      }),
      201,
    );
    const allDay = { id: "all-day-occurrence", start: { date }, end: { date: "2031-03-10" } };
    const recurringException = syntheticBusyEvent(
      "override-instance",
      date + "T16:00:00Z",
      date + "T17:00:00Z",
    );
    let phase = "full";
    const cursorHistory: (string | null)[] = [];
    fake.respond(({ url, method }) => {
      if (url.pathname !== fakeCalendarPath || method !== "GET") return undefined;
      expect(url.searchParams.get("singleEvents")).toBe("true");
      expect(url.searchParams.get("showDeleted")).toBe("true");
      const cursor = url.searchParams.get("syncToken");
      const page = url.searchParams.get("pageToken");
      cursorHistory.push(cursor);
      if (phase === "full")
        return page
          ? eventsPage([allDay, recurringException], "cursor-one")
          : Response.json({ items: [fake.firstEvent], nextPageToken: "page-two" });
      if (phase === "failure")
        return page
          ? new Response(null, { status: 429, headers: { "Retry-After": "3" } })
          : Response.json({
              items: [{ id: "external-first", status: "cancelled" }],
              nextPageToken: "page-two",
            });
      if (phase === "ownership-lost")
        return eventsPage([...fake.mirrors.values()], "must-not-advance");
      if (phase === "updated")
        return eventsPage(
          [
            { id: "external-first", status: "cancelled" },
            { ...recurringException, transparency: "transparent" },
            { ...allDay, end: { date: "2031-03-11" } },
            ...fake.mirrors.values(),
          ],
          "cursor-two",
        );
      if (cursor) return new Response(null, { status: 410 });
      return eventsPage(
        [
          syntheticBusyEvent("recovered", date + "T15:00:00Z", date + "T15:30:00Z"),
          ...fake.mirrors.values(),
        ],
        "cursor-three",
      );
    });
    const first = await sync(api);
    expect(first.status).toBe("connected");
    expect(first.binding?.lastSyncedAt).toBeTruthy();
    const imported = await blocks(api);
    expect(imported.map(({ external }) => external)).toEqual(
      expect.arrayContaining([
        {
          source: "google_calendar",
          startsAt: date + "T13:00:00.000Z",
          endsAt: date + "T14:00:00.000Z",
        },
        {
          source: "google_calendar",
          startsAt: date + "T05:00:00.000Z",
          endsAt: "2031-03-10T04:00:00.000Z",
        },
      ]),
    );
    expect(imported).toHaveLength(3);
    expect(JSON.stringify(imported)).not.toContain("SYNTHETIC_PRIVATE_GOOGLE");
    expect((await api.send("/api/schedule/blocks/" + imported[0]?.id, "DELETE")).status).toBe(409);
    const collision = await json(
      await api.send("/api/schedule/conflicts", "POST", {
        clinicianUserId: clinician,
        startsAt: date + "T13:15:00Z",
        durationMinutes: 30,
        appointmentId: created.appointment.id,
      }),
    );
    expect(collision).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "google_calendar" })]),
    );
    expect(fake.mirrors.size).toBe(1);
    const [remoteId] = fake.mirrors.keys();

    phase = "failure";
    expect((await sync(api)).status).toBe("error");
    expect(await blocks(api)).toHaveLength(3);
    expect((await triggerSync(api)).status).toBe(429);
    await Bun.sleep(2200);
    expect((await triggerSync(api)).status).toBe(429);
    await Bun.sleep(900);

    async function moveWithReview(startsAt: string) {
      const endpoint = "/api/appointments/" + created.appointment.id;
      expect((await api.send(endpoint, "PATCH", { startsAt })).status).toBe(409);
      const response = await api.send("/api/schedule/conflicts", "POST", {
        clinicianUserId: clinician,
        startsAt,
        durationMinutes: 30,
        appointmentId: created.appointment.id,
      });
      expect(response.ok).toBe(true);
      const reviewed = Schema.decodeUnknownSync(Schema.Array(scheduleConflictSchema))(
        await response.json(),
      );
      expect(reviewed.some(({ kind }) => kind === "google_calendar")).toBe(true);
      await json(
        await api.send(endpoint, "PATCH", {
          startsAt,
          conflictReview: {
            reviewKey: reviewed[0]!.reviewKey,
            reason: "Encaixe sintético confirmado",
          },
        }),
      );
    }
    phase = "updated";
    await moveWithReview(date + "T17:30:00Z");
    expect((await sync(api)).status).toBe("connected");
    const changedBlocks = await blocks(api);
    expect(changedBlocks).toHaveLength(1);
    expect(changedBlocks[0]?.external?.endsAt).toBe("2031-03-11T04:00:00.000Z");
    expect(fake.mirrors.get(remoteId ?? "")?.start).toEqual({ dateTime: date + "T17:30:00.000Z" });
    expect(cursorHistory).toEqual([null, null, "cursor-one", "cursor-one", "cursor-one"]);

    const owned = remoteId && fake.mirrors.get(remoteId);
    if (!remoteId || !owned) throw new Error("Synthetic mirror is missing");
    const unrelated = { ...owned, extendedProperties: undefined };
    fake.mirrors.set(remoteId, unrelated);
    phase = "ownership-lost";
    await moveWithReview(date + "T18:30:00Z");
    expect((await sync(api)).status).toBe("error");
    expect(fake.mirrors.get(remoteId)).toEqual(unrelated);
    expect(fake.requests.filter(({ method }) => method === "PUT")).toHaveLength(1);
    fake.mirrors.set(remoteId, owned);

    phase = "recover";
    await json(
      await api.send("/api/appointments/" + created.appointment.id, "PATCH", {
        status: "cancelled",
        statusReason: "Cancelamento sintético",
      }),
    );
    expect((await sync(api)).status).toBe("connected");
    expect(cursorHistory.slice(-2)).toEqual(["cursor-two", null]);
    expect((await blocks(api)).map(({ external }) => external?.startsAt)).toEqual([
      date + "T15:00:00.000Z",
    ]);
    expect(fake.mirrors.size).toBe(0);
    expect(
      fake.requests.filter(({ method }) => method === "DELETE").map(({ url }) => url.pathname),
    ).toEqual([fakeCalendarPath + "/" + remoteId]);
    for (const request of fake.requests) {
      const raw =
        request.method + request.url.href + JSON.stringify([...request.headers]) + request.body;
      for (const sentinel of Object.values(pii)) {
        expect(raw.includes(sentinel)).toBe(false);
        expect(raw.includes(encodeURIComponent(sentinel))).toBe(false);
      }
    }
    const payloads = fake.requests.filter(
      ({ url, method }) =>
        url.pathname.startsWith(fakeCalendarPath) && ["POST", "PUT"].includes(method),
    );
    expect(payloads).toHaveLength(2);
    for (const request of payloads) {
      const payload = JSON.parse(request.body);
      expect(Object.keys(payload).toSorted()).toEqual([
        "end",
        "extendedProperties",
        ...(request.method === "POST" ? ["id"] : []),
        "start",
        "summary",
        "visibility",
      ]);
      expect(payload).toMatchObject({
        summary: "Ocupado · Pluma Health",
        visibility: "private",
        extendedProperties: {
          private: { plumaAppointmentId: expect.stringMatching(/^[0-9a-f]{64}$/u) },
        },
      });
    }
    expect(
      (await api.clinicalFacts()).some(
        ({ content }) => content.type === "GoogleCalendarBindingUpdated.v1",
      ),
    ).toBe(true);
    await json(await api.send(route + "/disconnect", "POST"));
    expect(await blocks(api)).toEqual([]);
  } finally {
    await api.close();
    await fake.close();
  }
}, 30000);

test("a restored peer can connect and disconnect its own calendar without changing the original hub", async () => {
  const fake = startFakeGoogleCalendar(date);
  const options = { googleCalendar: fake.options(fakeRedirect) };
  const original = await createNativeHttpFixture(options);
  let peer: Fixture | undefined;
  try {
    await authorize(original, "pull_busy_blocks");
    await sync(original);
    const originalBlocks = await blocks(original);
    expect(originalBlocks).toHaveLength(1);
    const snapshot = await original.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (service) =>
        service.withVault((vault) =>
          Effect.promise(() => publishSnapshot(vault, original.directory, original.directory)),
        ),
      ),
    );
    peer = await createNativeHttpFixture(options, {
      snapshot: snapshot.path,
      passphrase: nativeSyntheticPassphrase,
    });
    await authorize(peer, "pull_busy_blocks");
    await sync(peer);
    const transfer = async (sender: Fixture) => {
      const response = await sender.send("/api/vault/deltas/export", "POST", {});
      expect(response.status).toBe(200);
      const bytes = Buffer.from(await response.arrayBuffer());
      await original.runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (service) =>
          service.withVault((vault) =>
            Effect.promise(async () => {
              const { sourceSha256, targetStamp } = inspectDelta(vault, bytes);
              await applyDelta(
                vault,
                bytes,
                { projection: nativeVaultReducer },
                {
                  sourceSha256,
                  targetStamp,
                  confirmation: "APLICAR",
                  safetyDirectory: original.directory,
                },
              );
            }),
          ),
        ),
      );
    };
    await transfer(peer);
    expect(await blocks(original)).toEqual(originalBlocks);
    await json(await peer.send(route + "/disconnect", "POST"));
    await transfer(peer);
    const integration = await status(original);
    expect(integration.binding?.calendarId).toBe(syntheticCalendar);
    expect(integration.status).toBe("connected");
    expect(await blocks(original)).toEqual(originalBlocks);
  } finally {
    await peer?.close();
    await original.close();
    await fake.close();
  }
}, 30000);

test("a vault lock invalidates OAuth state and prevents an in-flight sync from applying", async () => {
  const fake = startFakeGoogleCalendar(date);
  const api = await createNativeHttpFixture({ googleCalendar: fake.options(fakeRedirect) });
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    await authorize(api, "pull_busy_blocks");
    fake.respond(async ({ url }) => {
      if (url.pathname !== fakeCalendarPath) return undefined;
      started.resolve();
      await release.promise;
      return eventsPage([fake.firstEvent], "must-not-apply");
    });
    const running = await json(await triggerSync(api), 202);
    await started.promise;
    expect(await json(await triggerSync(api), 202)).toEqual(running);
    await json(await api.send("/api/vault/lock", "POST", {}));
    expect(fake.signals.at(-1)?.aborted).toBe(true);
    release.resolve();
    expect((await api.send(route)).status).toBe(423);
    await json(
      await api.send("/api/vault/unlock", "POST", { passphrase: nativeSyntheticPassphrase }),
    );
    const login = await api.send("/api/auth/sign-in/password", "POST", {
      email: api.admin.email,
      password: api.admin.password,
    });
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    expect((await status(api, cookie)).binding?.lastSyncedAt).toBeNull();
    expect(
      await json(await api.send("/api/schedule/blocks?scope=all", "GET", undefined, cookie)),
    ).toEqual([]);
    await json(await api.send(route + "/disconnect", "POST", undefined, cookie));
    const pending = await read(
      googleCalendarConsentSchema,
      await api.send(route + "/connect", "POST", undefined, cookie),
    );
    await json(await api.send("/api/vault/lock", "POST", {}, cookie));
    const consentUrl = new URL(pending.authorizationUrl);
    const callback = await fetch(
      api.origin +
        route +
        "/callback?" +
        new URLSearchParams({
          state: consentUrl.searchParams.get("state") ?? "",
          code: consentUrl.searchParams.get("code_challenge") ?? "",
        }),
      { redirect: "manual" },
    );
    expect(callback.headers.get("location")).toBe(route + "/incomplete");
  } finally {
    release.resolve();
    await api.close();
    await fake.close();
  }
}, 30000);

test("automatically syncs an unlocked vault and aborts a pending provider request on shutdown", async () => {
  const fake = startFakeGoogleCalendar(date);
  const api = await createNativeHttpFixture({
    googleCalendar: { ...fake.options(fakeRedirect), syncIntervalMs: 150 },
  });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    await authorize(api, "pull_busy_blocks");
    const synced = await waitUntil(
      () => status(api),
      ({ binding }) => !!binding?.lastSyncedAt,
    );
    expect(synced.binding?.lastSyncedAt).toBeTruthy();
    expect((await blocks(api)).map(({ external }) => external?.startsAt)).toEqual([
      date + "T13:00:00.000Z",
    ]);
    fake.respond(async ({ url }) => {
      if (url.pathname !== fakeCalendarPath) return undefined;
      started.resolve();
      await release.promise;
      return eventsPage([], "shutdown-cursor");
    });
    await started.promise;
    const request = fake.signals.at(-1);
    expect(request?.aborted).toBe(false);
    await api.runtime.dispose();
    expect(request?.aborted).toBe(true);
  } finally {
    release.resolve();
    await api.close();
    await fake.close();
  }
}, 30000);
