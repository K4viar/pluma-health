import { afterEach, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { sessionListOutputSchema, userListOutputSchema } from "@pluma/contracts/auth";
import { dashboardOutputSchema } from "@pluma/contracts/dashboard";
import { deleteLocalUser } from "@pluma/server-runtime/native-auth";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { createNativeHttpFixture } from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];

afterEach(async () => {
  const results = await Promise.allSettled(fixtures.splice(0).map((fixture) => fixture.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});

async function ready() {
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

test("native administrator manages settings, dashboard, templates, roles, credentials, PINs, sessions and signed audit", async () => {
  const api = await ready();
  const patient = await api.patient();
  expect(
    (
      await api.send("/api/settings", "PATCH", {
        clinicName: "Clínica Sintética",
        physicianName: "Médica Sintética",
        crmUf: "CRM sintético",
      })
    ).status,
  ).toBe(200);
  expect((await (await api.send("/api/settings")).json()).clinicName).toBe("Clínica Sintética");
  const dashboard = Schema.decodeUnknownSync(dashboardOutputSchema)(
    await (await api.send("/api/dashboard")).json(),
  );
  expect(dashboard.stats.totalPatients).toBe(1);
  expect(dashboard.recentPatients[0]?.id).toBe(patient.id);
  const templates = await (await api.send("/api/consultation-templates")).json();
  expect(templates.templates).toHaveLength(2);
  expect(templates.templates[0].contentJson.type).toBe("doc");
  const auditEvents = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (await api.send("/api/audit-events?limit=100")).json(),
  ).auditEvents;
  expect(auditEvents.some((entry) => entry.type === "patient.created")).toBe(true);
  expect(auditEvents.some((entry) => entry.type === "settings.changed")).toBe(true);
  const ordered = auditEvents.toReversed();
  expect(ordered[0]?.previousHash).toBe("");
  for (let i = 1; i < ordered.length; i++)
    expect(ordered[i]?.previousHash).toBe(ordered[i - 1]?.hash);
  expect(
    ordered.every(
      (entry) =>
        typeof entry.metadata.signature === "string" &&
        typeof entry.metadata.signerPublicKey === "string",
    ),
  ).toBe(true);
  expect(JSON.stringify(auditEvents)).not.toContain(patient.fullName);

  const account = {
    name: "Leitora sintética",
    email: "viewer-full@example.invalid",
    crm: "CRM/PR 556677",
    specialty: "Clínica Geral",
    password: "SYNTHETIC_VIEWER_PASSWORD_17be",
    pin: "6543",
    role: "viewer",
  };
  const created = await api.send("/api/users", "POST", account);
  expect(created.status).toBe(201);
  const user = Schema.decodeUnknownSync(userListOutputSchema)(await created.json()).users[0]!;
  expect(user.role).toBe("viewer");
  expect(user.hasPin).toBe(true);
  expect((await api.send("/api/auth/sign-up/email", "POST", account)).status).toBe(403);

  const login = await api.send(
    "/api/auth/sign-in/pin",
    "POST",
    { userId: user.id, pin: account.pin },
    "",
  );
  expect(login.status).toBe(200);
  const viewerCookie = cookie(login);
  expect((await api.send("/api/users", "GET", undefined, viewerCookie)).status).toBe(403);
  expect(
    (await api.send("/api/settings", "PATCH", { clinicName: "forbidden" }, viewerCookie)).status,
  ).toBe(403);
  expect((await api.send("/api/audit-events", "GET", undefined, viewerCookie)).status).toBe(403);
  expect(
    (
      await api.send(
        "/api/appointments",
        "POST",
        { patientName: "forbidden", startsAt: "2026-11-01T12:00:00.000Z" },
        viewerCookie,
      )
    ).status,
  ).toBe(403);
  expect((await api.send("/api/dashboard", "GET", undefined, viewerCookie)).status).toBe(200);
  const exportPath = "/api/exports/patients/" + patient.id + "/chart";
  const confirmedExport = {
    confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
    purpose: "Verificação sintética da política de exportação",
  };
  expect((await api.send(exportPath, "POST", confirmedExport, viewerCookie)).status).toBe(403);
  expect((await api.send(exportPath, "POST", confirmedExport)).status).toBe(200);
  expect((await api.send("/api/users/" + user.id, "PATCH", { role: "clinician" })).status).toBe(
    200,
  );
  const clinicianExport = await api.send(exportPath, "POST", confirmedExport, viewerCookie);
  expect(clinicianExport.status).toBe(200);
  expect(await clinicianExport.json()).toMatchObject({
    patient: { id: patient.id },
    encounterDocuments: [],
    auditEvents: [],
  });
  expect(
    (
      await api.send(
        "/api/appointments",
        "POST",
        { patientName: "Pessoa sintética", startsAt: "2026-11-01T12:00:00.000Z" },
        viewerCookie,
      )
    ).status,
  ).toBe(201);

  const reset = await api.send("/api/users/" + user.id + "/reset-password", "POST", {
    newPassword: "SYNTHETIC_REPLACED_PASSWORD_8acf",
    reason: "Recuperação solicitada presencialmente",
  });
  expect(reset.status).toBe(200);
  expect(
    (await (await api.send("/api/session", "GET", undefined, viewerCookie)).json()).authenticated,
  ).toBe(false);
  expect(
    (
      await api.send(
        "/api/auth/sign-in/password",
        "POST",
        { userId: user.id, password: account.password },
        "",
      )
    ).status,
  ).toBe(401);
  const nextLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { userId: user.id, password: "SYNTHETIC_REPLACED_PASSWORD_8acf" },
    "",
  );
  expect(nextLogin.status).toBe(200);
  const sessions = Schema.decodeUnknownSync(sessionListOutputSchema)(
    await (await api.send("/api/users/" + user.id + "/sessions")).json(),
  ).sessions;
  expect(sessions).toHaveLength(1);
  expect((await api.send("/api/users/sessions/" + sessions[0]!.id, "DELETE")).status).toBe(200);
  expect(
    (await (await api.send("/api/session", "GET", undefined, cookie(nextLogin))).json())
      .authenticated,
  ).toBe(false);
  const resetAudit = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (await api.send("/api/audit-events?type=AdministrativePasswordReset.v1")).json(),
  ).auditEvents;
  expect(resetAudit).toHaveLength(1);
  expect(resetAudit[0]?.metadata.reason).toBe("Recuperação solicitada presencialmente");
  for (const name of readdirSync(api.directory)) {
    const bytes = readFileSync(join(api.directory, name));
    for (const value of [
      account.email,
      account.password,
      "SYNTHETIC_REPLACED_PASSWORD_8acf",
      account.crm,
    ])
      expect(bytes.includes(Buffer.from(value))).toBe(false);
  }
}, 20000);

test("native last-administrator and current-authority guards reject unsafe or stale writers atomically", async () => {
  const api = await ready();
  const users = Schema.decodeUnknownSync(userListOutputSchema)(
    await (await api.send("/api/users")).json(),
  ).users;
  const administrator = users[0]!;
  expect(
    (await api.send("/api/users/" + administrator.id, "PATCH", { role: "viewer" })).status,
  ).toBe(400);
  expect(
    (
      await api.send("/api/users/" + administrator.id + "/reset-password", "POST", {
        newPassword: "SYNTHETIC_REPLACEMENT_2add",
        reason: "Recuperação sintética",
      })
    ).status,
  ).toBe(400);
  await expect(
    api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* VaultLifecycleService).withVault((vault) =>
          Effect.try({
            try: () =>
              deleteLocalUser(
                vault,
                { id: administrator.id, name: administrator.name, role: administrator.role },
                administrator.id,
              ),
            catch: (error) => error,
          }),
        );
      }),
    ),
  ).rejects.toThrow("conflict");
  const created = await api.send("/api/users", "POST", {
    name: "Segunda administradora",
    email: "second-admin@example.invalid",
    password: "SYNTHETIC_SECOND_ADMIN_PASSWORD_9d3e",
    role: "admin",
  });
  expect(created.status).toBe(201);
  const second = Schema.decodeUnknownSync(userListOutputSchema)(await created.json()).users[0]!;
  const secondLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: "second-admin@example.invalid", password: "SYNTHETIC_SECOND_ADMIN_PASSWORD_9d3e" },
    "",
  );
  const secondCookie = cookie(secondLogin);
  expect(
    (await api.send("/api/users/" + administrator.id, "PATCH", { role: "viewer" }, secondCookie))
      .status,
  ).toBe(200);
  await expect(
    api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* NativeClinicalService).perform(administrator, (r) =>
          r.agenda.create({
            patientName: "forbidden stale writer",
            startsAt: "2026-11-01T12:00:00.000Z",
          }),
        );
      }),
    ),
  ).rejects.toThrow("Permissões alteradas");
  expect((await api.send("/api/users/" + administrator.id, "DELETE", undefined, "")).status).toBe(
    401,
  );
  expect((await api.send("/api/users/" + second.id, "DELETE")).status).toBe(403);
  expect(
    (await api.send("/api/users/" + second.id, "DELETE", undefined, secondCookie)).status,
  ).toBe(400);
  expect(
    (
      await api.send(
        "/api/users/00000000-0000-4000-8000-000000000099",
        "DELETE",
        undefined,
        secondCookie,
      )
    ).status,
  ).toBe(404);
  const removed = await api.send(
    "/api/users/" + administrator.id,
    "DELETE",
    undefined,
    secondCookie,
  );
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ ok: true });
  expect((await api.send("/api/users")).status).toBe(401);
  const remaining = Schema.decodeUnknownSync(userListOutputSchema)(
    await (await api.send("/api/users", "GET", undefined, secondCookie)).json(),
  ).users;
  expect(remaining.map((entry) => entry.id)).toEqual([second.id]);
  const profiles = Schema.decodeUnknownSync(
    Schema.Struct({ profiles: Schema.Array(Schema.Struct({ id: Schema.String })) }),
  )(await (await api.send("/api/auth/profiles", "GET", undefined, "")).json());
  expect(profiles.profiles.map((entry) => entry.id)).toEqual([second.id]);
  const removedAudit = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (
      await api.send("/api/audit-events?type=UserRemoved.v1", "GET", undefined, secondCookie)
    ).json(),
  ).auditEvents;
  expect(removedAudit.length).toBeGreaterThan(0);
}, 20000);

test("filtered patient audit and chart export retain reassigned appointments and pending items", async () => {
  const api = await ready();
  const patientA = await api.patient("11122233396");
  const patientB = await api.patient("98765432100");
  const appointmentEnvelope = Schema.Struct({
    appointment: Schema.Struct({ id: Schema.String, updatedAt: Schema.String }),
  });
  const pendingEnvelope = Schema.Struct({
    item: Schema.Struct({ id: Schema.String }),
  });
  const exportEnvelope = Schema.Struct({
    auditEvents: Schema.Array(Schema.Struct({ id: Schema.String, type: Schema.String })),
  });

  // Create an unlinked appointment (vault-scoped), link it to A, move A -> B, then unlink.
  const createdAppointment = await api.send("/api/appointments", "POST", {
    patientId: null,
    patientName: "Agenda reatribuível",
    startsAt: "2026-11-02T14:00:00.000Z",
  });
  expect(createdAppointment.status).toBe(201);
  const { appointment } = Schema.decodeUnknownSync(appointmentEnvelope)(
    await createdAppointment.json(),
  );
  const linkedA = await api.send(`/api/appointments/${appointment.id}`, "PATCH", {
    patientId: patientA.id,
    expectedUpdatedAt: appointment.updatedAt,
  });
  expect(linkedA.status).toBe(200);
  const { appointment: afterA } = Schema.decodeUnknownSync(appointmentEnvelope)(
    await linkedA.json(),
  );
  const movedB = await api.send(`/api/appointments/${appointment.id}`, "PATCH", {
    patientId: patientB.id,
    expectedUpdatedAt: afterA.updatedAt,
  });
  expect(movedB.status).toBe(200);
  const { appointment: afterB } = Schema.decodeUnknownSync(appointmentEnvelope)(
    await movedB.json(),
  );
  expect(
    (
      await api.send(`/api/appointments/${appointment.id}`, "PATCH", {
        patientId: null,
        expectedUpdatedAt: afterB.updatedAt,
      })
    ).status,
  ).toBe(200);

  // Repeat reassignment on a pending item initially created without a patient.
  const createdPending = await api.send("/api/pending-items", "POST", {
    title: "Pendência reatribuível",
    patientId: null,
  });
  expect(createdPending.status).toBe(201);
  const { item: pending } = Schema.decodeUnknownSync(pendingEnvelope)(await createdPending.json());
  expect(
    (await api.send(`/api/pending-items/${pending.id}`, "PATCH", { patientId: patientA.id }))
      .status,
  ).toBe(200);
  expect(
    (await api.send(`/api/pending-items/${pending.id}`, "PATCH", { patientId: patientB.id }))
      .status,
  ).toBe(200);
  expect(
    (await api.send(`/api/pending-items/${pending.id}`, "PATCH", { patientId: null })).status,
  ).toBe(200);

  const unfiltered = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await (await api.send("/api/audit-events?limit=100")).json(),
  ).auditEvents;

  for (const patient of [patientA, patientB]) {
    const filtered = Schema.decodeUnknownSync(auditEventListOutputSchema)(
      await (await api.send(`/api/audit-events?patientId=${patient.id}&limit=100`)).json(),
    ).auditEvents;
    const expected = unfiltered.filter((entry) => entry.patientId === patient.id);
    expect(filtered.map((entry) => entry.id)).toEqual(expected.map((entry) => entry.id));
    expect(filtered.some((entry) => entry.type === "appointment.updated")).toBe(true);
    expect(filtered.some((entry) => entry.type === "PendingItemUpdated.v1")).toBe(true);

    const exported = await api.send(`/api/exports/patients/${patient.id}/chart`, "POST", {
      confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
      purpose: "Verificação sintética de auditoria após reatribuição",
    });
    expect(exported.status).toBe(200);
    const chartExport = Schema.decodeUnknownSync(exportEnvelope)(await exported.json());
    const exportedIds = chartExport.auditEvents.map((entry) => entry.id);
    // Chart export appends its own access/export audit event before reading history.
    expect(exportedIds.slice(exportedIds.length - expected.length)).toEqual(
      expected.map((entry) => entry.id),
    );
    expect(chartExport.auditEvents.some((entry) => entry.type === "appointment.updated")).toBe(
      true,
    );
    expect(chartExport.auditEvents.some((entry) => entry.type === "PendingItemUpdated.v1")).toBe(
      true,
    );
  }
}, 20000);
