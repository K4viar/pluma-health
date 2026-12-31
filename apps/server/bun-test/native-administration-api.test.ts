import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { sessionListOutputSchema, userListOutputSchema } from "@pluma/contracts/auth";
import { dashboardOutputSchema } from "@pluma/contracts/dashboard";
import { deleteLocalUser } from "@pluma/server-runtime/native-auth";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { extractCookie, readJson, createNativeHttpFixture } from "./native-http-helpers";

test("native administrator manages settings, dashboard, templates, roles, credentials, PINs, sessions and signed audit", async () => {
  await using api = await createNativeHttpFixture();
  const patient = await api.patient();
  await api.expectStatus(200, "/api/settings", "PATCH", {
    clinicName: "Clínica Sintética",
    physicianName: "Médica Sintética",
    crmUf: "CRM sintético",
  });
  expect((await (await api.send("/api/settings")).json()).clinicName).toBe("Clínica Sintética");
  const dashboard = await readJson(dashboardOutputSchema, await api.send("/api/dashboard"));
  expect(dashboard.stats.totalPatients).toBe(1);
  expect(dashboard.recentPatients[0]?.id).toBe(patient.id);
  const templates = await (await api.send("/api/consultation-templates")).json();
  expect(templates.templates).toHaveLength(2);
  expect(templates.templates[0].contentJson.type).toBe("doc");
  const auditEvents = (
    await readJson(auditEventListOutputSchema, await api.send("/api/audit-events?limit=100"))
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
  const user = (await api.read(userListOutputSchema, 201, "/api/users", "POST", account)).users[0]!;
  expect(user.role).toBe("viewer");
  expect(user.hasPin).toBe(true);
  await api.expectStatus(403, "/api/auth/sign-up/email", "POST", account);

  const login = await api.send(
    "/api/auth/sign-in/pin",
    "POST",
    { userId: user.id, pin: account.pin },
    "",
  );
  expect(login.status).toBe(200);
  const viewerCookie = extractCookie(login);
  await api.expectStatus(403, "/api/users", "GET", undefined, viewerCookie);
  await api.expectStatus(403, "/api/settings", "PATCH", { clinicName: "forbidden" }, viewerCookie);
  await api.expectStatus(403, "/api/audit-events", "GET", undefined, viewerCookie);
  await api.expectStatus(
    403,
    "/api/appointments",
    "POST",
    { patientName: "forbidden", startsAt: "2026-11-01T12:00:00.000Z" },
    viewerCookie,
  );
  await api.expectStatus(200, "/api/dashboard", "GET", undefined, viewerCookie);
  const exportPath = "/api/exports/patients/" + patient.id + "/chart";
  const confirmedExport = {
    confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
    purpose: "Verificação sintética da política de exportação",
  };
  await api.expectStatus(403, exportPath, "POST", confirmedExport, viewerCookie);
  await api.expectStatus(200, exportPath, "POST", confirmedExport);
  await api.expectStatus(200, "/api/users/" + user.id, "PATCH", { role: "clinician" });
  const clinicianExport = await api.send(exportPath, "POST", confirmedExport, viewerCookie);
  expect(clinicianExport.status).toBe(200);
  expect(await clinicianExport.json()).toMatchObject({
    patient: { id: patient.id },
    encounterDocuments: [],
    auditEvents: [],
  });
  await api.expectStatus(
    201,
    "/api/appointments",
    "POST",
    { patientName: "Pessoa sintética", startsAt: "2026-11-01T12:00:00.000Z" },
    viewerCookie,
  );

  const reset = await api.send("/api/users/" + user.id + "/reset-password", "POST", {
    newPassword: "SYNTHETIC_REPLACED_PASSWORD_8acf",
    reason: "Recuperação solicitada presencialmente",
  });
  expect(reset.status).toBe(200);
  expect(
    (await (await api.send("/api/session", "GET", undefined, viewerCookie)).json()).authenticated,
  ).toBe(false);
  await api.expectStatus(
    401,
    "/api/auth/sign-in/password",
    "POST",
    { userId: user.id, password: account.password },
    "",
  );
  const nextLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { userId: user.id, password: "SYNTHETIC_REPLACED_PASSWORD_8acf" },
    "",
  );
  expect(nextLogin.status).toBe(200);
  const sessions = (
    await readJson(sessionListOutputSchema, await api.send("/api/users/" + user.id + "/sessions"))
  ).sessions;
  expect(sessions).toHaveLength(1);
  await api.expectStatus(200, "/api/users/sessions/" + sessions[0]!.id, "DELETE");
  expect(
    (await (await api.send("/api/session", "GET", undefined, extractCookie(nextLogin))).json())
      .authenticated,
  ).toBe(false);
  const resetAudit = (
    await readJson(
      auditEventListOutputSchema,
      await api.send("/api/audit-events?type=AdministrativePasswordReset.v1"),
    )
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
  await using api = await createNativeHttpFixture();
  const users = (await readJson(userListOutputSchema, await api.send("/api/users"))).users;
  const administrator = users[0]!;
  await api.expectStatus(400, "/api/users/" + administrator.id, "PATCH", { role: "viewer" });
  await api.expectStatus(400, "/api/users/" + administrator.id + "/reset-password", "POST", {
    newPassword: "SYNTHETIC_REPLACEMENT_2add",
    reason: "Recuperação sintética",
  });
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
  const second = (
    await api.read(userListOutputSchema, 201, "/api/users", "POST", {
      name: "Segunda administradora",
      email: "second-admin@example.invalid",
      password: "SYNTHETIC_SECOND_ADMIN_PASSWORD_9d3e",
      role: "admin",
    })
  ).users[0]!;
  const secondLogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: "second-admin@example.invalid", password: "SYNTHETIC_SECOND_ADMIN_PASSWORD_9d3e" },
    "",
  );
  const secondCookie = extractCookie(secondLogin);
  await api.expectStatus(
    200,
    "/api/users/" + administrator.id,
    "PATCH",
    { role: "viewer" },
    secondCookie,
  );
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
  await api.expectStatus(401, "/api/users/" + administrator.id, "DELETE", undefined, "");
  await api.expectStatus(403, "/api/users/" + second.id, "DELETE");
  await api.expectStatus(400, "/api/users/" + second.id, "DELETE", undefined, secondCookie);
  await api.expectStatus(
    404,
    "/api/users/00000000-0000-4000-8000-000000000099",
    "DELETE",
    undefined,
    secondCookie,
  );
  const removed = await api.send(
    "/api/users/" + administrator.id,
    "DELETE",
    undefined,
    secondCookie,
  );
  expect(removed.status).toBe(200);
  expect(await removed.json()).toEqual({ ok: true });
  await api.expectStatus(401, "/api/users");
  const remaining = (
    await readJson(
      userListOutputSchema,
      await api.send("/api/users", "GET", undefined, secondCookie),
    )
  ).users;
  expect(remaining.map((entry) => entry.id)).toEqual([second.id]);
  const profiles = await readJson(
    Schema.Struct({ profiles: Schema.Array(Schema.Struct({ id: Schema.String })) }),
    await api.send("/api/auth/profiles", "GET", undefined, ""),
  );
  expect(profiles.profiles.map((entry) => entry.id)).toEqual([second.id]);
  const removedAudit = (
    await readJson(
      auditEventListOutputSchema,
      await api.send("/api/audit-events?type=UserRemoved.v1", "GET", undefined, secondCookie),
    )
  ).auditEvents;
  expect(removedAudit.length).toBeGreaterThan(0);
}, 20000);

test("filtered patient audit and chart export retain reassigned appointments and pending items", async () => {
  await using api = await createNativeHttpFixture();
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
  const { appointment } = await api.read(appointmentEnvelope, 201, "/api/appointments", "POST", {
    patientId: null,
    patientName: "Agenda reatribuível",
    startsAt: "2026-11-02T14:00:00.000Z",
  });
  const { appointment: afterA } = await api.read(
    appointmentEnvelope,
    200,
    `/api/appointments/${appointment.id}`,
    "PATCH",
    {
      patientId: patientA.id,
      expectedUpdatedAt: appointment.updatedAt,
    },
  );
  const { appointment: afterB } = await api.read(
    appointmentEnvelope,
    200,
    `/api/appointments/${appointment.id}`,
    "PATCH",
    {
      patientId: patientB.id,
      expectedUpdatedAt: afterA.updatedAt,
    },
  );
  await api.expectStatus(200, `/api/appointments/${appointment.id}`, "PATCH", {
    patientId: null,
    expectedUpdatedAt: afterB.updatedAt,
  });

  // Repeat reassignment on a pending item initially created without a patient.
  const { item: pending } = await api.read(pendingEnvelope, 201, "/api/pending-items", "POST", {
    title: "Pendência reatribuível",
    patientId: null,
  });
  await api.expectStatus(200, `/api/pending-items/${pending.id}`, "PATCH", {
    patientId: patientA.id,
  });
  await api.expectStatus(200, `/api/pending-items/${pending.id}`, "PATCH", {
    patientId: patientB.id,
  });
  await api.expectStatus(200, `/api/pending-items/${pending.id}`, "PATCH", { patientId: null });

  const unfiltered = (
    await readJson(auditEventListOutputSchema, await api.send("/api/audit-events?limit=100"))
  ).auditEvents;

  for (const patient of [patientA, patientB]) {
    const filtered = (
      await readJson(
        auditEventListOutputSchema,
        await api.send(`/api/audit-events?patientId=${patient.id}&limit=100`),
      )
    ).auditEvents;
    const expected = unfiltered.filter((entry) => entry.patientId === patient.id);
    expect(filtered.map((entry) => entry.id)).toEqual(expected.map((entry) => entry.id));
    expect(filtered.some((entry) => entry.type === "appointment.updated")).toBe(true);
    expect(filtered.some((entry) => entry.type === "PendingItemUpdated.v1")).toBe(true);

    const chartExport = await api.read(
      exportEnvelope,
      200,
      `/api/exports/patients/${patient.id}/chart`,
      "POST",
      {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
        purpose: "Verificação sintética de auditoria após reatribuição",
      },
    );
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
