import { afterEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { appointmentOutputSchema } from "@pluma/contracts/appointment";
import { auditEventListOutputSchema } from "@pluma/contracts/audit";
import { userListOutputSchema } from "@pluma/contracts/auth";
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
import { createNativeHttpFixture, issueWebSocketProtocol } from "./native-http-helpers";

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

function cookie(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
}

async function createUserSession(
  api: Awaited<ReturnType<typeof ready>>,
  role: "reception" | "clinician" | "viewer",
  suffix: string,
) {
  const password = `SYNTHETIC_${role.toUpperCase()}_PASSWORD_${suffix}`;
  const created = await api.send("/api/users", "POST", {
    name: `${role} sintético ${suffix}`,
    email: `${role}-${suffix}@example.invalid`,
    password,
    role,
  });
  if (created.status !== 201) {
    throw new Error(`POST /api/users failed (${created.status}): ${await created.text()}`);
  }
  expect(created.status).toBe(201);
  const user = Schema.decodeUnknownSync(userListOutputSchema)(await created.json()).users[0]!;
  const login = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: `${role}-${suffix}@example.invalid`, password },
    "",
  );
  expect(login.status).toBe(200);
  return { user, cookie: cookie(login) };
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
  const queueRes = await api.send("/api/dashboard?view=queue", "GET", undefined, reception.cookie);
  expect(queueRes.status).toBe(200);
  const queueBody = Schema.decodeUnknownSync(unknownRecordSchema)(await queueRes.json());
  expect("worklist" in queueBody).toBe(false);
  const queue = Schema.decodeUnknownSync(dashboardQueueOutputSchema)(queueBody);
  expect(Array.isArray(queue.todayAppointments)).toBe(true);

  // 2. Positive: connect WS /ws as reception
  const ws = await openEventsWs(api, reception.cookie);

  // 3. Positive: create patient, search, directory search, completeness, patch
  const cpf = syntheticCpf(11);
  const createPatientRes = await api.send(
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
  );
  expect(createPatientRes.status).toBe(201);
  const createdPatient = Schema.decodeUnknownSync(patientEnvelopeSchema)(
    await createPatientRes.json(),
  ).patient;

  // Reception receives patient record.changed on /ws
  await ws.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      m.event.entityType === "patient" &&
      m.event.entityId === createdPatient.id,
  );

  expect(
    (
      await api.send(
        "/api/patients/search",
        "POST",
        { search: "Recepção", limit: 10, offset: 0 },
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (await api.send("/api/patients?search=Recep", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  const directoryRes = await api.send(
    "/api/patient-directory/search",
    "POST",
    { search: "Recep", order: "name", limit: 10, offset: 0 },
    reception.cookie,
  );
  expect(directoryRes.status).toBe(200);
  const directoryBody = await directoryRes.json();
  expect(directoryBody.patients[0]?.id).toBe(createdPatient.id);
  expect(
    (await api.send("/api/patients-completeness", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect(
    (
      await api.send(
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
      )
    ).status,
  ).toBe(200);

  // Reception GET /api/patients/:id (depends on packages/clinical-facts/src/patient.ts allowing patients:read)
  expect(
    (await api.send(`/api/patients/${createdPatient.id}`, "GET", undefined, reception.cookie))
      .status,
  ).toBe(200);

  // 4. Positive: schedule appointment (targeting a clinical professional), list, update, waitlist, schedule reads
  const startsAt = new Date(Date.now() + 2 * 3600_000).toISOString();
  // Reception cannot book an appointment without selecting a clinical professional
  expect(
    (
      await api.send(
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
      )
    ).status,
  ).toBe(400);

  const apptRes = await api.send(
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
  );
  expect(apptRes.status).toBe(201);
  const appt = Schema.decodeUnknownSync(appointmentOutputSchema)(await apptRes.json()).appointment;

  // Reception receives appointment record.changed on /ws
  await ws.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      m.event.entityType === "appointment" &&
      m.event.entityId === appt.id,
  );

  expect((await api.send("/api/appointments", "GET", undefined, reception.cookie)).status).toBe(
    200,
  );
  expect(
    (
      await api.send(
        `/api/appointments/${appt.id}`,
        "PATCH",
        { notes: "Confirmado por telefone" },
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  // Non-rescheduling PATCH still refuses empty or non-clinician clinicianUserId
  expect(
    (
      await api.send(
        `/api/appointments/${appt.id}`,
        "PATCH",
        { status: "cancelled", statusReason: "Teste", clinicianUserId: "" },
        reception.cookie,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await api.send(
        `/api/appointments/${appt.id}`,
        "PATCH",
        { status: "cancelled", statusReason: "Teste", clinicianUserId: reception.user.id },
        reception.cookie,
      )
    ).status,
  ).toBe(404);
  expect(
    (await api.send("/api/schedule/professionals", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect(
    (await api.send("/api/schedule/locations", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect(
    (await api.send("/api/schedule/services", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect((await api.send("/api/schedule/blocks", "GET", undefined, reception.cookie)).status).toBe(
    200,
  );
  expect(
    (await api.send("/api/schedule/holidays", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        "/api/schedule/holidays/upcoming?fromDate=2026-12-01&days=30",
        "GET",
        undefined,
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        `/api/schedule/slots?fromDate=2026-12-28&toDate=2026-12-28&clinicianUserId=${clinician.user.id}`,
        "GET",
        undefined,
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        "/api/schedule/conflicts",
        "POST",
        { startsAt, durationMinutes: 30, clinicianUserId: clinician.user.id },
        reception.cookie,
      )
    ).status,
  ).toBe(200);

  const waitlistCreate = await api.send(
    "/api/schedule/waitlist",
    "POST",
    {
      patientId: createdPatient.id,
      patientName: createdPatient.fullName,
      preferredPeriod: "Manhã",
      notes: "Encaixe se abrir vaga",
    },
    reception.cookie,
  );
  expect(waitlistCreate.status).toBe(201);
  const waitlistId = Schema.decodeUnknownSync(waitlistEntrySchema)(await waitlistCreate.json()).id;
  expect(
    (await api.send("/api/schedule/waitlist", "GET", undefined, reception.cookie)).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        `/api/schedule/waitlist/${waitlistId}`,
        "PATCH",
        { notes: "Atualizado" },
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (await api.send(`/api/schedule/waitlist/${waitlistId}`, "DELETE", undefined, reception.cookie))
      .status,
  ).toBe(200);

  // 5. Clinician starts encounter -> must trigger clinical record.changed that reception MUST NOT receive
  const startRes = await api.send(
    "/api/consultations/start",
    "POST",
    { patientId: createdPatient.id, appointmentId: null },
    clinician.cookie,
  );
  expect(startRes.status).toBe(201);
  const consultationId = Schema.decodeUnknownSync(consultationOutputSchema)(await startRes.json())
    .consultation.id;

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

  expect(
    (
      await api.send(
        "/api/consultations/start",
        "POST",
        { patientId: createdPatient.id, appointmentId: appt.id },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await api.send(
        `/api/exports/patients/${createdPatient.id}/chart`,
        "POST",
        {
          confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
          purpose: "Tentativa indevida pela recepção",
        },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
  expect(
    (await api.send("/api/settings", "PATCH", { clinicName: "Blocked" }, reception.cookie)).status,
  ).toBe(403);
  expect(
    (
      await api.send(
        "/api/document-delivery",
        "POST",
        { documentType: "prescription", documentId: crypto.randomUUID(), delivered: true },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await api.send(
        webSocketTicketPath,
        "POST",
        { purpose: "encounter", encounterId: consultationId },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
  for (const path of [
    `/api/encounters/${consultationId}/scribe/propose`,
    `/api/encounters/${consultationId}/capture-session`,
    `/api/assistant/patients/${createdPatient.id}/overview-summary`,
  ]) {
    const res = await api.send(path, "POST", {}, reception.cookie);
    expect({ path, status: res.status }).toEqual({ path, status: 403 });
  }

  // Clinical groups stay isolated from reception in directory search
  const groupRes = await api.send("/api/patient-groups", "POST", {
    name: "Oncologia sigilosa",
    description: "Grupo clínico restrito",
    color: "#1f5f5b",
    patientIds: [createdPatient.id],
  });
  expect(groupRes.status).toBe(201);
  const groupId = Schema.decodeUnknownSync(
    Schema.Struct({ group: Schema.Struct({ id: Schema.String }) }),
  )(await groupRes.json()).group.id;
  expect(
    (
      await api.send(
        "/api/patient-directory/search",
        "POST",
        { search: "", order: "recent", groupId, offset: 0, limit: 20 },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
  const groupSearch = Schema.decodeUnknownSync(
    Schema.Struct({ patients: Schema.Array(Schema.Unknown) }),
  )(
    await (
      await api.send(
        "/api/patient-directory/search",
        "POST",
        { search: "Oncologia", order: "recent", offset: 0, limit: 20 },
        reception.cookie,
      )
    ).json(),
  );
  expect(groupSearch.patients).toHaveLength(0);

  // Reception CANNOT delete appointments linked to a completed consultation
  const linkedApptRes = await api.send(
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
  );
  expect(linkedApptRes.status).toBe(201);
  const linkedAppt = Schema.decodeUnknownSync(appointmentOutputSchema)(
    await linkedApptRes.json(),
  ).appointment;
  // Close earlier in-progress encounter, start & complete a consultation on linkedAppt
  const prevEnc = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (await api.send(`/api/consultations/${consultationId}`)).json(),
  ).consultation;
  const prevFilled = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send(`/api/consultations/${consultationId}`, "PATCH", {
        expectedUpdatedAt: prevEnc.updatedAt,
        reasonForEncounter: "Motivo",
        assessment: "Avaliação",
        plan: "Conduta",
      })
    ).json(),
  ).consultation;
  expect(
    (
      await api.send(`/api/consultations/${consultationId}/complete`, "POST", {
        expectedUpdatedAt: prevFilled.updatedAt,
      })
    ).status,
  ).toBe(200);
  const linkedEnc = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send("/api/consultations/start", "POST", {
        patientId: createdPatient.id,
        appointmentId: linkedAppt.id,
      })
    ).json(),
  ).consultation;
  const linkedFilled = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send(`/api/consultations/${linkedEnc.id}`, "PATCH", {
        expectedUpdatedAt: linkedEnc.updatedAt,
        reasonForEncounter: "Motivo",
        assessment: "Avaliação",
        plan: "Conduta",
      })
    ).json(),
  ).consultation;
  expect(
    (
      await api.send(`/api/consultations/${linkedEnc.id}/complete`, "POST", {
        expectedUpdatedAt: linkedFilled.updatedAt,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        `/api/appointments/${linkedAppt.id}`,
        "DELETE",
        { reason: "Tentativa indevida em concluído" },
        reception.cookie,
      )
    ).status,
  ).toBe(409);

  // Reception CAN delete/trash an unlinked scheduled appointment AND undo it via appointment trash
  expect(
    (
      await api.send(
        `/api/appointments/${appt.id}`,
        "DELETE",
        { reason: "Desmarcado pela recepção" },
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  const trashedAppointments = await api.send(
    "/api/trash?entityType=appointment",
    "GET",
    undefined,
    reception.cookie,
  );
  expect(trashedAppointments.status).toBe(200);
  const trashedItems = Schema.decodeUnknownSync(
    Schema.Struct({ items: Schema.Array(Schema.Struct({ entityId: Schema.String })) }),
  )(await trashedAppointments.json()).items;
  expect(trashedItems.some((item) => item.entityId === appt.id)).toBe(true);
  expect(
    (
      await api.send(
        "/api/trash/restore",
        "POST",
        { entityType: "appointment", entityId: appt.id },
        reception.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        "/api/trash/restore",
        "POST",
        { entityType: "consultation", entityId: consultationId },
        reception.cookie,
      )
    ).status,
  ).toBe(403);
});

test("dashboard worklist counts and document-delivery toggle undeliveredDocuments", async () => {
  const api = await ready();
  expect(
    (
      await api.send("/api/auth/profile", "PATCH", {
        professionalDocumentProfile: {
          crmNumber: "123456",
          crmUf: "SP",
          rqe: { kind: "none_declared" },
          phone: "11999990000",
          email: null,
          address: "Rua Clínica Sintética, 100",
        },
      })
    ).status,
  ).toBe(200);
  const patient = await api.patient();
  const startRes = await api.send("/api/consultations/start", "POST", {
    patientId: patient.id,
    appointmentId: null,
  });
  expect(startRes.status).toBe(201);
  const encounter = Schema.decodeUnknownSync(consultationOutputSchema)(
    await startRes.json(),
  ).consultation;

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
  const internalPrepared = Schema.decodeUnknownSync(documentReviewResultSchema)(
    await internalPrepRes.json(),
  );
  if (internalPrepared.status !== "reviewable" || !internalPrepared.reviewId)
    throw new Error("Expected reviewable internal exam request.");
  const internalConfirmed = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
    await (
      await api.send("/api/document-reviews/confirm", "POST", {
        kind: "examRequest",
        reviewId: internalPrepared.reviewId,
        requestId: crypto.randomUUID(),
        approved: true,
      } satisfies ConfirmDocumentReview)
    ).json(),
  );
  expect(
    (
      await api.send("/api/document-delivery", "POST", {
        documentType: "examRequest",
        documentId: internalConfirmed.entity.id,
        delivered: true,
      })
    ).status,
  ).toBe(409);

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
  const prepareRes = await api.send("/api/document-reviews/prepare", "POST", prepareBody);
  expect(prepareRes.status).toBe(200);
  const prepared = Schema.decodeUnknownSync(documentReviewResultSchema)(await prepareRes.json());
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
  const confirmRes = await api.send("/api/document-reviews/confirm", "POST", confirmBody);
  expect(confirmRes.status).toBe(201);
  const confirmed = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
    await confirmRes.json(),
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

  // Verify dashboard worklist counts (both queue and full dashboard)
  const queueDash = Schema.decodeUnknownSync(dashboardQueueOutputSchema)(
    await (await api.send("/api/dashboard?view=queue")).json(),
  );
  expect(queueDash.worklist).toEqual({
    openEncounters: 1,
    undeliveredDocuments: 1,
    pendingExams: 2,
    pendingReturns: 2,
  });
  const fullDash = Schema.decodeUnknownSync(dashboardOutputSchema)(
    await (await api.send("/api/dashboard")).json(),
  );
  expect(fullDash.worklist).toEqual(queueDash.worklist);

  // Toggle document delivery ON -> undeliveredDocuments drops to 0
  const markDelivered = await api.send("/api/document-delivery", "POST", {
    documentType: "examRequest",
    documentId: confirmed.entity.id,
    delivered: true,
  });
  expect(markDelivered.status).toBe(200);
  const deliveredOut = Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)(
    await markDelivered.json(),
  );
  expect(typeof deliveredOut.deliveredAt).toBe("string");

  const afterDelivered = Schema.decodeUnknownSync(dashboardQueueOutputSchema)(
    await (await api.send("/api/dashboard?view=queue")).json(),
  );
  expect(afterDelivered.worklist?.undeliveredDocuments).toBe(0);

  // Marking examRequest delivered must NOT flag tracked items as priorIssue or expose bogus activation
  const trackingAfterDelivery = Schema.decodeUnknownSync(
    Schema.Struct({
      items: Schema.Array(Schema.Struct({ priorIssue: Schema.Boolean })),
      activation: Schema.Record(Schema.String, Schema.String),
    }),
  )(await (await api.send(`/api/patients/${patient.id}/exam-tracking`)).json());
  expect(trackingAfterDelivery.items.length).toBeGreaterThan(0);
  expect(trackingAfterDelivery.items.every((item) => !item.priorIssue)).toBe(true);
  expect(Object.keys(trackingAfterDelivery.activation)).toHaveLength(0);

  // Toggle document delivery OFF -> undeliveredDocuments returns to 1
  const unmark = await api.send("/api/document-delivery", "POST", {
    documentType: "examRequest",
    documentId: confirmed.entity.id,
    delivered: false,
  });
  expect(unmark.status).toBe(200);
  const unmarkedOut = Schema.decodeUnknownSync(recordDocumentDeliveryOutputSchema)(
    await unmark.json(),
  );
  expect(unmarkedOut.deliveredAt).toBeNull();

  const afterUnmarked = Schema.decodeUnknownSync(dashboardQueueOutputSchema)(
    await (await api.send("/api/dashboard?view=queue")).json(),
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
  expect((await api.send(`/api/patients/${patient.id}`)).status).toBe(200);

  // Paginate through all events with excludeReads=true, limit=50
  const seenIds = new Set<string>();
  const allFilteredIds: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  for (;;) {
    pages++;
    const params = new URLSearchParams({ limit: "50", excludeReads: "true" });
    if (cursor) params.set("cursor", cursor);
    const pageRes = await api.send(`/api/audit-events?${params.toString()}`);
    expect(pageRes.status).toBe(200);
    const page = Schema.decodeUnknownSync(auditEventListOutputSchema)(await pageRes.json());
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
  const apptAuditRes = await api.send(
    "/api/audit-events?entityType=appointment&limit=100&excludeReads=true",
  );
  expect(apptAuditRes.status).toBe(200);
  const apptPage1 = Schema.decodeUnknownSync(auditEventListOutputSchema)(await apptAuditRes.json());
  expect(apptPage1.auditEvents.length).toBe(100);
  expect(apptPage1.hasMore).toBe(true);
  expect(apptPage1.auditEvents.every((e) => e.entityType === "appointment")).toBe(true);
  const apptAuditRes2 = await api.send(
    `/api/audit-events?entityType=appointment&limit=100&excludeReads=true&cursor=${apptPage1.nextCursor}`,
  );
  const apptPage2 = Schema.decodeUnknownSync(auditEventListOutputSchema)(
    await apptAuditRes2.json(),
  );
  expect(apptPage2.auditEvents.length).toBe(25);
  expect(apptPage2.hasMore).toBe(false);

  // Accent-insensitive search
  const searchRes = await api.send(
    "/api/audit-events?search=agendado&entityType=appointment&limit=10",
  );
  expect(searchRes.status).toBe(200);
  const searchPage = Schema.decodeUnknownSync(auditEventListOutputSchema)(await searchRes.json());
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
  expect(
    (await api.send("/api/audit-events/export.csv", "GET", undefined, clinician.cookie)).status,
  ).toBe(403);
  expect(
    (await api.send("/api/audit-events/export.csv", "GET", undefined, viewer.cookie)).status,
  ).toBe(403);
  expect(
    (await api.send("/api/audit-events/export.csv", "GET", undefined, reception.cookie)).status,
  ).toBe(403);
});
