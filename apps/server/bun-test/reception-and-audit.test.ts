import { afterEach, expect, test } from "bun:test";
import { Effect, Schedule, Schema } from "effect";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { sessionListOutputSchema } from "@pluma/contracts/auth";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import {
  scheduleBlockSchema,
  scheduleConflictSchema,
  waitlistEntrySchema,
} from "@pluma/contracts/clinical/schedule";
import {
  NativeActorSchema,
  NativePatientSchema,
  NativePatientSearchResultSchema,
} from "@pluma/contracts/native-patient";
import {
  patientImportApplyOutputSchema,
  patientImportPreviewOutputSchema,
} from "@pluma/contracts/patient-import";
import {
  documentReviewResultSchema,
  confirmDocumentReviewResultSchema,
  type PrepareDocumentReview,
  type ConfirmDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import { recordDocumentDeliveryOutputSchema } from "@pluma/contracts/clinical/document-delivery";
import { dashboardOutputSchema, dashboardQueueOutputSchema } from "@pluma/contracts/dashboard";
import { VaultLifecycleError } from "@pluma/contracts/vault";
import { serverWebSocketMessageSchema, webSocketTicketPath } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { clinicTimeZone } from "@pluma/shared/agenda-calendar";
import { maskCpf } from "@pluma/shared/patient-display";
import { WebSocket } from "ws";
import {
  readJson,
  extractCookie,
  createNativeHttpFixture,
  issueWebSocketProtocol,
  nativeSyntheticPassphrase,
} from "./native-http-helpers";

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  const results = await Promise.allSettled(fixtures.splice(0).map((f) => f.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});

async function ready(options?: Parameters<typeof createNativeHttpFixture>[0]) {
  const api = await createNativeHttpFixture(options);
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
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
  });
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
  return { socket, messages, wait, closed };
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
  expect(typeof apptPage1.snapshot).toBe("string");
  expect(apptPage1.auditEvents.every((e) => e.entityType === "appointment")).toBe(true);
  const apptAuditRes2 = await api.send(
    `/api/audit-events?entityType=appointment&limit=100&excludeReads=true&cursor=${encodeURIComponent(apptPage1.nextCursor ?? "")}`,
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

  // Formula-safe CSV export headers and content sharing snapshot cut
  const csvRes = await api.send(
    `/api/audit-events/export.csv?entityType=appointment&excludeReads=true&snapshot=${encodeURIComponent(apptPage1.snapshot ?? "")}`,
  );
  expect(csvRes.status).toBe(200);
  expect(csvRes.headers.get("content-type")).toBe("text/csv; charset=utf-8");
  expect(csvRes.headers.get("content-disposition")).toBe('attachment; filename="auditoria.csv"');
  expect(csvRes.headers.get("cache-control")).toBe("no-store");
  expect(csvRes.headers.get("x-content-type-options")).toBe("nosniff");
  expect(csvRes.headers.get("x-audit-truncated")).toBeNull();
  const csvBytes = new Uint8Array(await csvRes.arrayBuffer());
  expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
  const csvText = new TextDecoder("utf-8").decode(csvBytes);
  const lines = csvText.split("\r\n");
  expect(lines[0]).toBe('"Data/Hora","Ação","Tipo","Registro","Usuário"');
  // Header + all 125 appointment events exported (not capped at page limit)
  expect(lines.length).toBe(126);
  // Timestamps in Data/Hora follow clinic timezone (America/Sao_Paulo), not host OS timezone
  const expectedFirstDate = new Intl.DateTimeFormat("pt-BR", {
    timeZone: clinicTimeZone,
    dateStyle: "short",
    timeStyle: "medium",
  }).format(new Date(apptPage1.auditEvents[0]!.createdAt));
  expect(lines[1]?.startsWith(`"${expectedFirstDate}",`)).toBe(true);
  // Free-text appointment reasons / formula strings never leak into audit CSV columns
  expect(csvText).not.toContain("=SUM(A1:A2)");

  // Unauthorized roles get 403 on CSV export
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, clinician.cookie);
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, viewer.cookie);
  await api.expectStatus(403, "/api/audit-events/export.csv", "GET", undefined, reception.cookie);
}, 20000);

test("reception narrow administrative projection hides clinical notes, masks CPFs in search/homonyms, isolates teamContext and private blocks, and blocks clinical-notes import bypass", async () => {
  const api = await ready();
  const reception = await createUserSession(api, "reception", "p1");
  const clinician = await createUserSession(api, "clinician", "p2");

  const secretClinicalNote = "Diagnóstico oncológico sigiloso e alergia grave";
  const secretTeamContext = "Protocolo clínico reservado da equipe médica";
  const secretBlockReason = "Tratamento médico pessoal do profissional";
  const publicBlockReason = "Congresso clínico aberto";

  const cpfPrimary = syntheticCpf(21);
  const cpfHomonymA = syntheticCpf(22);
  const cpfHomonymB = syntheticCpf(23);

  const clinicalPatient = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Carlos Andrade Sintético",
          dateOfBirth: "1985-03-14",
          sexGender: "male",
          documentId: cpfPrimary,
          phone: "(11) 97777-0001",
          email: "carlos@example.invalid",
          address: "Av. Central, 10",
          notes: secretClinicalNote,
        },
      },
      clinician.cookie,
    )
  ).patient;
  expect(clinicalPatient.notes).toBe(secretClinicalNote);

  // Two homonyms with identical name, distinct DOB and CPF
  const homonymA = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Maria Oliveira Sintética",
          dateOfBirth: "1978-02-11",
          sexGender: "female",
          documentId: cpfHomonymA,
          phone: "(11) 91111-0001",
          email: "",
          address: "",
          notes: "Nota clínica homônimo A",
        },
      },
      clinician.cookie,
    )
  ).patient;
  const homonymB = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Maria Oliveira Sintética",
          dateOfBirth: "1994-09-25",
          sexGender: "female",
          documentId: cpfHomonymB,
          phone: "(11) 92222-0002",
          email: "",
          address: "",
          notes: "Nota clínica homônimo B",
        },
      },
      clinician.cookie,
    )
  ).patient;

  // Reception detail read hides clinical notes and sends Cache-Control: no-store
  const detailRes = await api.send(
    `/api/patients/${clinicalPatient.id}`,
    "GET",
    undefined,
    reception.cookie,
  );
  expect(detailRes.status).toBe(200);
  expect(detailRes.headers.get("cache-control")).toBe("no-store");
  const receptionDetail = Schema.decodeUnknownSync(patientEnvelopeSchema)(
    await detailRes.json(),
  ).patient;
  expect(receptionDetail.notes).toBe("");
  expect(receptionDetail.documentId).toBe(cpfPrimary);

  // Reception search & directory mask CPF, hide notes, still match CPF queries, and disambiguate homonyms
  const searchByCpf = await api.read(
    NativePatientSearchResultSchema,
    200,
    "/api/patients/search",
    "POST",
    { search: cpfPrimary, limit: 10, offset: 0 },
    reception.cookie,
  );
  expect(searchByCpf.patients).toHaveLength(1);
  expect(searchByCpf.patients[0]?.id).toBe(clinicalPatient.id);
  expect(searchByCpf.patients[0]?.documentId).toBe(maskCpf(cpfPrimary));
  expect(searchByCpf.patients[0]?.documentId).not.toBe(cpfPrimary);
  expect(searchByCpf.patients[0]?.notes).toBe("");

  const dirHomonyms = await api.read(
    NativePatientSearchResultSchema,
    200,
    "/api/patient-directory/search",
    "POST",
    { search: "Maria Oliveira", order: "name", limit: 10, offset: 0 },
    reception.cookie,
  );
  expect(dirHomonyms.patients).toHaveLength(2);
  expect(
    dirHomonyms.patients
      .map((item) => ({ dob: String(item.dateOfBirth), cpf: item.documentId, notes: item.notes }))
      .toSorted((a, b) => a.dob.localeCompare(b.dob)),
  ).toEqual([
    { dob: "1978-02-11", cpf: maskCpf(cpfHomonymA), notes: "" },
    { dob: "1994-09-25", cpf: maskCpf(cpfHomonymB), notes: "" },
  ]);
  await api.expectStatus(
    403,
    `/api/patients/${homonymA.id}/clinical-summary`,
    "GET",
    undefined,
    reception.cookie,
  );
  await api.expectStatus(
    403,
    `/api/patients/${homonymB.id}/clinical-summary`,
    "GET",
    undefined,
    reception.cookie,
  );

  // Clinician search still sees full CPF and clinical notes
  const clinicianSearch = await api.read(
    NativePatientSearchResultSchema,
    200,
    "/api/patients/search",
    "POST",
    { search: cpfPrimary, limit: 10, offset: 0 },
    clinician.cookie,
  );
  expect(clinicianSearch.patients[0]?.documentId).toBe(cpfPrimary);
  expect(clinicianSearch.patients[0]?.notes).toBe(secretClinicalNote);

  // Reception cannot write clinical notes on POST or PATCH, whitespace notes normalize to "", and administrative PATCH preserves clinician notes
  const whitespaceNotesPatient = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Espacos Recepção",
          dateOfBirth: "1991-02-11",
          sexGender: "female",
          documentId: syntheticCpf(29),
          phone: "",
          email: "",
          address: "",
          notes: "   \t  ",
        },
      },
      reception.cookie,
    )
  ).patient;
  const whitespaceVerified = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${whitespaceNotesPatient.id}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).patient;
  expect(whitespaceVerified.notes).toBe("");

  await api.expectStatus(
    403,
    "/api/patients",
    "POST",
    {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Tentativa Nota Clínica",
        dateOfBirth: "1991-01-10",
        sexGender: "female",
        documentId: syntheticCpf(24),
        phone: "",
        email: "",
        address: "",
        notes: "Tentativa indevida de nota clínica",
      },
    },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    `/api/patients/${clinicalPatient.id}`,
    "PATCH",
    {
      requestId: crypto.randomUUID(),
      expectedRevision: receptionDetail.revision,
      reason: "Tentativa indevida de alterar notas",
      demographics: {
        fullName: receptionDetail.fullName,
        dateOfBirth: receptionDetail.dateOfBirth,
        sexGender: receptionDetail.sexGender,
        documentId: receptionDetail.documentId,
        phone: receptionDetail.phone,
        email: receptionDetail.email,
        address: receptionDetail.address,
        notes: "Sobrescrita indevida",
      },
    },
    reception.cookie,
  );
  const patchedByReception = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${clinicalPatient.id}`,
      "PATCH",
      {
        requestId: crypto.randomUUID(),
        expectedRevision: receptionDetail.revision,
        reason: "Atualização de telefone pela recepção",
        demographics: {
          fullName: receptionDetail.fullName,
          dateOfBirth: receptionDetail.dateOfBirth,
          sexGender: receptionDetail.sexGender,
          documentId: receptionDetail.documentId,
          phone: "(11) 96666-7777",
          email: receptionDetail.email,
          address: receptionDetail.address,
          notes: "",
        },
      },
      reception.cookie,
    )
  ).patient;
  expect(patchedByReception.phone).toBe("(11) 96666-7777");
  expect(patchedByReception.notes).toBe("");
  const verifiedByClinician = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${clinicalPatient.id}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).patient;
  expect(verifiedByClinician.notes).toBe(secretClinicalNote);

  // Appointment teamContext and alternate-day queue isolation
  const altDayStart = "2027-06-15T13:00:00.000Z";
  const otherDayStart = "2027-06-16T13:00:00.000Z";
  const clinicalAppt = (
    await api.read(
      appointmentOutputSchema,
      201,
      "/api/appointments",
      "POST",
      {
        requestId: crypto.randomUUID(),
        patientId: clinicalPatient.id,
        patientName: clinicalPatient.fullName,
        clinicianUserId: clinician.user.id,
        startsAt: altDayStart,
        durationMinutes: 30,
        reason: "Avaliação agendada",
        notes: "Chegar 10 min antes",
        teamContext: secretTeamContext,
      },
      clinician.cookie,
    )
  ).appointment;
  await api.expectStatus(
    201,
    "/api/appointments",
    "POST",
    {
      requestId: crypto.randomUUID(),
      patientId: homonymA.id,
      patientName: homonymA.fullName,
      clinicianUserId: clinician.user.id,
      startsAt: otherDayStart,
      durationMinutes: 30,
      reason: "Outro dia",
      notes: "",
    },
    clinician.cookie,
  );

  const altQueue = await api.read(
    dashboardQueueOutputSchema,
    200,
    `/api/dashboard?view=queue&startsFrom=${encodeURIComponent("2027-06-15T03:00:00.000Z")}&startsBefore=${encodeURIComponent("2027-06-16T03:00:00.000Z")}`,
    "GET",
    undefined,
    reception.cookie,
  );
  expect(altQueue.worklist).toBeUndefined();
  expect(altQueue.todayAppointments).toHaveLength(1);
  expect(altQueue.todayAppointments[0]?.id).toBe(clinicalAppt.id);
  expect(altQueue.todayAppointments[0]?.teamContext).toBe("");

  await api.expectStatus(
    403,
    "/api/appointments",
    "POST",
    {
      requestId: crypto.randomUUID(),
      patientId: clinicalPatient.id,
      patientName: clinicalPatient.fullName,
      clinicianUserId: clinician.user.id,
      startsAt: "2027-06-17T14:00:00.000Z",
      durationMinutes: 30,
      reason: "Tentativa contexto",
      notes: "",
      teamContext: "Texto restrito",
    },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    `/api/appointments/${clinicalAppt.id}`,
    "PATCH",
    { teamContext: "Tentativa sobrescrita" },
    reception.cookie,
  );
  const receptionPatchedAppt = (
    await api.read(
      appointmentOutputSchema,
      200,
      `/api/appointments/${clinicalAppt.id}`,
      "PATCH",
      { notes: "Confirmado via telefone" },
      reception.cookie,
    )
  ).appointment;
  expect(receptionPatchedAppt.notes).toBe("Confirmado via telefone");
  expect(receptionPatchedAppt.teamContext).toBe("");
  const clinicianAppts = await api.read(
    Schema.Struct({ appointments: Schema.Array(appointmentOutputSchema.fields.appointment) }),
    200,
    `/api/appointments?patientId=${clinicalPatient.id}`,
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(clinicianAppts.appointments.find((a) => a.id === clinicalAppt.id)?.teamContext).toBe(
    secretTeamContext,
  );

  // Private schedule blocks hide internal reason from reception in both listBlocks and conflict preview
  await api.expectStatus(
    201,
    "/api/schedule/blocks",
    "POST",
    {
      clinicianUserId: clinician.user.id,
      kind: "full_period",
      startDate: "2027-06-20",
      endDate: "2027-06-20",
      reason: secretBlockReason,
      showReasonToPatient: false,
    },
    clinician.cookie,
  );
  await api.expectStatus(
    201,
    "/api/schedule/blocks",
    "POST",
    {
      clinicianUserId: clinician.user.id,
      kind: "full_period",
      startDate: "2027-06-21",
      endDate: "2027-06-21",
      reason: publicBlockReason,
      showReasonToPatient: true,
    },
    clinician.cookie,
  );
  const receptionBlocks = await api.read(
    Schema.Array(scheduleBlockSchema),
    200,
    "/api/schedule/blocks?scope=all",
    "GET",
    undefined,
    reception.cookie,
  );
  expect(receptionBlocks.find((b) => b.startDate === "2027-06-20")?.reason).toBe(
    "Horário bloqueado",
  );
  expect(receptionBlocks.find((b) => b.startDate === "2027-06-21")?.reason).toBe(publicBlockReason);
  const receptionConflicts = await api.read(
    Schema.Array(scheduleConflictSchema),
    200,
    "/api/schedule/conflicts",
    "POST",
    {
      startsAt: "2027-06-20T13:00:00.000Z",
      durationMinutes: 30,
      clinicianUserId: clinician.user.id,
    },
    reception.cookie,
  );
  expect(JSON.stringify(receptionConflicts)).not.toContain(secretBlockReason);

  // Import bypass blocking: reception cannot preview or apply clinical notes, but can import valid admin data
  const cpfImportBlocked = syntheticCpf(25);
  const cpfImportAdminOk = syntheticCpf(26);
  const cpfImportUnmappedOk = syntheticCpf(27);
  const cpfImportClinicianOk = syntheticCpf(28);
  const csvWithNotes = [
    "nome,cpf,data_nascimento,sexo,telefone,observacoes",
    `Paciente Bloqueado,${cpfImportBlocked},1990-04-12,female,11900001111,Nota clínica sigilosa`,
  ].join("\n");
  await api.expectStatus(
    403,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvWithNotes },
    reception.cookie,
  );
  await api.expectStatus(
    403,
    "/api/imports/patients/preview",
    "POST",
    {
      format: "csv",
      content: [
        "nome,cpf,data_nascimento,sexo,campo_livre",
        `Paciente Mapa Indevido,${cpfImportBlocked},1990-04-12,female,Nota escondida`,
      ].join("\n"),
      mapping: {
        fullName: "nome",
        cpf: "cpf",
        birthDate: "data_nascimento",
        sex: "sexo",
        phone: "",
        email: "",
        address: "",
        notes: "campo_livre",
      },
    },
    reception.cookie,
  );
  // Clinician preview succeeds with notes; reception cannot bypass by replaying preview digest to /apply
  const clinicianNotesPreview = await api.read(
    patientImportPreviewOutputSchema,
    200,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvWithNotes },
    clinician.cookie,
  );
  await api.expectStatus(
    403,
    "/api/imports/patients/apply",
    "POST",
    {
      batchRequestId: crypto.randomUUID(),
      format: "csv",
      content: csvWithNotes,
      expectedPreviewDigest: clinicianNotesPreview.previewDigest,
      resolutions: [],
    },
    reception.cookie,
  );
  // Reception CAN import pure administrative rows
  const csvAdminOnly = [
    "nome,cpf,data_nascimento,sexo,telefone,email,endereco",
    `Paciente Admin Valido,${cpfImportAdminOk},1992-07-08,male,11933334444,admin-ok@example.invalid,Rua Boa 50`,
  ].join("\n");
  const adminPreview = await api.read(
    patientImportPreviewOutputSchema,
    200,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvAdminOnly },
    reception.cookie,
  );
  const adminApplied = await api.read(
    patientImportApplyOutputSchema,
    200,
    "/api/imports/patients/apply",
    "POST",
    {
      batchRequestId: crypto.randomUUID(),
      format: "csv",
      content: csvAdminOnly,
      expectedPreviewDigest: adminPreview.previewDigest,
      resolutions: [],
    },
    reception.cookie,
  );
  expect(adminApplied.createdCount).toBe(1);

  // Reception CAN also import when explicitly unmapping notes: "" (zero notes written),
  // including partial mapping { notes: "" } used by UI Step 1 column detection
  const csvUnmapped = [
    "nome,cpf,data_nascimento,sexo,observacoes",
    `Paciente Sem Nota,${cpfImportUnmappedOk},1993-08-10,female,Ignorada explicitamente`,
  ].join("\n");
  const partialUnmappedPreview = await api.read(
    patientImportPreviewOutputSchema,
    200,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvUnmapped, mapping: { notes: "" } },
    reception.cookie,
  );
  expect(partialUnmappedPreview.appliedMapping.fullName).toBe("nome");
  expect(partialUnmappedPreview.appliedMapping.cpf).toBe("cpf");
  expect(partialUnmappedPreview.appliedMapping.notes).toBe("");
  expect(partialUnmappedPreview.counts.ready).toBe(1);
  const unmappedMapping = {
    fullName: "nome",
    cpf: "cpf",
    birthDate: "data_nascimento",
    sex: "sexo",
    phone: "",
    email: "",
    address: "",
    notes: "",
  };
  const unmappedPreview = await api.read(
    patientImportPreviewOutputSchema,
    200,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvUnmapped, mapping: unmappedMapping },
    reception.cookie,
  );
  const unmappedApplied = await api.read(
    patientImportApplyOutputSchema,
    200,
    "/api/imports/patients/apply",
    "POST",
    {
      batchRequestId: crypto.randomUUID(),
      format: "csv",
      content: csvUnmapped,
      mapping: unmappedMapping,
      expectedPreviewDigest: unmappedPreview.previewDigest,
      resolutions: [],
    },
    reception.cookie,
  );
  expect(unmappedApplied.createdCount).toBe(1);
  const unmappedPatientId = unmappedApplied.results[0]?.patientId;
  expect(typeof unmappedPatientId).toBe("string");
  const unmappedCheck = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${unmappedPatientId}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).patient;
  expect(unmappedCheck.notes).toBe("");

  // Clinician CAN still import clinical notes normally
  const csvClinicianNotes = [
    "nome,cpf,data_nascimento,sexo,observacoes",
    `Paciente Clinico Importado,${cpfImportClinicianOk},1988-11-22,male,Histórico clínico autorizado`,
  ].join("\n");
  const clinicianPreview = await api.read(
    patientImportPreviewOutputSchema,
    200,
    "/api/imports/patients/preview",
    "POST",
    { format: "csv", content: csvClinicianNotes },
    clinician.cookie,
  );
  const clinicianApplied = await api.read(
    patientImportApplyOutputSchema,
    200,
    "/api/imports/patients/apply",
    "POST",
    {
      batchRequestId: crypto.randomUUID(),
      format: "csv",
      content: csvClinicianNotes,
      expectedPreviewDigest: clinicianPreview.previewDigest,
      resolutions: [],
    },
    clinician.cookie,
  );
  expect(clinicianApplied.createdCount).toBe(1);
  const importedClinicianPatient = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${clinicianApplied.results[0]?.patientId}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).patient;
  expect(importedClinicianPatient.notes).toBe("Histórico clínico autorizado");
}, 20000);

test("multi-session concurrency, conflicting identity, role change, and session revocation invalidate WS, pending tickets, and HTTP", async () => {
  const api = await ready();
  const receptionA = await createUserSession(api, "reception", "m1");
  // Second concurrent device/session for the same reception user
  const loginB = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: "reception-m1@example.invalid", password: "SYNTHETIC_RECEPTION_PASSWORD_m1" },
    "",
  );
  expect(loginB.status).toBe(200);
  const receptionBCookie = extractCookie(loginB);
  const clinician = await createUserSession(api, "clinician", "m2");

  const cpf = syntheticCpf(31);
  const patient = (
    await api.read(
      patientEnvelopeSchema,
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Paciente Concorrente Sintético",
          dateOfBirth: "1986-06-15",
          sexGender: "female",
          documentId: cpf,
          phone: "(11) 90000-1000",
          email: "",
          address: "",
          notes: "Nota clínica privada",
        },
      },
      clinician.cookie,
    )
  ).patient;

  // Conflicting identity: duplicate CPF registration rejected with 409 without exposing chart
  await api.expectStatus(
    409,
    "/api/patients",
    "POST",
    {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "Outro Nome Mesmo CPF",
        dateOfBirth: "1990-01-01",
        sexGender: "male",
        documentId: cpf,
        phone: "",
        email: "",
        address: "",
        notes: "",
      },
    },
    receptionBCookie,
  );

  // Concurrent edit from 2 reception sessions: first wins, second with stale revision gets 409
  const viewA = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${patient.id}`,
      "GET",
      undefined,
      receptionA.cookie,
    )
  ).patient;
  const viewB = (
    await api.read(
      patientEnvelopeSchema,
      200,
      `/api/patients/${patient.id}`,
      "GET",
      undefined,
      receptionBCookie,
    )
  ).patient;
  const demographicsFrom = (p: typeof viewA, phone: string) => ({
    fullName: p.fullName,
    dateOfBirth: p.dateOfBirth,
    sexGender: p.sexGender,
    documentId: p.documentId,
    phone,
    email: p.email,
    address: p.address,
    notes: "",
  });
  await api.expectStatus(
    200,
    `/api/patients/${patient.id}`,
    "PATCH",
    {
      requestId: crypto.randomUUID(),
      expectedRevision: viewA.revision,
      reason: "Edição dispositivo A",
      demographics: demographicsFrom(viewA, "(11) 90000-2000"),
    },
    receptionA.cookie,
  );
  await api.expectStatus(
    409,
    `/api/patients/${patient.id}`,
    "PATCH",
    {
      requestId: crypto.randomUUID(),
      expectedRevision: viewB.revision,
      reason: "Edição concorrente dispositivo B",
      demographics: demographicsFrom(viewB, "(11) 90000-3000"),
    },
    receptionBCookie,
  );

  // Role downgrade clinician -> reception invalidates active WS, pending encounter ticket, and clinical HTTP
  const encounter = await api.startConsultation(
    { patientId: patient.id, appointmentId: null },
    clinician.cookie,
  );
  const clinicianWs = await openEventsWs(api, clinician.cookie);
  const pendingEncounterTicket = await issueWebSocketProtocol(api.origin, clinician.cookie, {
    purpose: "encounter",
    encounterId: encounter.id,
  });

  await api.expectStatus(200, `/api/users/${clinician.user.id}`, "PATCH", { role: "reception" });
  expect((await clinicianWs.closed).code).toBe(1008);

  // Pending encounter WS ticket minted before demotion MUST be rejected
  await expect(
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(
        api.origin.replace("http:", "ws:") + `/ws/encounters/${encounter.id}`,
        [pendingEncounterTicket],
        { headers: { Cookie: clinician.cookie, Origin: api.origin } },
      );
      sockets.push(ws);
      ws.once("open", () => reject(new Error("Stale encounter ticket unexpectedly accepted")));
      ws.once("error", () => resolve());
    }),
  ).resolves.toBeUndefined();

  // Subsequent HTTP requests reflect new narrow role immediately with no-store
  await api.expectStatus(
    403,
    `/api/consultations/${encounter.id}`,
    "GET",
    undefined,
    clinician.cookie,
  );
  const demotedPatientRes = await api.send(
    `/api/patients/${patient.id}`,
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(demotedPatientRes.status).toBe(200);
  expect(demotedPatientRes.headers.get("cache-control")).toBe("no-store");
  expect(
    Schema.decodeUnknownSync(patientEnvelopeSchema)(await demotedPatientRes.json()).patient.notes,
  ).toBe("");

  // Revoking reception session B closes its WS, invalidates its pending WS ticket, and leaves session A active
  const wsB = await openEventsWs(api, receptionBCookie);
  const pendingTicketB = await issueWebSocketProtocol(api.origin, receptionBCookie, {
    purpose: "events",
  });
  const sessions = (
    await api.read(sessionListOutputSchema, 200, `/api/users/${receptionA.user.id}/sessions`)
  ).sessions;
  expect(sessions.length).toBeGreaterThanOrEqual(2);
  // Revoke every session except the oldest one (or identify session B by signing out/revoking)
  const targetSession = sessions.at(-1)!;
  await api.expectStatus(200, `/api/users/sessions/${targetSession.id}`, "DELETE");
  expect((await wsB.closed).code).toBe(1008);
  await expect(
    new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(api.origin.replace("http:", "ws:") + "/ws", [pendingTicketB], {
        headers: { Cookie: receptionBCookie, Origin: api.origin },
      });
      sockets.push(ws);
      ws.once("open", () => reject(new Error("Revoked session ticket unexpectedly accepted")));
      ws.once("error", () => resolve());
    }),
  ).resolves.toBeUndefined();
  await api.expectStatus(401, "/api/dashboard?view=queue", "GET", undefined, receptionBCookie);
  await api.expectStatus(200, "/api/dashboard?view=queue", "GET", undefined, receptionA.cookie);
}, 20000);

test("audit snapshot cut stays coherent across concurrent events, archiving, restore, session/role/filter changes, and explicit CSV/work limits", async () => {
  const api = await ready();
  const secondAdmin = await api.createUserSession("admin", {
    name: "Segundo Admin Sintético",
    email: "admin-audit-2@example.invalid",
    password: "SYNTHETIC_ADMIN_AUDIT_2_PASS",
  });
  const patient = await api.patient(syntheticCpf(41));
  const archivedPatient = await api.patient(syntheticCpf(42));
  for (let i = 0; i < 8; i++) {
    await api.expectStatus(201, "/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: new Date(Date.now() + (i + 30) * 3600_000).toISOString(),
      durationMinutes: 15,
      reason: `Lote inicial ${i}`,
      notes: "",
    });
  }
  await api.expectStatus(200, `/api/patients/${archivedPatient.id}/archive`, "POST", {
    reason: "Arquivamento antes do corte de auditoria",
  });

  // Page 1 captures a stable snapshot cut
  const page1 = await api.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?limit=4&excludeReads=true",
  );
  expect(page1.auditEvents).toHaveLength(4);
  expect(page1.hasMore).toBe(true);
  expect(typeof page1.nextCursor).toBe("string");
  expect(typeof page1.snapshot).toBe("string");

  // New events arrive AFTER page 1 (must NOT leak into page 2+ or snapshot CSV!)
  const postCutAppt = (
    await api.read(appointmentOutputSchema, 201, "/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: new Date(Date.now() + 99 * 3600_000).toISOString(),
      durationMinutes: 20,
      reason: "Evento posterior ao corte",
      notes: "",
    })
  ).appointment;
  await api.expectStatus(200, `/api/patients/${patient.id}/archive`, "POST", {
    reason: "Arquivamento posterior ao corte",
  });

  // Paginate through the rest of the snapshot cut
  const collected = [...page1.auditEvents];
  const seen = new Set(collected.map((e) => e.id));
  let cursor = page1.nextCursor ?? undefined;
  while (cursor) {
    const next = await api.read(
      auditEventListOutputSchema,
      200,
      `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(next.snapshot).toBe(page1.snapshot);
    for (const event of next.auditEvents) {
      expect(seen.has(event.id)).toBe(false);
      seen.add(event.id);
      expect(event.entityId).not.toBe(postCutAppt.id);
      collected.push(event);
    }
    cursor = next.hasMore ? (next.nextCursor ?? undefined) : undefined;
  }

  // CSV with page 1's snapshot exports the EXACT same set of rows (zero post-cut leakage)
  const snapCsvRes = await api.send(
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent(page1.snapshot!)}`,
  );
  expect(snapCsvRes.status).toBe(200);
  const snapCsvLines = new TextDecoder("utf-8")
    .decode(new Uint8Array(await snapCsvRes.arrayBuffer()))
    .replace(/^\uFEFF/u, "")
    .split("\r\n");
  expect(snapCsvLines.length).toBe(collected.length + 1);
  expect(snapCsvLines.join("\n")).not.toContain(postCutAppt.id);
  for (const event of collected) {
    expect(snapCsvLines.some((line) => line.includes(`"${event.entityId}"`))).toBe(true);
  }

  // Invalid/tampered/mismatched cursors and snapshots fail with ZERO partial data
  for (const badPath of [
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent("malformed-cursor")}`,
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent("malformed-snapshot")}`,
  ]) {
    const res = await api.send(badPath);
    expect(res.status).toBe(400);
    const body = await res.text();
    expect(body).not.toContain('"Data/Hora"');
    expect(body).not.toContain('"auditEvents"');
  }
  for (const stalePath of [
    // Filter changed (entityType added)
    `/api/audit-events?limit=4&excludeReads=true&entityType=appointment&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    `/api/audit-events/export.csv?excludeReads=true&entityType=appointment&snapshot=${encodeURIComponent(page1.snapshot!)}`,
    // Filter changed (excludeReads toggled)
    `/api/audit-events?limit=4&excludeReads=false&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    // Tampered signature
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(page1.nextCursor!.slice(0, -1) + (page1.nextCursor!.endsWith("A") ? "B" : "A"))}`,
  ]) {
    const res = await api.send(stalePath);
    expect(res.status).toBe(409);
    const body = await res.text();
    expect(body).not.toContain('"Data/Hora"');
    expect(body).not.toContain('"auditEvents"');
  }

  // Different admin session cannot reuse admin 1's cursor or snapshot
  await api.expectStatus(
    409,
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    "GET",
    undefined,
    secondAdmin.cookie,
  );
  await api.expectStatus(
    409,
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent(page1.snapshot!)}`,
    "GET",
    undefined,
    secondAdmin.cookie,
  );

  // Second admin gets own page 1, then role downgrade to clinician immediately blocks cursor & snapshot
  const admin2Page1 = await api.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?limit=4&excludeReads=true",
    "GET",
    undefined,
    secondAdmin.cookie,
  );
  await api.expectStatus(200, `/api/users/${secondAdmin.user.id}`, "PATCH", { role: "clinician" });
  await api.expectStatus(
    403,
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(admin2Page1.nextCursor!)}`,
    "GET",
    undefined,
    secondAdmin.cookie,
  );
  await api.expectStatus(
    403,
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent(admin2Page1.snapshot!)}`,
    "GET",
    undefined,
    secondAdmin.cookie,
  );

  // Session revocation invalidates cursor & snapshot with 401
  const admin3 = await api.createUserSession("admin", {
    name: "Terceiro Admin Sintético",
    email: "admin-audit-3@example.invalid",
    password: "SYNTHETIC_ADMIN_AUDIT_3_PASS",
  });
  const admin3Page1 = await api.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?limit=4&excludeReads=true",
    "GET",
    undefined,
    admin3.cookie,
  );
  await api.expectStatus(200, "/api/auth/sign-out", "POST", {}, admin3.cookie);
  await api.expectStatus(
    401,
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(admin3Page1.nextCursor!)}`,
    "GET",
    undefined,
    admin3.cookie,
  );

  // Vault restore invalidates pre-restore cursor & snapshot even after re-authenticating as admin
  const adminSession = await (await api.send("/api/session")).json();
  const adminActor = Schema.decodeUnknownSync(NativeActorSchema)(adminSession.user);
  const waitJob = (jobId: string) =>
    api.runtime.runPromise(
      Effect.gen(function* () {
        return yield* (yield* NativeJobsService).await(adminActor, jobId);
      }).pipe(
        Effect.retry({
          while: (error) => error instanceof VaultLifecycleError && error.code === "restoring",
          schedule: Schedule.spaced("10 millis"),
        }),
        Effect.timeout("20 seconds"),
      ),
    );
  const snapStart = await api.send("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
  });
  expect(snapStart.status).toBe(202);
  const snapJob = await waitJob((await snapStart.json()).jobId);
  expect(snapJob.status).toBe("succeeded");
  if (snapJob.result?.type !== "snapshot") throw new Error("Expected snapshot artifact");
  const preflightStart = await api.send("/api/vault/restore/preflight", "POST", {
    requestId: crypto.randomUUID(),
    artifactId: snapJob.result.artifactId,
    passphrase: nativeSyntheticPassphrase,
  });
  expect(preflightStart.status).toBe(202);
  const preflightJob = await waitJob((await preflightStart.json()).jobId);
  expect(preflightJob.status).toBe("succeeded");
  if (preflightJob.result?.type !== "preflight") throw new Error("Expected preflight result");
  const applyStart = await api.send("/api/vault/restore/apply", "POST", {
    requestId: crypto.randomUUID(),
    preflightId: preflightJob.result.preflightId,
    passphrase: nativeSyntheticPassphrase,
    confirmation: "RESTAURAR",
  });
  expect(applyStart.status).toBe(202);
  const applyJob = await waitJob((await applyStart.json()).jobId);
  expect(applyJob.status).toBe("succeeded");

  const relogin = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: api.admin.email, password: api.admin.password },
    "",
  );
  expect(relogin.status).toBe(200);
  const restoredCookie = extractCookie(relogin);
  await api.expectStatus(
    409,
    `/api/audit-events?limit=4&excludeReads=true&cursor=${encodeURIComponent(page1.nextCursor!)}`,
    "GET",
    undefined,
    restoredCookie,
  );
  await api.expectStatus(
    409,
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent(page1.snapshot!)}`,
    "GET",
    undefined,
    restoredCookie,
  );
}, 30000);

test("audit CSV rejects volume overflow explicitly (no silent truncation) and enforces scan work limits and cursor TTL", async () => {
  const limitedApi = await ready({
    auditLimits: { maxCsvRows: 5, maxScanFacts: 40, cursorTtlMs: 120 },
  });
  const patient = await limitedApi.patient(syntheticCpf(51));
  for (let i = 0; i < 8; i++) {
    await limitedApi.expectStatus(201, "/api/appointments", "POST", {
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: new Date(Date.now() + (i + 50) * 3600_000).toISOString(),
      durationMinutes: 15,
      reason: `Volume ${i}`,
      notes: "",
    });
  }

  // Exceeding maxCsvRows returns explicit 413 error (never silent truncation or partial CSV)
  const overflowRes = await limitedApi.send(
    "/api/audit-events/export.csv?entityType=appointment&excludeReads=true",
  );
  expect(overflowRes.status).toBe(413);
  expect(overflowRes.headers.get("x-audit-truncated")).toBeNull();
  const overflowText = await overflowRes.text();
  expect(overflowText).not.toContain('"Data/Hora"');
  expect(overflowText).toContain("limite");

  // Narrowing filter below maxCsvRows succeeds cleanly
  const narrowedRes = await limitedApi.send(
    "/api/audit-events/export.csv?entityType=patient&excludeReads=true",
  );
  expect(narrowedRes.status).toBe(200);

  // Cursor expires after cursorTtlMs and returns 409 without partial data
  const ttlPage1 = await limitedApi.read(
    auditEventListOutputSchema,
    200,
    "/api/audit-events?limit=2&excludeReads=true",
  );
  expect(ttlPage1.hasMore).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 180));
  await limitedApi.expectStatus(
    409,
    `/api/audit-events?limit=2&excludeReads=true&cursor=${encodeURIComponent(ttlPage1.nextCursor!)}`,
  );
  await limitedApi.expectStatus(
    409,
    `/api/audit-events/export.csv?excludeReads=true&snapshot=${encodeURIComponent(ttlPage1.snapshot!)}`,
  );

  // Tight scan work limit fails explicitly with 422 without partial results
  const workLimitedApi = await ready({
    auditLimits: { maxScanFacts: 3 },
  });
  await workLimitedApi.patient(syntheticCpf(52));
  const workRes = await workLimitedApi.send(
    "/api/audit-events?search=termo-inexistente-para-varredura&limit=10",
  );
  expect(workRes.status).toBe(422);
  expect(await workRes.text()).not.toContain('"auditEvents"');
}, 20000);
