import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { Effect, Schema } from "effect";
import {
  documentDeliveryListOutputSchema,
  recordDocumentDeliveryOutputSchema,
} from "@pluma/contracts/clinical/document-delivery";
import {
  confirmDocumentReviewResultSchema,
  documentOutputSchema,
  documentReviewResultSchema,
  type ConfirmDocumentReview,
  type PrepareDocumentReview,
} from "@pluma/contracts/clinical/document-review";
import {
  returnRequestListOutputSchema,
  returnRequestOutputSchema,
  scheduleReturnRequestOutputSchema,
} from "@pluma/contracts/clinical/return-request";
import { dashboardQueueOutputSchema } from "@pluma/contracts/dashboard";
import { NativeActorSchema, NativePatientSchema } from "@pluma/contracts/native-patient";
import { clinicalSigningCompleted } from "@pluma/contracts/patient-document";
import { serverWebSocketMessageSchema } from "@pluma/contracts/ws";
import type { ServerWebSocketMessage } from "@pluma/contracts/ws";
import { prepareClinicalRecord } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { syntheticSerproCms } from "../../../packages/vault-crypto/bun-test/fixtures/serpro-detached";
import { WebSocket } from "ws";
import { createNativeHttpFixture, issueWebSocketProtocol, readJson } from "./native-http-helpers";
import {
  configureSigningProfessional,
  createSyntheticWindowsSigningFixture,
  prepareSigningAttempt,
  reviewSigningDraft,
  syntheticSigningMaterial,
} from "./signing-review-helpers";

const fixtures: Array<{ close: () => Promise<void> }> = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  const results = await Promise.allSettled(fixtures.splice(0).map((f) => f.close()));
  for (const result of results) if (result.status === "rejected") throw result.reason;
});

function cpfCheckDigit(base: number[]) {
  const sum = base.reduce((acc, d, idx) => acc + d * (base.length + 1 - idx), 0);
  const rem = (sum * 10) % 11;
  return rem === 10 ? 0 : rem;
}

function syntheticCpf(seed: number) {
  const digits = Array.from({ length: 9 }, (_, i) => ((seed + i * 5 + 1) % 9) + 1);
  const d1 = cpfCheckDigit(digits);
  const d2 = cpfCheckDigit([...digits, d1]);
  return [...digits, d1, d2].join("");
}

async function openWs(origin: string, cookie: string) {
  const socket = new WebSocket(
    origin.replace("http:", "ws:") + "/ws",
    [await issueWebSocketProtocol(origin, cookie)],
    { headers: { Cookie: cookie, Origin: origin } },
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
    socket.addEventListener("error", () => reject(new Error("WS upgrade failed")), { once: true });
  });
  const wait = (predicate: (message: ServerWebSocketMessage) => boolean, timeoutMs = 4000) => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise<ServerWebSocketMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiters.delete(onMessage);
        reject(new Error(`WS timeout. Saw: ${JSON.stringify(messages)}`));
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

async function issueExamRequest(
  api: Awaited<ReturnType<typeof createNativeHttpFixture>>,
  patient: { id: string; revision: { head: string } },
  encounter: { id: string; updatedAt: string },
  mode: "clinical_record" | "paper" | "electronic_candidate",
  exams: string[],
  target: PrepareDocumentReview["target"] = { operation: "create" },
  amendmentReason?: string,
) {
  const prepBody: PrepareDocumentReview = {
    target,
    editorScope: {
      kind: "active",
      patientId: patient.id,
      consultationId: encounter.id,
      expectedEncounterUpdatedAt: encounter.updatedAt,
      expectedDraftRevision: null,
    },
    mode,
    ...(mode !== "clinical_record"
      ? {
          identityCheck: {
            patient: {
              expectedDemographicsHead: patient.revision.head,
              photoIdentityChecked: true,
              cpfChecked: true,
            },
            requester: { kind: "self" },
          },
        }
      : {}),
    content: {
      kind: "examRequest",
      purpose: {
        kind: "exam_request",
        diagnosisDisclosure: { kind: "absent" },
        minimumNecessaryConfirmed: true,
      },
      requestedExams: exams,
      clinicalIndication: "Avaliação clínica sintética",
      notes: "",
      outsideEncounterReason: null,
    },
  };
  const prepared = await api.read(
    documentReviewResultSchema,
    200,
    "/api/document-reviews/prepare",
    "POST",
    prepBody,
  );
  if (prepared.status !== "reviewable" || !prepared.reviewId) {
    throw new Error(`Expected reviewable exam request, got ${JSON.stringify(prepared.issues)}`);
  }
  const confirmBody: ConfirmDocumentReview = {
    kind: "examRequest",
    reviewId: prepared.reviewId,
    requestId: crypto.randomUUID(),
    approved: true,
    ...(amendmentReason ? { amendmentReason } : {}),
  };
  return api.read(
    confirmDocumentReviewResultSchema,
    201,
    "/api/document-reviews/confirm",
    "POST",
    confirmBody,
  );
}

test("document delivery separates issuance, print/output, signature, and confirmed delivery across paper, electronic PAdES, SERPRO detached P7S, amendments, replays, withdrawals, and historical records", async () => {
  const api = await createSyntheticWindowsSigningFixture();
  fixtures.push(api);
  const { certificate, key, trust } = syntheticSigningMaterial();
  await configureSigningProfessional(api.send);

  const patient = await api.patient();
  const otherPatient = (
    await api.read(Schema.Struct({ patient: NativePatientSchema }), 201, "/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: patient.fullName,
        dateOfBirth: "1985-03-22",
        sexGender: "female",
        documentId: syntheticCpf(73),
        phone: "(11) 98888-7777",
        email: "homonimo@example.invalid",
        address: "Av. Homônimo Sintético, 200",
        notes: "",
      },
    })
  ).patient;
  const session = await api.read(
    Schema.Struct({
      user: Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        role: Schema.Literals(["admin", "clinician", "viewer", "reception"]),
      }),
    }),
    200,
    "/api/session",
  );
  const adminActor = Schema.decodeUnknownSync(NativeActorSchema)(session.user);
  const encounter = await api.startConsultation({ patientId: patient.id, appointmentId: null });

  // 1. Internal clinical_record is never deliverable and never counted in undeliveredDocuments
  const internalDoc = await issueExamRequest(api, patient, encounter, "clinical_record", [
    "Creatinina",
  ]);
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: internalDoc.entity.id,
    expectedSourceHead: internalDoc.sourceHead,
    channel: "paper_handover",
  });

  // 2. Historical unreviewed document (no issue, legacy deliveredAt) stays historical without inventing a receipt
  const legacyExamId = crypto.randomUUID();
  const legacyNow = new Date().toISOString();
  await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) =>
        Effect.sync(() => {
          const cmd = prepareClinicalRecord(adminActor, {
            kind: "examRequest",
            entityId: legacyExamId,
            entity: {
              id: legacyExamId,
              patientId: patient.id,
              consultationId: encounter.id,
              outsideEncounterReason: null,
              requestedExams: ["Ureia"],
              clinicalIndication: "Registro histórico sem emissão revisada",
              notes: "",
              signatureDigital: "Legado",
              deliveredAt: legacyNow,
              createdByUserId: adminActor.id,
              createdAt: legacyNow,
              updatedAt: legacyNow,
            },
            requestId: crypto.randomUUID(),
            previous: null,
            reason: "Registro histórico sintético",
            intent: null,
            type: "ExamRequestCreated.v1",
          });
          vault.append(cmd, nativeVaultReducer);
        }),
      ),
    ),
  );
  const legacyList = await api.read(
    documentDeliveryListOutputSchema,
    200,
    `/api/document-delivery?patientId=${patient.id}&documentType=examRequest&documentId=${legacyExamId}`,
  );
  expect(legacyList.deliveries).toEqual([]);
  const legacyEntity = (
    await api.read(
      Schema.Struct({ examRequest: Schema.Struct({ sourceHead: Schema.String }) }),
      200,
      `/api/exam-requests/${legacyExamId}`,
    )
  ).examRequest;
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: legacyExamId,
    expectedSourceHead: legacyEntity.sourceHead,
    channel: "paper_handover",
  });

  // 3. Paper document: printing/output check does NOT confirm delivery; wrong patient or channel is rejected
  const paperDoc = await issueExamRequest(api, patient, encounter, "paper", ["Hemograma"]);
  const outputCheck = await api.read(documentOutputSchema, 200, "/api/document-output", "POST", {
    kind: "examRequest",
    sourceId: paperDoc.entity.id,
    patientId: patient.id,
    expectedSourceHead: paperDoc.sourceHead,
  });
  expect(outputCheck.status).toBe("paper");
  const dashAfterPrint = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
  );
  expect(dashAfterPrint.worklist?.undeliveredDocuments).toBe(1);

  // Wrong patient (homonym!) rejected with 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: otherPatient.id,
    documentType: "examRequest",
    documentId: paperDoc.entity.id,
    expectedSourceHead: paperDoc.sourceHead,
    channel: "paper_handover",
  });

  // Wrong channel (electronic on paper mode) rejected
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: paperDoc.entity.id,
    expectedSourceHead: paperDoc.sourceHead,
    channel: "electronic_signed_original",
    signedOriginal: { documentId: crypto.randomUUID(), sha256: "a".repeat(64) },
  });

  // Confirm paper delivery with idempotent replay, divergent replay rejection, and concurrent duplicate rejection
  const confirmReqId = crypto.randomUUID();
  const confirmPayload = {
    action: "confirm" as const,
    requestId: confirmReqId,
    patientId: patient.id,
    documentType: "examRequest" as const,
    documentId: paperDoc.entity.id,
    expectedSourceHead: paperDoc.sourceHead,
    channel: "paper_handover" as const,
    note: "Entregue em mãos ao paciente",
  };
  const confirmedDelivery = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    confirmPayload,
  );
  expect(confirmedDelivery.delivery.status).toBe("confirmed");
  expect(confirmedDelivery.delivery.currentRevision).toBe(true);
  expect(confirmedDelivery.delivery.confirmedByUserId).toBe(adminActor.id);

  // Replay with exact same requestId returns same delivery
  const replayedDelivery = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    confirmPayload,
  );
  expect(replayedDelivery.delivery.id).toBe(confirmedDelivery.delivery.id);

  // Divergent payload with same requestId -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    ...confirmPayload,
    note: "Nota divergente",
  });

  // Second concurrent confirm with new requestId while already confirmed -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    ...confirmPayload,
    requestId: crypto.randomUUID(),
  });

  // Withdraw with stale expectedUpdatedAt -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "withdraw",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: paperDoc.entity.id,
    deliveryId: confirmedDelivery.delivery.id,
    expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    reason: "Tentativa desatualizada",
  });

  // Withdraw with valid expectedUpdatedAt -> preserves original confirmation fields
  const withdrawReqId = crypto.randomUUID();
  const withdrawn = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      action: "withdraw",
      requestId: withdrawReqId,
      patientId: patient.id,
      documentType: "examRequest",
      documentId: paperDoc.entity.id,
      deliveryId: confirmedDelivery.delivery.id,
      expectedUpdatedAt: confirmedDelivery.delivery.updatedAt,
      reason: "Paciente esqueceu a folha no consultório",
    },
  );
  expect(withdrawn.delivery.status).toBe("withdrawn");
  expect(withdrawn.delivery.confirmedAt).toBe(confirmedDelivery.delivery.confirmedAt);
  expect(withdrawn.delivery.withdrawal?.reason).toBe("Paciente esqueceu a folha no consultório");

  // Re-confirm after withdrawal creates a second receipt while keeping withdrawn record in history
  const reconfirmed = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      ...confirmPayload,
      requestId: crypto.randomUUID(),
      note: "Segunda entrega confirmada",
    },
  );
  expect(reconfirmed.delivery.id).not.toBe(confirmedDelivery.delivery.id);
  const paperHistory = await api.read(
    documentDeliveryListOutputSchema,
    200,
    `/api/document-delivery?patientId=${patient.id}&documentType=examRequest&documentId=${paperDoc.entity.id}`,
  );
  expect(paperHistory.deliveries).toHaveLength(2);
  expect(paperHistory.deliveries.map((d) => d.status)).toEqual(["confirmed", "withdrawn"]);

  // 4. Amending the paper document marks new revision undelivered, rejects stale head, preserves old receipt history
  const amendedPaper = await issueExamRequest(
    api,
    patient,
    encounter,
    "paper",
    ["Hemograma", "TSH"],
    {
      operation: "amend",
      id: paperDoc.entity.id,
      expectedUpdatedAt: paperDoc.entity.updatedAt,
      expectedSourceHead: paperDoc.sourceHead,
    },
    "Inclusão de TSH na solicitação",
  );
  expect(amendedPaper.sourceHead).not.toBe(paperDoc.sourceHead);
  const dashAfterAmend = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
  );
  expect(dashAfterAmend.worklist?.undeliveredDocuments).toBe(1);

  // Stale sourceHead rejected (409)
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: paperDoc.entity.id,
    expectedSourceHead: paperDoc.sourceHead,
    channel: "paper_handover",
  });

  // Confirm new revision -> undeliveredDocuments drops to 0, history shows prior deliveries as currentRevision: false
  await api.read(recordDocumentDeliveryOutputSchema, 200, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: paperDoc.entity.id,
    expectedSourceHead: amendedPaper.sourceHead,
    channel: "paper_handover",
  });
  const historyAfterAmend = await api.read(
    documentDeliveryListOutputSchema,
    200,
    `/api/document-delivery?patientId=${patient.id}&documentType=examRequest&documentId=${paperDoc.entity.id}`,
  );
  expect(historyAfterAmend.deliveries).toHaveLength(3);
  expect(historyAfterAmend.deliveries.filter((d) => d.currentRevision)).toHaveLength(1);
  expect(historyAfterAmend.deliveries.filter((d) => !d.currentRevision)).toHaveLength(2);

  // 5. Electronic candidate WITHOUT signed PDF cannot be confirmed delivered
  const electronicDoc = await issueExamRequest(api, patient, encounter, "electronic_candidate", [
    "HbA1c",
  ]);
  // Attempting paper channel on electronic_candidate -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: electronicDoc.entity.id,
    expectedSourceHead: electronicDoc.sourceHead,
    channel: "paper_handover",
  });
  // Attempting electronic channel with bogus signed original -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: electronicDoc.entity.id,
    expectedSourceHead: electronicDoc.sourceHead,
    channel: "electronic_signed_original",
    signedOriginal: { documentId: crypto.randomUUID(), sha256: "b".repeat(64) },
  });

  // Sign electronic_candidate with synthetic Windows PAdES fixture
  const preparedWin = await prepareSigningAttempt(
    api.send,
    await api.send("/api/vidaas/prepare", "POST", {
      provider: "windows",
      cpf: "12345678909",
      kind: "examRequest",
      sourceId: electronicDoc.entity.id,
      patientId: patient.id,
      expectedSourceHead: electronicDoc.sourceHead,
      expectedUpdatedAt: electronicDoc.entity.updatedAt,
      confirmIdentityBinding: true,
    }),
  );
  const finishedWin = await api.send(preparedWin.path + "/finish-local", "POST", {
    provider: "windows",
    fingerprint: api.fingerprint,
    ...preparedWin.reviewed,
  });
  expect(finishedWin.status, await finishedWin.clone().text()).toBe(201);
  const winSigned = Schema.decodeUnknownSync(clinicalSigningCompleted)(await finishedWin.json());

  // Signed original alone is STILL undelivered until explicit confirmation!
  const dashAfterSign = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
  );
  expect(dashAfterSign.worklist?.undeliveredDocuments).toBe(1);

  // Wrong sha256 -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: electronicDoc.entity.id,
    expectedSourceHead: electronicDoc.sourceHead,
    channel: "electronic_signed_original",
    signedOriginal: { documentId: winSigned.documentId, sha256: "c".repeat(64) },
  });

  // Exact verified signed original -> succeeds and drops undeliveredDocuments to 0
  const electronicConfirmed = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      action: "confirm",
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      documentType: "examRequest",
      documentId: electronicDoc.entity.id,
      expectedSourceHead: electronicDoc.sourceHead,
      channel: "electronic_signed_original",
      signedOriginal: { documentId: winSigned.documentId, sha256: winSigned.sha256 },
    },
  );
  expect(electronicConfirmed.delivery.signedOriginal).toEqual({
    documentId: winSigned.documentId,
    sha256: winSigned.sha256,
  });
  const dashAfterElectronicDelivery = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
  );
  expect(dashAfterElectronicDelivery.worklist?.undeliveredDocuments).toBe(0);

  // 6. SERPRO detached P7S original requires BOTH PDF and matching detached P7S reference
  const draftDoc = (
    await (
      await api.send(`/api/encounters/${encounter.id}/documents`, "POST", {
        title: "Orientações sintéticas SERPRO",
        kind: "guidance",
        purpose: {
          kind: "guidance",
          instructions: "Orientações sintéticas com assinatura destacada",
          returnAdvice: "Retornar com resultados.",
          minimumNecessaryConfirmed: true,
        },
      })
    ).json()
  ).document;
  const certifiedDoc = await reviewSigningDraft(
    api.send,
    patient.id,
    encounter.id,
    draftDoc,
    "certify",
    "Orientações sintéticas com assinatura destacada",
  );
  const preparedSerpro = await prepareSigningAttempt(
    api.send,
    await api.send("/api/vidaas/prepare", "POST", {
      provider: "serpro",
      cpf: "12345678909",
      kind: "encounterDocument",
      sourceId: certifiedDoc.id,
      patientId: patient.id,
      expectedSourceHead: certifiedDoc.sourceHead,
      expectedUpdatedAt: certifiedDoc.updatedAt,
      confirmIdentityBinding: true,
    }),
  );
  const serproPdfBytes = Buffer.from(
    await (await api.send(preparedSerpro.path + "/preview")).arrayBuffer(),
  );
  await api.expectStatus(200, preparedSerpro.path + "/serpro-hash", "POST", {
    ...preparedSerpro.reviewed,
    algorithm: "sha256",
  });
  const cms = await syntheticSerproCms(serproPdfBytes, certificate, key, trust);
  const serproRes = await api.send(preparedSerpro.path + "/finish-local", "POST", {
    provider: "serpro",
    cmsBase64: cms.toString("base64"),
  });
  expect(serproRes.status, await serproRes.clone().text()).toBe(201);
  const serproSigned = Schema.decodeUnknownSync(clinicalSigningCompleted)(await serproRes.json());
  if (!serproSigned.detachedSignature) {
    throw new Error("Expected SERPRO detachedSignature");
  }

  // Omitting detached P7S reference on SERPRO -> 409
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "encounterDocument",
    documentId: certifiedDoc.id,
    expectedSourceHead: certifiedDoc.sourceHead,
    channel: "electronic_signed_original",
    signedOriginal: {
      documentId: serproSigned.documentId,
      sha256: serproSigned.sha256,
    },
  });

  // Providing exact PDF + detached P7S -> succeeds
  const serproConfirmed = await api.read(
    recordDocumentDeliveryOutputSchema,
    200,
    "/api/document-delivery",
    "POST",
    {
      action: "confirm",
      requestId: crypto.randomUUID(),
      patientId: patient.id,
      documentType: "encounterDocument",
      documentId: certifiedDoc.id,
      expectedSourceHead: certifiedDoc.sourceHead,
      channel: "electronic_signed_original",
      signedOriginal: {
        documentId: serproSigned.documentId,
        sha256: serproSigned.sha256,
        detachedSignatureDocumentId: serproSigned.detachedSignature.id,
        detachedSignatureSha256: serproSigned.detachedSignature.sha256,
      },
    },
  );
  expect(serproConfirmed.delivery.signedOriginal?.detachedSignatureDocumentId).toBe(
    serproSigned.detachedSignature.id,
  );
  expect(createHash("sha256").update(cms).digest("hex")).toBe(
    serproSigned.detachedSignature.sha256,
  );

  // 7. Changing patient demographics after review blocks confirming delivery on the old attestation
  const paperForDemographics = await issueExamRequest(api, patient, encounter, "paper", [
    "Perfil lipídico",
  ]);
  await api.expectStatus(200, `/api/patients/${patient.id}`, "PATCH", {
    requestId: crypto.randomUUID(),
    expectedRevision: patient.revision,
    reason: "Correção de endereço após emissão",
    demographics: {
      fullName: patient.fullName,
      dateOfBirth: patient.dateOfBirth,
      sexGender: patient.sexGender,
      documentId: patient.documentId,
      phone: patient.phone,
      email: patient.email,
      address: "Rua Nova Sintética, 999",
      notes: patient.notes,
    },
  });
  await api.expectStatus(409, "/api/document-delivery", "POST", {
    action: "confirm",
    requestId: crypto.randomUUID(),
    patientId: patient.id,
    documentType: "examRequest",
    documentId: paperForDemographics.entity.id,
    expectedSourceHead: paperForDemographics.sourceHead,
    channel: "paper_handover",
  });
});

test("structured return requests stay independent from narrative plan, handle scheduling/cancellation/completion/homonyms/concurrency, and emit live clinical WS updates without leaking to reception", async () => {
  const api = await createNativeHttpFixture();
  fixtures.push(api);
  const clinician = await api.createUserSession("clinician", {
    name: "Dra. Clínica Retorno",
    email: "clinica-retorno@example.invalid",
    password: "SYNTHETIC_CLINICIAN_PASSWORD_R1",
  });
  const reception = await api.createUserSession("reception", {
    name: "Recepção Retorno",
    email: "recepcao-retorno@example.invalid",
    password: "SYNTHETIC_RECEPTION_PASSWORD_R1",
  });

  const clinicianWs = await openWs(api.origin, clinician.cookie);
  const receptionWs = await openWs(api.origin, reception.cookie);

  // Two homonym patients with identical names and different DOB/CPF
  const patientA = (
    await api.read(
      Schema.Struct({ patient: NativePatientSchema }),
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Maria Silva Sintética",
          dateOfBirth: "1970-01-15",
          sexGender: "female",
          documentId: syntheticCpf(21),
          phone: "(11) 91111-1111",
          email: "maria-a@example.invalid",
          address: "Rua A, 10",
          notes: "",
        },
      },
      clinician.cookie,
    )
  ).patient;
  const patientB = (
    await api.read(
      Schema.Struct({ patient: NativePatientSchema }),
      201,
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: "Maria Silva Sintética",
          dateOfBirth: "1992-08-30",
          sexGender: "female",
          documentId: syntheticCpf(22),
          phone: "(11) 92222-2222",
          email: "maria-b@example.invalid",
          address: "Rua B, 20",
          notes: "",
        },
      },
      clinician.cookie,
    )
  ).patient;

  // 1. Writing "Retorno em 30 dias" in narrative plan + standalone future return appointment + generic pending item => pendingReturns === 0
  const encA = await api.startConsultation(
    { patientId: patientA.id, appointmentId: null },
    clinician.cookie,
  );
  await api.expectStatus(
    200,
    `/api/consultations/${encA.id}`,
    "PATCH",
    {
      expectedUpdatedAt: encA.updatedAt,
      reasonForEncounter: "HAS",
      assessment: "Controlada",
      plan: "Retorno em 30 dias com exames laboratoriais",
    },
    clinician.cookie,
  );
  await api.expectStatus(
    201,
    "/api/appointments",
    "POST",
    {
      requestId: crypto.randomUUID(),
      patientId: patientA.id,
      patientName: patientA.fullName,
      clinicianUserId: clinician.user.id,
      startsAt: new Date(Date.now() + 5 * 24 * 3600_000).toISOString(),
      durationMinutes: 30,
      reason: "Retorno avulso já agendado",
      notes: "",
    },
    clinician.cookie,
  );
  await api.expectStatus(
    201,
    "/api/pending-items",
    "POST",
    {
      title: "Pendência administrativa",
      description: "",
      area: "clinical",
      priority: "medium",
      assigneeUserId: clinician.user.id,
      patientId: patientA.id,
      consultationId: encA.id,
      dueAt: null,
    },
    clinician.cookie,
  );
  const dashZero = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(dashZero.worklist?.pendingReturns).toBe(0);

  // Cross-patient consultation linkage rejected (409)
  await api.expectStatus(
    409,
    "/api/return-requests",
    "POST",
    {
      patientId: patientB.id,
      consultationId: encA.id,
      reason: "Tentativa cruzada entre homônimos",
    },
    clinician.cookie,
  );

  // 2. Create structured return requests for BOTH homonyms (idempotent via requestId)
  const reqIdA = crypto.randomUUID();
  const createdA = (
    await api.read(
      returnRequestOutputSchema,
      201,
      "/api/return-requests",
      "POST",
      {
        requestId: reqIdA,
        patientId: patientA.id,
        consultationId: encA.id,
        reason: "Reavaliar pressão arterial",
        targetDate: "2027-02-15",
        windowDays: 30,
        notes: "Trazer MAPA",
      },
      clinician.cookie,
    )
  ).returnRequest;
  const replayedA = (
    await api.read(
      returnRequestOutputSchema,
      201,
      "/api/return-requests",
      "POST",
      {
        requestId: reqIdA,
        patientId: patientA.id,
        consultationId: encA.id,
        reason: "Reavaliar pressão arterial",
        targetDate: "2027-02-15",
        windowDays: 30,
        notes: "Trazer MAPA",
      },
      clinician.cookie,
    )
  ).returnRequest;
  expect(replayedA.id).toBe(createdA.id);

  // Clinician receives live WS event for returnRequest
  await clinicianWs.wait(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      m.event.entityType === "returnRequest" &&
      m.event.entityId === createdA.id &&
      m.event.patientId === patientA.id,
  );

  const createdB = (
    await api.read(
      returnRequestOutputSchema,
      201,
      "/api/return-requests",
      "POST",
      {
        requestId: crypto.randomUUID(),
        patientId: patientB.id,
        reason: "Reavaliar tireoide",
        targetDate: "2027-02-20",
      },
      clinician.cookie,
    )
  ).returnRequest;

  // Verify homonym disambiguation fields (ID, DOB, masked CPF)
  const listed = (
    await api.read(
      returnRequestListOutputSchema,
      200,
      "/api/return-requests?status=requested",
      "GET",
      undefined,
      clinician.cookie,
    )
  ).returnRequests;
  expect(listed).toHaveLength(2);
  const viewA = listed.find((r) => r.id === createdA.id)!;
  const viewB = listed.find((r) => r.id === createdB.id)!;
  expect(viewA.patientId).toBe(patientA.id);
  expect(viewB.patientId).toBe(patientB.id);
  expect(viewA.patientDateOfBirth).toBe("1970-01-15");
  expect(viewB.patientDateOfBirth).toBe("1992-08-30");
  expect(viewA.patientCpfMasked).not.toBe(viewB.patientCpfMasked);

  const dashTwo = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(dashTwo.worklist?.pendingReturns).toBe(2);

  // 3. Revise return request with optimistic concurrency check
  const revisedA = (
    await api.read(
      returnRequestOutputSchema,
      200,
      `/api/return-requests/${createdA.id}`,
      "PATCH",
      {
        requestId: crypto.randomUUID(),
        expectedUpdatedAt: createdA.updatedAt,
        reason: "Reavaliar pressão arterial e creatinina",
        windowDays: 45,
      },
      clinician.cookie,
    )
  ).returnRequest;
  expect(revisedA.reason).toBe("Reavaliar pressão arterial e creatinina");
  // Stale expectedUpdatedAt -> 409
  await api.expectStatus(
    409,
    `/api/return-requests/${createdA.id}`,
    "PATCH",
    {
      expectedUpdatedAt: createdA.updatedAt,
      reason: "Edição atrasada",
    },
    clinician.cookie,
  );

  // 4. Schedule return A atomically (idempotent replay must NOT create second appointment)
  const scheduleReqId = crypto.randomUUID();
  const schedulePayload = {
    requestId: scheduleReqId,
    expectedUpdatedAt: revisedA.updatedAt,
    startsAt: new Date(Date.now() + 10 * 24 * 3600_000).toISOString(),
    durationMinutes: 30,
  };
  const scheduledA = await api.read(
    scheduleReturnRequestOutputSchema,
    200,
    `/api/return-requests/${createdA.id}/schedule`,
    "POST",
    schedulePayload,
    clinician.cookie,
  );
  expect(scheduledA.returnRequest.effectiveStatus).toBe("scheduled");
  expect(scheduledA.returnRequest.appointmentId).toBe(scheduledA.appointment.id);
  expect(scheduledA.appointment.patientId).toBe(patientA.id);

  const replayedSchedule = await api.read(
    scheduleReturnRequestOutputSchema,
    200,
    `/api/return-requests/${createdA.id}/schedule`,
    "POST",
    schedulePayload,
    clinician.cookie,
  );
  expect(replayedSchedule.appointment.id).toBe(scheduledA.appointment.id);

  const dashOne = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(dashOne.worklist?.pendingReturns).toBe(1);

  // 5. Cancelling the linked appointment (even by reception!) returns request A to effectiveStatus="requested" & pendingReturns=2
  await api.expectStatus(
    200,
    `/api/appointments/${scheduledA.appointment.id}`,
    "PATCH",
    { status: "cancelled", statusReason: "Paciente pediu remarcação" },
    reception.cookie,
  );
  const afterApptCancel = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(afterApptCancel.worklist?.pendingReturns).toBe(2);
  const listAfterCancel = (
    await api.read(
      returnRequestListOutputSchema,
      200,
      `/api/return-requests?patientId=${patientA.id}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).returnRequests;
  expect(listAfterCancel[0]?.effectiveStatus).toBe("requested");
  expect(listAfterCancel[0]?.appointmentLinkState).toBe("cancelled");

  // Re-schedule return A and complete its encounter -> effectiveStatus="completed"
  const rescheduledA = await api.read(
    scheduleReturnRequestOutputSchema,
    200,
    `/api/return-requests/${createdA.id}/schedule`,
    "POST",
    {
      requestId: crypto.randomUUID(),
      expectedUpdatedAt: scheduledA.returnRequest.updatedAt,
      startsAt: new Date(Date.now() + 12 * 24 * 3600_000).toISOString(),
      durationMinutes: 30,
    },
    clinician.cookie,
  );
  // Complete encA first so we can start the return encounter
  const encAFresh = (
    await readJson(
      Schema.Struct({ consultation: Schema.Struct({ updatedAt: Schema.String }) }),
      await api.send(`/api/consultations/${encA.id}`, "GET", undefined, clinician.cookie),
    )
  ).consultation;
  await api.expectStatus(
    200,
    `/api/consultations/${encA.id}/complete`,
    "POST",
    { expectedUpdatedAt: encAFresh.updatedAt },
    clinician.cookie,
  );
  const returnEnc = await api.startConsultation(
    { patientId: patientA.id, appointmentId: rescheduledA.appointment.id },
    clinician.cookie,
  );
  const filledReturnEnc = (
    await readJson(
      Schema.Struct({ consultation: Schema.Struct({ updatedAt: Schema.String }) }),
      await api.send(
        `/api/consultations/${returnEnc.id}`,
        "PATCH",
        {
          expectedUpdatedAt: returnEnc.updatedAt,
          reasonForEncounter: "Retorno HAS",
          assessment: "Estável",
          plan: "Manter conduta",
        },
        clinician.cookie,
      ),
    )
  ).consultation;
  await api.expectStatus(
    200,
    `/api/consultations/${returnEnc.id}/complete`,
    "POST",
    { expectedUpdatedAt: filledReturnEnc.updatedAt },
    clinician.cookie,
  );
  const listAfterComplete = (
    await api.read(
      returnRequestListOutputSchema,
      200,
      `/api/return-requests?patientId=${patientA.id}`,
      "GET",
      undefined,
      clinician.cookie,
    )
  ).returnRequests;
  expect(listAfterComplete[0]?.effectiveStatus).toBe("completed");
  expect(listAfterComplete[0]?.appointmentLinkState).toBe("completed");

  // 6. Cancel return B explicitly -> pendingReturns drops to 0
  const cancelledB = (
    await api.read(
      returnRequestOutputSchema,
      200,
      `/api/return-requests/${createdB.id}/cancel`,
      "POST",
      {
        requestId: crypto.randomUUID(),
        expectedUpdatedAt: createdB.updatedAt,
        reason: "Paciente transferiu acompanhamento",
      },
      clinician.cookie,
    )
  ).returnRequest;
  expect(cancelledB.effectiveStatus).toBe("cancelled");
  expect(cancelledB.cancellationReason).toBe("Paciente transferiu acompanhamento");
  const dashEnd = await api.read(
    dashboardQueueOutputSchema,
    200,
    "/api/dashboard?view=queue",
    "GET",
    undefined,
    clinician.cookie,
  );
  expect(dashEnd.worklist?.pendingReturns).toBe(0);

  // 7. Reception NEVER received returnRequest WS events
  await new Promise((resolve) => setTimeout(resolve, 150));
  const leakedToReception = receptionWs.messages.filter(
    (m) =>
      m.type === "server.event" &&
      m.event.type === "record.changed" &&
      (m.event.entityType === "returnRequest" || m.event.entityType === "documentDelivery"),
  );
  expect(leakedToReception).toEqual([]);
});
