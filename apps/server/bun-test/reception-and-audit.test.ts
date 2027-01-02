import { afterEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { waitlistEntrySchema } from "@pluma/contracts/clinical/schedule";
import { NativePatientSchema } from "@pluma/contracts/native-patient";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type PrepareDocumentReview,
  type ConfirmDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { recordDocumentDeliveryOutputSchema } from "@pluma/contracts/clinical/document-delivery";
import { dashboardOutputSchema, dashboardQueueOutputSchema } from "@pluma/contracts/dashboard";
import { serverWebSocketMessageSchema, webSocketTicketPath } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import { WebSocket } from "ws";
import { readJson, createNativeHttpFixture, issueWebSocketProtocol } from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  const results = await Promise.allSettled(fixtures.splice(0).map((f) => f.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});

async function ready() {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  return api;
}

async function createUserSession(
  api: Awaited<ReturnType<typeof ready>>,
  role: "reception" | "clinician" | "viewer",
  suffix: string,
) {
  return api.createUserSession(role, {
    name: `${role} sintético ${suffix}`,
    email: `${role}-${suffix}@example.invalid`,
    password: `SYNTHETIC_${role.toUpperCase()}_PASSWORD_${suffix}`,
  });
}

async function openEventsWs(api: Awaited<ReturnType<typeof ready>>, credentials: string) {
  const socket = new WebSocket(
    api.origin.replace("http:", "ws:") + "/ws",
    [await issueWebSocketProtocol(api.origin, credentials)],
    { headers: { Cookie: credentials, Origin: api.origin } },
  );
  sockets.push(socket);
  const messages: ServerWebSocketMessage[] = [];
  const waiters = new Set<(message: ServerWebSocketMessage) => void>();
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") throw new Error("Expected text WS frame");
    const parsed = Schema.decodeUnknownSync(serverWebSocketMessageSchema)(JSON.parse(event.data));
    messages.push(parsed);
    for (const waiter of waiters) waiter(parsed);
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("WS upgrade refused")), { once: true });
  });
  const wait = (predicate: (message: ServerWebSocketMessage) => boolean, timeoutMs = 4000) => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<ServerWebSocketMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(onMessage);
        reject(new Error(`WS message timeout. Saw: ${JSON.stringify(messages)}`));
      }, timeoutMs);
      const onMessage = (message: ServerWebSocketMessage) => {
        if (!predicate(message)) return;
        clearTimeout(timer);
        waiters.delete(onMessage);
        resolve(message);
      };
      waiters.add(onMessage);
    });
  };
  socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
  await wait((message) => message.type === "connection.ready");
  return { socket, messages, wait };
}

function cpfCheckDigit(base: number[]) {
  const sum = base.reduce((acc, d, idx) => acc + d * (base.length + 1 - idx), 0);
  const rem = (sum * 10) % 11;
  return rem === 10 ? 0 : rem;
}

function syntheticCpf(seed: number) {
  const digits = Array.from({ length: 9 }, (_, i) => ((seed + i * 7 + 3) % 9) + 1);
  const d1 = cpfCheckDigit(digits);
  const d2 = cpfCheckDigit([...digits, d1]);
  return [...digits, d1, d2].join("");
}

const patientEnvelopeSchema = Schema.Struct({ patient: NativePatientSchema });
const unknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown);

test("reception role positive matrix and strict clinical isolation across HTTP and WebSocket", async () => {
  const api = await ready();
  const reception = await createUserSession(api, "reception", "r1");
  const clinician = await createUserSession(api, "clinician", "c1");

  // 1. Positive: queue dashboard returns 200 and omits worklist
  const queueBody = await api.read(
    unknownRecordSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    reception.cookie,
  );
  expect("worklist" in queueBody).toBe(false);
  const queue = Schema.decodeUnknownSync(dashboardQueueOutputSchema)(queueBody);
  expect(Array.isArray(queue.todayAppointments)).toBe(true);

  // 2. Positive: connect WS /ws as reception
  const ws = await openEventsWs(api, reception.cookie);

  // 3. Positive: create patient, search, directory search, completeness, patch
  const cpf = syntheticCpf(11);
  const createdPatient = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Recepção Sintético",
          dateOfBirth: "1990-05-10",
          sexGender: "female",
          documentId: cpf,
          phone: "(11) 99999-1111",
          email: "paciente@example.invalid",
          address: "Rua Teste, 123",
          notes: "",
        },
      },
      reception.cookie,
    )
  ).patient;

  // Reception receives patient record.changed on /ws
  await ws.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      m.event.entityType === "patient" &&
      m.event.entityId === createdPatient.id,
  );

  await api.expectStatus(
    200,
    "/api/patients/search",
    "POST",
    { search: "Recepção", limit: 10, offset: 0 },
    reception.cookie,
  );
  await api.expectStatus(200, "/api/patients?search=Recep", "GET", undefined, reception.cookie);
  const directoryRes = await api.send(
    "/api/patient-directory/search",
    "POST",
    { search: "Recep", order: "name", limit: 10, offset: 0 },
    reception.cookie,
  );
  expect(directoryRes.status).toBe(200);
  const directoryBody = await directoryRes.json();
  expect(directoryBody.patients[0]?.id).toBe(createdPatient.id);
  await api.expectStatus(200, "/api/patients-completeness", "GET", undefined, reception.cookie);
  await api.expectStatus(
    200,
    `/api/patients/${createdPatient.id}`,
    "PATCH",
    {
      requestId: crypto.randomUUID(),
      expectedRevision: createdPatient.revision,
      reason: "Atualização telefônica pela recepção",
      demographics: {
        fullName: createdPatient.fullName,
        dateOfBirth: createdPatient.dateOfBirth,
        sexGender: createdPatient.sexGender,
        documentId: createdPatient.documentId,
        phone: "(11) 98888-2222",
        email: createdPatient.email,
        address: createdPatient.address,
        notes: createdPatient.notes,
      },
    },
    reception.cookie,
  );

  // Reception GET /api/patients/:id (depends on packages/clinical-facts/src/patient.ts allowing patients:read)
  await api.expectStatus(
    200,
    `/api/patients/${createdPatient.id}`,
    "GET",
    undefined,
    reception.cookie,
  );

  // 4. Positive: schedule appointment (targeting a clinical professional), list, update, waitlist, schedule reads
  const startsAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  // Reception cannot book an appointment without selecting a clinical professional
  await api.expectStatus(
    400,
    "/api/appointments",
    "POST",
    {
      requestId: crypto.randomUUID(),
      patientId: createdPatient.id,
      patientName: createdPatient.fullName,
      startsAt,
      durationMinutes: 30,
      reason: "Agendamento sem profissional",
      notes: "",
    },
    reception.cookie,
  );

  const appt = (
    await api.read(
      appointmentOutputSchema,
      201,
      "/api/appointments",
      "POST",
      {
        requestId: crypto.randomUUID(),
        patientId: createdPatient.id,
        patientName: createdPatient.fullName,
        clinicianUserId: clinician.user.id,
        startsAt,
        durationMinutes: 30,
        reason: "Primeira consulta",
        notes: "",
      },
      reception.cookie,
    )
  ).appointment;

  // Reception receives appointment record.changed on /ws
  await ws.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      m.event.entityType === "appointment" &&
      m.event.entityId === appt.id,
  );

  await api.expectStatus(200, "/api/appointments", "GET", undefined, reception.cookie);
  await api.expectStatus(
    200,
    `/api/appointments/${appt.id}`,
    "PATCH",
    { notes: "Confirmado por telefone" },
    reception.cookie,
  );
  // Non-rescheduling PATCH still refuses empty or non-clinician clinicianUserId
  await api.expectStatus(
    400,
    `/api/appointments/${appt.id}`,
    "PATCH",
    { status: "cancelled", statusReason: "Teste", clinicianUserId: "" },
    reception.cookie,
  );
  await api.expectStatus(
    404,
    `/api/appointments/${appt.id}`,
    "PATCH",
    { status: "cancelled", statusReason: "Teste", clinicianUserId: reception.user.id },
    reception.cookie,
  );
  await api.expectStatus(200, "/api/schedule/professionals", "GET", undefined, reception.cookie);
  await api.expectStatus(200, "/api/schedule/locations", "GET", undefined, reception.cookie);
  await api.expectStatus(200, "/api/schedule/services", "GET", undefined, reception.cookie);
  await api.expectStatus(200, "/api/schedule/blocks", "GET", undefined, reception.cookie);
  await api.expectStatus(200, "/api/schedule/holidays", "GET", undefined, reception.cookie);
  await api.expectStatus(
    200,
    "/api/schedule/holidays/upcoming?fromDate=2026-12-01&days=30",
    "GET",
    undefined,
    reception.cookie,
  );
  await api.expectStatus(
    200,
    `/api/schedule/slots?fromDate=2026-12-28&toDate=2026-12-28&clinicianUserId=${clinician.user.id}`,
    "GET",
    undefined,
    reception.cookie,
  );
  await api.expectStatus(
    200,
    "/api/schedule/conflicts",
    "POST",
    { startsAt, durationMinutes: 30, clinicianUserId: clinician.user.id },
    reception.cookie,
  );

  const waitlistId = (
    await api.read(
      waitlistEntrySchema,
      201,
      "/api/schedule/waitlist",
      "POST",
      {
        patientId: createdPatient.id,
        patientName: createdPatient.fullName,
        preferredPeriod: "Manhã",
        notes: "Encaixe se abrir vaga",
      },
      reception.cookie,
    )
  ).id;
  await api.expectStatus(200, "/api/schedule/waitlist", "GET", undefined, reception.cookie);
  await api.expectStatus(
    200,
    `/api/schedule/waitlist/${waitlistId}`,
    "PATCH",
    { notes: "Atualizado" },
    reception.cookie,
  );
  await api.expectStatus(
    200,
    `/api/schedule/waitlist/${waitlistId}`,
    "DELETE",
    undefined,
    reception.cookie,
  );

  // 5. Clinician starts encounter -> must trigger clinical record.changed that reception MUST NOT receive
  const consultationId = (
    await api.startConsultation(
      { patientId: createdPatient.id, appointmentId: null },
      clinician.cookie,
    )
  ).id;

  // Give WS a brief window to deliver any leaked event
  await new Promise((resolve) => setTimeout(resolve, 150));
  const leakedClinicalEvents = ws.messages.filter(
    (m) =>
      m.type === "server.event" &&
      (m.event.type === "encounter.focus.changed" ||
        m.event.type === "audit.appended" ||
        m.event.type === "ai.settings.changed" ||
        m.event.type === "job.created" ||
        (m.event.type === "record.changed" &&
          !new Set([
            "patient",
            "appointment",
            "waitlistEntry",
            "clinicLocation",
            "clinicService",
            "scheduleAvailability",
            "scheduleBlock",
            "holidayPreference",
          ]).has(m.event.entityType))),
  );
  expect(leakedClinicalEvents).toEqual([]);

  // 6. Negative matrix: reception gets 403 on all clinical/admin/audit endpoints & encounter WS ticket
  const forbiddenGets = [
    "/api/dashboard",
    `/api/consultations?patientId=${createdPatient.id}`,
    `/api/consultations/${consultationId}`,
    `/api/prescriptions?patientId=${createdPatient.id}`,
    `/api/exam-requests?patientId=${createdPatient.id}`,
    `/api/certificates?patientId=${createdPatient.id}`,
    `/api/patient-documents?patientId=${createdPatient.id}`,
    `/api/patients/${createdPatient.id}/labs`,
    `/api/patients/${createdPatient.id}/vital-signs`,
    `/api/patients/${createdPatient.id}/safety`,
    `/api/patients/${createdPatient.id}/extended`,
    `/api/patients/${createdPatient.id}/care-plan`,
    `/api/patients/${createdPatient.id}/return-review?consultationId=${consultationId}`,
    `/api/patients/${createdPatient.id}/clinical-summary`,
    `/api/patients/${createdPatient.id}/exam-tracking`,
    `/api/patients/${createdPatient.id}/longitudinal`,
    `/api/encounters/${consultationId}/transcripts`,
    `/api/encounters/${consultationId}/scribe/decisions`,
    `/api/assistant/patients/${createdPatient.id}/overview-version`,
    "/api/audit-events",
    "/api/audit-events/export.csv",
    "/api/users",
    "/api/settings",
    "/api/pending-items",
    "/api/trash",
    "/api/integrations/api-keys",
    "/api/integrations/mcp-servers",
    "/api/schedule/availability",
  ];
  for (const path of forbiddenGets) {
    const res = await api.send(path, "GET", undefined, reception.cookie);
    expect({ path, status: res.status }).toEqual({ path, status: 403 });
  }

  await api.expectStatus(
    403,
    "/api/consultations/start",
    "POST",
    { patientId: createdPatient.id, appointmentId: appt.id },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    `/api/exports/patients/${createdPatient.id}/chart`,
    "POST",
    {
      confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
      purpose: "Tentativa indevida pela recepção",
    },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    "/api/settings",
    "PATCH",
    { clinicName: "Blocked" },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    "/api/document-delivery",
    "POST",
    {
      action: "confirm",
      requestId: crypto.randomUUID(),
      patientId: createdPatient.id,
      documentType: "prescription",
      documentId: crypto.randomUUID(),
      expectedSourceHead: "A".repeat(43),
      channel: "paper_handover",
    },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    `/api/document-delivery?patientId=${createdPatient.id}`,
    "GET",
    undefined,
    reception.cookie,
  );
  await api.expectStatus(403, "/api/return-requests", "GET", undefined, reception.cookie);
  await api.expectStatus(
    403,
    "/api/return-requests",
    "POST",
    {
      patientId: createdPatient.id,
      reason: "Tentativa indevida pela recepção",
    },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    webSocketTicketPath,
    "POST",
    { purpose: "encounter", encounterId: consultationId },
    reception.cookie,
  );
  for (const path of [
    `/api/encounters/${consultationId}/scribe/propose`,
    `/api/encounters/${consultationId}/capture-session`,
    `/api/assistant/patients/${createdPatient.id}/overview-summary`,
  ]) {
    const res = await api.send(path, "POST", {}, reception.cookie);
    expect({ path, status: res.status }).toEqual({ path, status: 403 });
  }

  // Clinical groups stay isolated from reception in directory search
  const groupId = (
    await api.read(
      Schema.Struct({ group: Schema.Struct({ id: Schema.String }) }),
      201,
      "/api/patient-groups",
      "POST",
      {
        name: "Oncologia sigilosa",
        description: "Grupo clínico restrito",
        color: "#1f5f5b",
        patientIds: [createdPatient.id],
      },
    )
  ).group.id;
  await api.expectStatus(
    403,
    "/api/patient-directory/search",
    "POST",
    { search: "", order: "recent", groupId, offset: 0, limit: 20 },
    reception.cookie,
  );
  const groupSearch = await readJson(
    Schema.Struct({ patients: Schema.Array(Schema.Unknown) }),
    await api.send(
      "/api/patient-directory/search",
      "POST",
      { search: "Oncologia", order: "recent", offset: 0, limit: 20 },
      reception.cookie,
    ),
  );
  expect(groupSearch.patients).toHaveLength(0);

  // Reception CANNOT delete appointments linked to a completed consultation
  const linkedAppt = (
    await api.read(
      appointmentOutputSchema,
      201,
      "/api/appointments",
      "POST",
      {
        requestId: crypto.randomUUID(),
        patientId: createdPatient.id,
        patientName: createdPatient.fullName,
        clinicianUserId: clinician.user.id,
        startsAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
        durationMinutes: 30,
        reason: "Consulta vinculada",
        notes: "",
      },
      reception.cookie,
    )
  ).appointment;
  // Close earlier in-progress encounter, start & complete a consultation on linkedAppt
  const prevEnc = (
    await readJson(consultationOutputSchema, await api.send(`/api/consultations/${consultationId}`))
  ).consultation;
  const prevFilled = (
    await readJson(
      consultationOutputSchema,
      await api.send(`/api/consultations/${consultationId}`, "PATCH", {
        expectedUpdatedAt: prevEnc.updatedAt,
        reasonForEncounter: "Motivo",
        assessment: "Avaliação",
        plan: "Conduta",
      }),
    )
  ).consultation;
  await api.expectStatus(200, `/api/consultations/${consultationId}/complete`, "POST", {
    expectedUpdatedAt: prevFilled.updatedAt,
  });
  const linkedEnc = await api.startConsultation({
    patientId: createdPatient.id,
    appointmentId: linkedAppt.id,
  });
  const linkedFilled = (
    await readJson(
      consultationOutputSchema,
      await api.send(`/api/consultations/${linkedEnc.id}`, "PATCH", {
        expectedUpdatedAt: linkedEnc.updatedAt,
        reasonForEncounter: "Motivo",
        assessment: "Avaliação",
        plan: "Conduta",
      }),
    )
  ).consultation;
  await api.expectStatus(200, `/api/consultations/${linkedEnc.id}/complete`, "POST", {
    expectedUpdatedAt: linkedFilled.updatedAt,
  });
  await api.expectStatus(
    409,
    `/api/appointments/${linkedAppt.id}`,
    "DELETE",
    { reason: "Tentativa indevida em concluído" },
    reception.cookie,
  );

  // Reception CAN delete/trash an unlinked scheduled appointment AND undo it via appointment trash
  await api.expectStatus(
    200,
    `/api/appointments/${appt.id}`,
    "DELETE",
    { reason: "Desmarcado pela recepção" },
    reception.cookie,
  );
  const trashedItems = (
    await api.read(
      Schema.Struct({ items: Schema.Array(Schema.Struct({ entityId: Schema.String })) }),
      200,
      "/api/trash?entityType=appointment",
      "GET",
      undefined,
      reception.cookie,
    )
  ).items;
  expect(trashedItems.some((item) => item.entityId === appt.id)).toBe(true);
  await api.expectStatus(
    200,
    "/api/trash/restore",
    "POST",
    { entityType: "appointment", entityId: appt.id },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    "/api/trash/restore",
    "POST",
    { entityType: "consultation", entityId: consultationId },
    reception.cookie,
  );
});

test("dashboard worklist counts and document-delivery toggle undeliveredDocuments", async () => {
  const api = await ready();
  await api.expectStatus(200, "/api/auth/profile", "PATCH", {
    professionalDocumentProfile: {
      crmNumber: "123456",
      crmUf: "SP",
      rqe: { kind: "none_declared" },
      phone: "11999990000",
      email: null,
      address: "Rua Clínica Sintética, 100",
    },
  });
  const patient = await api.patient();
  const encounter = await api.startConsultation({
    patientId: patient.id,
    appointmentId: null,
  });

  // Internal-only (clinical_record) documents are rejected by delivery and omitted from undeliveredDocuments
  const internalPrepRes = await api.send("/api/document-reviews/prepare", "POST", {
    target: { operation: "create" },
    editorScope: {
      kind: "active",
      patientId: patient.id,
      consultationId: encounter.id,
      expectedEncounterUpdatedAt: encounter.updatedAt,
      expectedDraftRevision: null,
    },
    mode: "clinical_record",
    content: {
      kind: "examRequest",
      purpose: {
        kind: "exam_request",
        diagnosisDisclosure: { kind: "absent" },
        minimumNecessaryConfirmed: true,
      },
      requestedExams: ["Glicemia"],
      clinicalIndication: "Registro interno sintético",
      notes: "",
      outsideEncounterReason: null,
    },
  } satisfies PrepareDocumentReview);
  const internalPrepared = await readJson(documentReviewResultSchema, internalPrepRes);
  if (internalPrepared.status !== "reviewable" || !internalPrepared.reviewId)
    throw new Error("Expected reviewable internal exam request.");
  const internalConfirmed = await readJson(
    confirmDocumentReviewResultSchema,
    await api.send("/api/document-reviews/confirm", "POST", {
      kind: "examRequest",
      reviewId: internalPrepared.reviewId,
      requestId: crypto.randomUUID(),
      approved: true,
    } satisfies ConfirmDocumentReview),
  );
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: internalConfirmed.entity.id,
    expectedSourceHead: internalConfirmed.sourceHead,
    channel: "paper_handover",
  });

  // Issue a deliverable (paper) exam request through the canonical document review path
  const prepareBody: PrepareDocumentReview = {
    target: { operation: "create" },
    editorScope: {
      kind: "active",
      patientId: patient.id,
      consultationId: encounter.id,
      expectedEncounterUpdatedAt: encounter.updatedAt,
      expectedDraftRevision: null,
    },
    mode: "paper",
    identityCheck: {
      patient: {
        expectedDemographicsHead: patient.revision.head,
        photoIdentityChecked: true,
        cpfChecked: true,
      },
      requester: { kind: "self" },
    },
    content: {
      kind: "examRequest",
      purpose: {
        kind: "exam_request",
        diagnosisDisclosure: { kind: "absent" },
        minimumNecessaryConfirmed: true,
      },
      requestedExams: ["Hemograma"],
      clinicalIndication: "Avaliação de rotina sintética",
      notes: "",
      outsideEncounterReason: null,
    },
  };
  const prepared = await api.read(
    documentReviewResultSchema,
    200,
    "/api/document-reviews/prepare",
    "POST",
    prepareBody,
  );
  expect(prepared.status).toBe("reviewable");
  if (prepared.status !== "reviewable" || !prepared.reviewId) {
    throw new Error("Expected reviewable document review.");
  }
  const confirmBody: ConfirmDocumentReview = {
    kind: "examRequest",
    reviewId: prepared.reviewId,
    requestId: crypto.randomUUID(),
    approved: true,
  };
  const confirmed = await api.read(
    confirmDocumentReviewResultSchema,
    201,
    "/api/document-reviews/confirm",
    "POST",
    confirmBody,
  );

  // Schedule a future return appointment and create an open pending item
  const returnRes = await api.send("/api/appointments", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    patientName: patient.fullName,
    startsAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    durationMinutes: 30,
    reason: "Retorno em 1 dia",
    notes: "",
  });
  expect(returnRes.status).toBe(201);
  const pendingRes = await api.send("/api/pending-items", "POST", {
    title: "Conferir exame sintético",
    description: "",
    area: "clinical",
    priority: "medium",
    assigneeUserId: null,
    patientId: patient.id,
    consultationId: encounter.id,
    dueAt: null,
  });
  expect(pendingRes.status).toBe(201);

  // Standalone future return appointments and generic pending items do NOT count as pendingReturns
  const queueBeforeReturn = await readJson(
    dashboardQueueOutputSchema,
    await api.send("/api/dashboard?view=queue"),
  );
  expect(queueBeforeReturn.worklist).toEqual({
    openEncounters: 1,
    undeliveredDocuments: 1,
    pendingExams: 2,
    pendingReturns: 0,
  });

  // Create a structured return request -> pendingReturns becomes 1
  await api.expectStatus(201, "/api/return-requests", "POST", {
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    consultationId: encounter.id,
    reason: "Reavaliação clínica estruturada",
  });

  // Verify dashboard worklist counts (both queue and full dashboard)
  const queueDash = await readJson(
    dashboardQueueOutputSchema,
    await api.send("/api/dashboard?view=queue"),
  );
  expect(queueDash.worklist).toEqual({
    openEncounters: 1,
    undeliveredDocuments: 1,
    pendingExams: 2,
    pendingReturns: 1,
  });
  const fullDash = await readJson(dashboardOutputSchema, await api.send("/api/dashboard"));
  expect(fullDash.worklist).toEqual(queueDash.worklist);

  // Confirm paper delivery -> undeliveredDocuments drops to 0
  const deliveredOut = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      action: "confirm",
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      documentType: "examRequest",
      documentId: confirmed.entity.id,
      expectedSourceHead: confirmed.sourceHead,
      channel: "paper_handover",
    },
  );
  expect(deliveredOut.delivery.status).toBe("confirmed");
  expect(deliveredOut.delivery.currentRevision).toBe(true);

  const afterDelivered = await readJson(
    dashboardQueueOutputSchema,
    await api.send("/api/dashboard?view=queue"),
  );
  expect(afterDelivered.worklist?.undeliveredDocuments).toBe(0);

  // Marking examRequest delivered must NOT flag tracked items as priorIssue or expose bogus activation
  const trackingAfterDelivery = await readJson(
    Schema.Struct({
      items: Schema.Array(Schema.Struct({ priorIssue: Schema.Boolean })),
      activation: Schema.Record(Schema.String, Schema.String),
    }),
    await api.send(`/api/patients/${patient.id}/exam-tracking`),
  );
  expect(trackingAfterDelivery.items.length).toBeGreaterThan(0);
  expect(trackingAfterDelivery.items.every((item) => !item.priorIssue)).toBe(true);
  expect(Object.keys(trackingAfterDelivery.activation)).toHaveLength(0);

  // Withdraw delivery confirmation -> undeliveredDocuments returns to 1 and history is preserved
  const withdrawnOut = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      action: "withdraw",
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      documentType: "examRequest",
      documentId: confirmed.entity.id,
      deliveryId: deliveredOut.delivery.id,
      expectedUpdatedAt: deliveredOut.delivery.updatedAt,
      reason: "Paciente não retirou o pedido na recepção",
    },
  );
  expect(withdrawnOut.delivery.status).toBe("withdrawn");
  expect(withdrawnOut.delivery.withdrawal?.reason).toBe(
    "Paciente não retirou o pedido na recepção",
  );

  const afterUnmarked = await readJson(
    dashboardQueueOutputSchema,
    await api.send("/api/dashboard?view=queue"),
  );
  expect(afterUnmarked.worklist?.undeliveredDocuments).toBe(1);
});

test("audit pagination across >120 events, search/entityType/excludeReads filters, and formula-safe CSV export", async () => {
  const api = await ready();
  const clinician = await createUserSession(api, "clinician", "a1");
  const viewer = await createUserSession(api, "viewer", "a2");
  const reception = await createUserSession(api, "reception", "a3");

  // Generate >120 audit events (including formula-like patient/appointment metadata and read events)
  const patient = await api.patient();
  for (let i = 0; i < 125; i++) {
    const res = await api.send("/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: new Date(Date.now() + (i + 10) * 3600_000).toISOString(),
      durationMinutes: 15,
      reason: i === 0 ? "=SUM(A1:A2)" : `Consulta ${i}`,
      notes: "",
    });
    expect(res.status).toBe(201);
  }
  // Also trigger a read event
  await api.expectStatus(200, `/api/patients/${patient.id}`);

  // Paginate through all events with excludeReads=true, limit=50
  const seenIds = new Set<string>();
  const allFilteredIds: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    pages++;
    const params = new URLSearchParams({ limit: "50", excludeReads: "true" });
    if (cursor) params.set("cursor", cursor);
    const page = await api.read(
      auditEventListOutputSchema,
      200,
      `/api/audit-events?${params.toString()}`,
    );
    for (const event of page.auditEvents) {
      expect(seenIds.has(event.id)).toBe(false);
      seenIds.add(event.id);
      allFilteredIds.push(event.id);
      expect(
        [
          "ClinicalDataAccessed.v1",
          "RecordAccessed.v1",
          "PatientSearchPerformed.v1",
          "JobProgressed.v1",
        ].includes(event.type),
      ).toBe(false);
    }
    if (!page.hasMore) {
      expect(page.nextCursor).toBeNull();
      break;
    }
    expect(typeof page.nextCursor).toBe("string");
    cursor = page.nextCursor ?? undefined;
    expect(pages).toBeLessThan(20);
  }
  expect(pages).toBeGreaterThanOrEqual(3);
  expect(allFilteredIds.length).toBeGreaterThanOrEqual(125);

  // Compare with entityType=appointment filter
  const apptPage1 = await api.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?entityType=appointment&limit=100&excludeReads=true",
  );
  expect(apptPage1.auditEvents.length).toBe(100);
  expect(apptPage1.hasMore).toBe(true);
  expect(apptPage1.auditEvents.every((e) => e.entityType === "appointment")).toBe(true);
  const apptAuditRes2 = await api.send(
    `/api/audit-events?entityType=appointment&limit=100&excludeReads=true&cursor=${apptPage1.nextCursor}`,
  );
  const apptPage2 = await readJson(auditEventListOutputSchema, apptAuditRes2);
  expect(apptPage2.auditEvents.length).toBe(25);
  expect(apptPage2.hasMore).toBe(false);

  // Accent-insensitive search
  const searchPage = await api.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?search=agendado&entityType=appointment&limit=10",
  );
  expect(searchPage.auditEvents.length).toBe(10);

  // Formula-safe CSV export headers and content
  const csvRes = await api.send(
    "/api/audit-events/export.csv?entityType=appointment&excludeReads=true",
  );
  expect(csvRes.status).toBe(200);
  expect(csvRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(csvRes.headers.get("content-disposition")).toBe('attachment; filename="auditoria.csv"');
  expect(csvRes.headers.get("cache-control")).toBe("no-store");
  expect(csvRes.headers.get("x-content-type-options")).toBe("nosniff");
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  const csvText = new TextDecoder("utf-8").decode(csvBytes);
  const lines = csvText.split("\r\n");
  expect(lines[0]).toBe('"Data/Hora","Ação","Tipo","Registro","Usuário"');
  // Header + all 125 appointment events exported (not capped at page limit)
  expect(lines.length).toBe(126);

  // Unauthorized roles get 403 on CSV export
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, clinician.cookie);
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, viewer.cookie);
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, reception.cookie);
});
