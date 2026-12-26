import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { Vault } from "@pluma/vault-store";
import { NativeClinicalService } from "@pluma/server-runtime/native-clinical";
import { readLocalAuthState } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { verifyApiKey } from "@pluma/server-runtime/workspace-ops";
import type { TrashEntityType } from "@pluma/contracts/clinical/workspace-ops";
import { createNativeHttpFixture } from "./native-http-helpers";

type Fixture = Awaited<ReturnType<typeof createNativeHttpFixture>>;

async function json(api: Fixture, path: string, method = "GET", body?: unknown, status = 200) {
  const response = await api.send(path, method, body);
  const data = await response.json();
  expect({ status: response.status, error: data?.error }).toEqual({ status, error: undefined });
  return data;
}

async function inVault<A>(api: Fixture, work: (vault: Vault) => A) {
  return api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) => Effect.sync(() => work(vault))),
    ),
  );
}

test("patients, groups, operational tasks, alerts, and reversible trash use the authenticated HTTP front door", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const second = await api.patient("98765432100");
    const groupPath = "/api/patient-groups";
    const { group } = await json(
      api,
      groupPath,
      "POST",
      { name: "Grupo de retorno", color: "rose" },
      201,
    );
    const memberPath = `${groupPath}/${group.id}/members`;
    await json(api, memberPath, "POST", { patientIds: [patient.id, second.id, patient.id] });
    expect((await json(api, groupPath)).groups[0].patientIds).toEqual([patient.id, second.id]);
    await json(api, memberPath, "POST", { patientIds: [second.id], action: "remove" });
    expect((await json(api, groupPath)).groups[0].patientIds).toEqual([patient.id]);
    const directory = "/api/patient-directory/search";
    const filtered = await json(api, directory, "POST", {
      search: "grupo de retorno",
      order: "name",
      limit: 1,
    });
    expect(filtered.patients.map((row: { id: string }) => row.id)).toEqual([patient.id]);
    expect(filtered.completeness).toBeUndefined();
    const profile = `/api/patients/${patient.id}/extended`;
    const initialVersion = (await json(api, profile)).profile.updatedAt;
    await json(api, profile, "PUT", {
      expectedUpdatedAt: initialVersion,
      familyHistory: "História sintética",
      additionalPhones: [{ countryCode: "+55", number: "11900000000", kind: "mobile", note: "" }],
    });
    const standaloneCompleteness = await json(api, "/api/patients-completeness");
    expect(standaloneCompleteness.phone).toBe(1);
    const filteredWithCompleteness = await json(api, directory, "POST", {
      search: "grupo de retorno",
      order: "name",
      limit: 1,
      includeCompleteness: true,
    });
    expect(filteredWithCompleteness.patients.map((row: { id: string }) => row.id)).toEqual([
      patient.id,
    ]);
    expect(filteredWithCompleteness.completeness).toEqual(standaloneCompleteness);
    const reason = "Cadastro sintético duplicado";
    await json(api, `/api/patients/${patient.id}/archive`, "POST", { reason });
    expect(
      (
        await api.send(profile, "PUT", {
          expectedUpdatedAt: initialVersion,
          familyHistory: "Desatualizada",
        })
      ).status,
    ).toBe(409);
    await json(api, profile, "PUT", {
      expectedUpdatedAt: (await json(api, profile)).profile.updatedAt,
      consentNotes: "Conferido",
      archivedAt: null,
    });
    expect((await json(api, profile)).profile.archivedAt).toBeString();
    expect(
      (await json(api, "/api/patients/search", "POST", { search: patient.documentId })).total,
    ).toBe(0);
    expect(
      (await json(api, directory, "POST", { search: "grupo de retorno", order: "recent" })).total,
    ).toBe(0);
    expect((await json(api, "/api/trash?entityType=patient")).items).toEqual([
      expect.objectContaining({
        entityId: patient.id,
        title: patient.fullName,
        reason,
        deletedByName: api.admin.name,
      }),
    ]);
    await json(api, "/api/trash/restore", "POST", { entityId: patient.id, entityType: "patient" });
    expect((await json(api, profile)).profile).toMatchObject({
      archivedAt: null,
      familyHistory: "História sintética",
    });
    expect(
      (await json(api, "/api/patients/search", "POST", { search: patient.documentId })).total,
    ).toBe(1);

    const { appointment } = await json(
      api,
      "/api/appointments",
      "POST",
      {
        patientId: null,
        patientName: "Horário sintético",
        startsAt: new Date().toISOString(),
      },
      201,
    );
    const { item } = await json(
      api,
      "/api/pending-items",
      "POST",
      { title: "Conferir cadastro", patientId: patient.id },
      201,
    );
    const { appointment: linked } = await json(
      api,
      "/api/appointments",
      "POST",
      {
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: new Date(Date.now() + 86400000).toISOString(),
      },
      201,
    );
    const { appointment: otherLinked } = await json(
      api,
      "/api/appointments",
      "POST",
      {
        patientId: second.id,
        patientName: second.fullName,
        startsAt: new Date(Date.now() + 172800000).toISOString(),
      },
      201,
    );
    const appointments = await json(
      api,
      `/api/appointments?patientId=${patient.id}&status=scheduled`,
    );
    expect(appointments.total).toBe(1);
    expect(appointments.appointments.map((row: { id: string }) => row.id)).toEqual([linked.id]);
    expect(
      (await json(api, `/api/appointments?patientId=${second.id}`)).appointments.map(
        (row: { id: string }) => row.id,
      ),
    ).toEqual([otherLinked.id]);
    expect(
      (
        await json(api, `/api/pending-items?patientId=${patient.id}&status=open&scope=all`)
      ).items.map((row: { id: string }) => row.id),
    ).toEqual([item.id]);
    expect(
      (await json(api, `/api/pending-items?patientId=${second.id}&status=open&scope=all`)).items,
    ).toEqual([]);
    const pending = await json(api, "/api/pending-items?status=open&scope=all");
    expect(pending.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: item.id, title: "Conferir cadastro" }),
        expect.objectContaining({
          id: appointment.id,
          title: "Agendamento sem paciente vinculado",
        }),
      ]),
    );
    await json(api, `/api/pending-items/${appointment.id}`, "PATCH", { status: "done" });
    expect(
      (await json(api, "/api/pending-items?status=open")).items.map(
        (row: { id: string }) => row.id,
      ),
    ).not.toContain(appointment.id);
    await json(api, `/api/pending-items/${item.id}`, "DELETE", {
      reason: "Pendência em duplicidade",
    });
    await json(api, "/api/trash/restore", "POST", { entityId: item.id, entityType: "pendingItem" });
    expect((await json(api, "/api/pending-items?scope=mine&status=open")).items[0].id).toBe(
      item.id,
    );

    const notifications = "/api/notifications";
    const {
      alerts: [alert],
    } = await json(
      api,
      notifications,
      "POST",
      {
        category: "schedule",
        title: "Aviso sintético",
        body: "Teste",
        targetUserId: null,
        href: "/agenda",
      },
      201,
    );
    await json(api, `${notifications}/${alert.id}/read`, "POST");
    expect((await json(api, notifications)).alerts[0].readAt).toBeString();
    await json(
      api,
      notifications,
      "POST",
      {
        category: "clinical",
        title: "Segundo aviso",
        body: "",
        targetUserId: null,
        href: null,
      },
      201,
    );
    await json(api, `${notifications}/read-all`, "POST");
    expect(
      (await json(api, notifications)).alerts.filter(
        (row: { readAt: string | null }) => row.readAt === null,
      ),
    ).toHaveLength(0);
    const preferences = `${notifications}/preferences`;
    const { preferences: current } = await json(api, preferences);
    const { id: _id, userId: _user, updatedAt: _at, ...input } = current;
    await json(api, preferences, "PUT", {
      ...input,
      dailySummaryEnabled: true,
      dailySummaryTime: "17:45",
      bellSoundEnabled: true,
    });
    expect((await json(api, preferences)).preferences).toMatchObject({
      dailySummaryEnabled: true,
      dailySummaryTime: "17:45",
      bellSoundEnabled: true,
    });
  } finally {
    await api.close();
  }
});

test("patient filters follow current links and suppress reassigned or deleted automatic items", async () => {
  const api = await createNativeHttpFixture();
  try {
    const a = await api.patient();
    const b = await api.patient("98765432100");
    const unknown = crypto.randomUUID();
    const pending = (patientId: string) => json(api, `/api/pending-items?patientId=${patientId}`);
    const appointments = (patientId: string) =>
      json(api, `/api/appointments?patientId=${patientId}`);
    expect(await appointments(unknown)).toEqual({ appointments: [], total: 0 });
    expect((await pending(unknown)).items).toEqual([]);

    const { appointment } = await json(
      api,
      "/api/appointments",
      "POST",
      {
        patientId: a.id,
        patientName: a.fullName,
        startsAt: new Date().toISOString(),
      },
      201,
    );
    const apptPath = `/api/appointments/${appointment.id}`;
    await json(api, apptPath, "PATCH", { patientId: b.id });
    expect((await appointments(a.id)).total).toBe(0);
    expect((await appointments(b.id)).appointments).toMatchObject([{ id: appointment.id }]);
    await json(api, apptPath, "PATCH", { patientId: null });
    expect((await appointments(b.id)).total).toBe(0);
    expect((await json(api, "/api/pending-items")).items).toMatchObject([{ id: appointment.id }]);
    expect((await pending(b.id)).items).toEqual([]);

    const { consultation } = await json(
      api,
      "/api/consultations/start",
      "POST",
      {
        patientId: a.id,
      },
      201,
    );
    const { id, name, role } = await inVault(
      api,
      (vault) => readLocalAuthState(vault).state.users[0]!,
    );
    // Age only this synthetic encounter, without changing the system clock.
    await api.runtime.runPromise(
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform({ id, name, role }, ({ context }) => {
          const previous = context.require("consultation", consultation.id).entity;
          const startedAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
          context.save(
            "consultation",
            previous.id,
            { ...previous, startedAt },
            { startedAt },
            { reason: "Atendimento sintético antigo" },
          );
        }),
      ),
    );
    expect((await pending(a.id)).items).toMatchObject([{ id: consultation.id, patientId: a.id }]);
    const reason = "Arquivamento sintético";
    await json(api, `/api/patients/${a.id}/archive`, "POST", { reason });
    expect((await pending(a.id)).items).toEqual([]);
    expect(
      (await api.send(`/api/pending-items/${consultation.id}`, "PATCH", { status: "done" })).status,
    ).toBe(404);
    await json(api, "/api/trash/restore", "POST", { entityType: "patient", entityId: a.id });

    const itemPath = `/api/pending-items/${consultation.id}`;
    await json(api, itemPath, "PATCH", { patientId: b.id, consultationId: null });
    expect((await pending(a.id)).items).toEqual([]);
    expect((await pending(b.id)).items).toMatchObject([{ id: consultation.id, patientId: b.id }]);
    await json(api, itemPath, "DELETE", { reason: "Remoção sintética" });
    expect((await api.send(itemPath, "PATCH", { status: "open" })).status).toBe(404);
    expect((await pending(a.id)).items).toEqual([]);
    expect((await pending(b.id)).items).toEqual([]);
    expect((await json(api, "/api/pending-items")).items).toMatchObject([{ id: appointment.id }]);
  } finally {
    await api.close();
  }
});

test("organization trash restores each supported clinical record and retains the signed deletion", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const { consultation } = await json(
      api,
      "/api/consultations/start",
      "POST",
      { patientId: patient.id },
      201,
    );
    const encounter = `/api/consultations/${consultation.id}`;
    const { document } = await json(
      api,
      `/api/encounters/${consultation.id}/documents`,
      "POST",
      { title: "Documento sintético" },
      201,
    );
    const documentPath = `/api/encounters/${consultation.id}/documents/${document.id}`;
    const { template } = await json(
      api,
      "/api/library/templates",
      "POST",
      {
        title: "Modelo sintético",
        contentJson: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Modelo" }] }],
        },
      },
      201,
    );
    const { prompt } = await json(
      api,
      "/api/library/prompts",
      "POST",
      { name: "Prompt sintético", body: "Resumir" },
      201,
    );
    const thread = await json(
      api,
      "/api/assistant/threads",
      "POST",
      { title: "Conversa sintética" },
      201,
    );
    const { appointment } = await json(
      api,
      "/api/appointments",
      "POST",
      {
        patientId: patient.id,
        patientName: patient.fullName,
        startsAt: new Date().toISOString(),
      },
      201,
    );
    const rows = [
      ["encounterDocument", document.id, documentPath],
      ["consultation", consultation.id, encounter],
      ["documentTemplate", template.id, `/api/library/templates/${template.id}`],
      ["savedPrompt", prompt.id, `/api/library/prompts/${prompt.id}`],
      ["assistantThread", thread.id, `/api/assistant/threads/${thread.id}`],
      ["appointment", appointment.id, `/api/appointments/${appointment.id}`],
    ] as const satisfies readonly (readonly [TrashEntityType, string, string])[];
    for (const [, , path] of rows)
      await json(api, path, "DELETE", { reason: "Remoção sintética auditada" });
    const { items } = await json(api, "/api/trash");
    expect(items).toHaveLength(6);
    const { id, name, role } = await inVault(
      api,
      (vault) => readLocalAuthState(vault).state.users[0]!,
    );
    const actor = { id, name, role };
    const before = await inVault(api, (vault) => vault.verify().facts);
    expect(
      (
        await api.send("/api/trash/restore", "POST", {
          entityType: "encounterDocument",
          entityId: document.id,
        })
      ).status,
    ).toBe(404);
    for (const [entityType, entityId] of [rows[1], rows[0], ...rows.slice(2)]) {
      await json(api, "/api/trash/restore", "POST", { entityType, entityId });
      await api.runtime.runPromise(
        Effect.flatMap(NativeClinicalService, (service) =>
          service.perform(actor, ({ context }) => {
            const record = context.require(entityType, entityId);
            const facts = context.vault.readStream(record.streamId);
            expect(facts.at(-2)?.content.type).toEndWith("Trashed.v1");
            expect(facts.at(-1)?.content.type).toEndWith("Restored.v1");
          }),
        ),
      );
    }
    expect(await inVault(api, (vault) => vault.verify().facts)).toBeGreaterThanOrEqual(
      before + rows.length,
    );
    expect((await json(api, "/api/trash")).items).toHaveLength(0);
  } finally {
    await api.close();
  }
});

test("integration credentials stay private and anonymized exports omit patient identifiers", async () => {
  const contactName = "Contato Sintético Externo";
  let detectorAvailable = true;
  const api = await createNativeHttpFixture({
    models: {
      openMedPiiDetector: async (texts) => {
        if (!detectorAvailable) throw new Error("Detector indisponível");
        return texts.some((text) => text.includes(contactName))
          ? [{ text: contactName, category: "name" }]
          : [];
      },
    },
  });
  const requests: string[] = [];
  const secret = "Bearer SYNTHETIC_MCP_AUTH";
  const mcp = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname === "/redirect")
        return Response.redirect(new URL("/mcp", request.url));
      expect(request.headers.get("authorization")).toBe(secret);
      const { id, method } = await request.json();
      requests.push(method);
      if (method !== "initialize")
        expect(request.headers.get("mcp-session-id")).toBe("synthetic-session");
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "initialize")
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: { protocolVersion: "2025-11-25", capabilities: { tools: {} } },
          },
          { headers: { "MCP-Session-Id": "synthetic-session" } },
        );
      return new Response(
        `data: ${JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: { tools: [{ name: "exame_buscar" }, { name: "SYNTHETIC_MCP_AUTH" }] },
        })}\n\n`,
        { headers: { "Content-Type": "text/event-stream" } },
      );
    },
  });
  try {
    const keys = "/api/integrations/api-keys";
    const created = await api.send(keys, "POST", {
      name: "Chave sintética",
      keyType: "system",
      scopes: ["patients:read"],
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    const { key, token } = await created.json();
    expect(token).toMatch(/^ms_live_[a-f0-9]{64}$/u);
    expect(key).not.toHaveProperty("tokenHash");
    const { id, name, role } = await inVault(
      api,
      (vault) => readLocalAuthState(vault).state.users[0]!,
    );
    const actor = { id, name, role };
    await api.runtime.runPromise(
      Effect.flatMap(NativeClinicalService, (service) =>
        service.perform(actor, ({ context }) => {
          const record = context.require("apiKey", key.id).entity;
          const verifier = createHash("sha256").update(token).digest("hex");
          expect(record.tokenHash).toBeUndefined();
          expect(context.vault.readDeviceCredential("api-key", key.id)).toBe(verifier);
          expect(
            JSON.stringify(context.vault.readStream(context.require("apiKey", key.id).streamId)),
          ).not.toContain(verifier);
          expect(verifyApiKey(context.vault, token)).toMatchObject({
            ownerUserId: actor.id,
            scopes: ["patients:read"],
          });
        }),
      ),
    );
    expect(JSON.stringify(await json(api, keys))).not.toContain(token);
    await json(api, keys + "/" + key.id, "DELETE");
    expect(await inVault(api, (vault) => verifyApiKey(vault, token))).toBeNull();

    const servers = "/api/integrations/mcp-servers";
    const { server } = await json(
      api,
      servers,
      "POST",
      { name: "pacs", url: new URL("/mcp", mcp.url).href, authHeaderSecret: secret },
      201,
    );
    expect(server).toMatchObject({ hasSecret: true, lastTestStatus: null });
    const result = await json(api, `${servers}/${server.id}/test`, "POST");
    expect(result).toMatchObject({
      server: { lastTestStatus: "ok" },
      discoveredTools: ["exame_buscar"],
    });
    expect(requests).toEqual(["initialize", "notifications/initialized", "tools/list"]);
    expect(JSON.stringify(await json(api, servers))).not.toContain("SYNTHETIC_MCP_AUTH");
    await json(api, `${servers}/${server.id}`, "PATCH", {
      url: new URL("/redirect", mcp.url).href,
    });
    expect((await json(api, `${servers}/${server.id}/test`, "POST")).server.lastTestStatus).toBe(
      "error",
    );
    expect(requests).toHaveLength(3);
    expect(
      (await api.send(servers, "POST", { name: "Inválido", url: "file:///tmp/probe" })).status,
    ).toBe(400);

    const moved = await json(api, `${servers}/${server.id}`, "PATCH", {
      url: "https://replacement.invalid/mcp",
    });
    expect(moved.server.hasSecret).toBe(false);

    const calendar = "/api/integrations/google-calendar";
    const calendarData = {
      calendarId: "private-calendar@example.invalid",
      direction: "bidirectional_busy_only",
    };
    expect(
      (await api.send(calendar, "PUT", { ...calendarData, syncBusyBlocksOnly: false })).status,
    ).toBe(400);
    expect(
      (await api.send(calendar, "PUT", { ...calendarData, syncBusyBlocksOnly: true })).status,
    ).toBe(409);
    expect((await api.send(calendar + "/connect", "POST")).status).toBe(503);
    expect(await json(api, calendar)).toMatchObject({
      configured: false,
      status: "disconnected",
      binding: null,
    });

    const demographics = {
      fullName: "Identidade Sintética Especial",
      dateOfBirth: "1990-01-01",
      documentId: "93541134780",
      sexGender: "female",
      phone: "11900012345",
      email: "identidade-sintetica@example.invalid",
      address: "Rua Sintética, 215",
    };
    const { patient } = await json(
      api,
      "/api/patients",
      "POST",
      { requestId: crypto.randomUUID(), demographics },
      201,
    );
    const summaryPath = `/api/patients/${patient.id}/clinical-summary`;
    const { clinicalSummary } = await json(api, summaryPath);
    await json(api, summaryPath, "PATCH", {
      expectedUpdatedAt: clinicalSummary.updatedAt,
      activeProblems: `Sinal clínico. ${contactName}. ${patient.id} ${Object.values(demographics).join(" ")}`,
      allergies: "Penicilina",
      currentMedications: "Medicação sintética",
    });
    const exportPath = `/api/exports/patients/${patient.id}/anonymized-case`;
    expect((await api.send(exportPath, "GET")).ok).toBe(false);
    expect((await api.send(exportPath, "POST", {})).status).toBe(400);
    await json(api, "/api/settings/ai", "PUT", { deidentifier: { kind: "openmed_pii" } });
    detectorAvailable = false;
    expect(
      (await api.send(exportPath, "POST", { confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA" }))
        .status,
    ).toBe(409);
    detectorAvailable = true;
    const exported = await json(api, exportPath, "POST", {
      confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
    });
    expect(exported).toMatchObject({
      ageYears: expect.any(Number),
      sex: "female",
      allergies: "Penicilina",
    });
    expect(exported.activeProblems).toContain("Sinal clínico.");
    for (const value of [
      patient.id,
      contactName,
      demographics.fullName,
      demographics.phone,
      demographics.email,
      demographics.address,
      demographics.dateOfBirth,
      demographics.documentId,
    ]) {
      expect(JSON.stringify(exported)).not.toContain(value);
    }
  } finally {
    await mcp.stop(true);
    await api.close();
  }
});

test("case export cannot deliver or audit an old detector result after its route was revoked", async () => {
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  let pause = false,
    calls = 0;
  const api = await createNativeHttpFixture({
    models: {
      openMedPiiDetector: async () => {
        calls++;
        if (pause) {
          entered.resolve();
          await release.promise;
        }
        return [];
      },
    },
  });
  try {
    const patient = await api.patient();
    const select = () =>
      api.send("/api/settings/ai", "PUT", { deidentifier: { kind: "openmed_pii" } });
    const send = () =>
      api.send("/api/exports/patients/" + patient.id + "/anonymized-case", "POST", {
        confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
      });
    const exports = async () =>
      (await api.clinicalFacts()).filter((fact) => fact.content.type === "PatientChartExported.v1")
        .length;
    expect((await select()).ok).toBe(true);
    expect((await send()).ok).toBe(true);
    expect(await exports()).toBe(1);
    pause = true;
    const result = send();
    await entered.promise;
    try {
      expect((await api.send("/api/settings/ai", "PUT", {})).ok).toBe(true);
      expect((await select()).ok).toBe(true);
    } finally {
      release.resolve();
    }
    const response = await result;
    expect(await exports()).toBe(1);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain('"activeProblems"');
    expect(calls).toBe(2);
  } finally {
    release.resolve();
    await api.close();
  }
}, 15000);
