import { createScribeClaimReview, insertScribeDecision } from "@pluma/client-runtime/scribe-review";
import type { ScribeDecisionInput } from "@pluma/contracts/ai/scribe-decision";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { VaultLifecycleService } from "../../../packages/server-runtime/src/services/vault-lifecycle";
import { readVaultSession } from "../../../packages/server-runtime/src/auth/local-auth";
import { prepareTranscriptFinal } from "../../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../../packages/projections/src/system-audit";
import {
  editSummaryField,
  rebaseSummary,
  summaryConflicts,
} from "@pluma/client-runtime/summary-draft";
import { createReviewCommands, rebaseSafetyDraft } from "@pluma/client-runtime/safety-review";
import { manualFollowup as scenario } from "../../../quality/seed/fixtures/manual-followup";
import { MedCalcCalculator } from "@pluma/contracts/medcalc/http";
import { jsonValueSchema } from "@pluma/contracts/shared";
import { reviewScoreInputs } from "@pluma/medcalc-core/calculator-fields";
import { buildInput, compileScoreForm } from "../src/screens/medcalc/form";
import { calculatorEngine } from "../src/screens/medcalc/engine";
import { createOcrSidecarFixture, ocrTestUpload } from "../../server/bun-test/fixtures/ocr";
import { labApproval, reviewRows } from "@pluma/client-runtime/lab-review";
import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { Doc, XmlElement, XmlText, applyUpdate, encodeStateAsUpdate, encodeStateVector } from "yjs";
import {
  encounterForm,
  reconcileEncounter,
  saveReviewedEncounter,
} from "../src/screens/patients/encounter-note";
import { QueryClient } from "@tanstack/react-query";
import { createConnectionSupervisor } from "@pluma/client-runtime/connection";
import { createEncounterRealtimeClient } from "@pluma/client-runtime/realtime";
import { PrescriptionSafetyBlockedError } from "@pluma/client-runtime/rpc";
import { assistantThreadSchema } from "@pluma/contracts/ai/assistant";
import { WebSocketConnectionsService } from "../../../packages/server-runtime/src/services/websocket-connections";
import { watchWorkspaceAccess } from "../src/workspace-access";
import {
  appendNoteBlock,
  convertNoteAiFieldsToText,
  noteText,
} from "../src/screens/patients/note-edit";
import { rxReviewAvailability } from "../src/screens/patients/rx-review";
import { createAndroidFixture, eventually } from "./hub-fixture";
import { scheduleConflictSchema } from "@pluma/contracts/clinical/schedule";
import { calendarDayWindow, parseClinicDateTime } from "@pluma/shared/agenda-calendar";
import { patientFilePicker, snapshotSelectors } from "./native-modules";

const { chooseKnowledgeFile, chooseLabReport } = await import("../src/patient-files");

test.each([1001, 401, 423])(
  "Android revokes private state immediately on %i",
  async (status) => {
    const fixture = await createAndroidFixture();
    const { api, hub } = fixture;
    const queries = new QueryClient();
    const unregister = hub.registerPrivateState(() => queries.clear());
    const cleared = Promise.withResolvers<"denied" | "disconnected">();
    const access = watchWorkspaceAccess(hub, (reason) => cleared.resolve(reason));
    const supervisor = createConnectionSupervisor({
      profile: {
        id: "android",
        environmentId: "android-fixture",
        endpointId: "remote",
        label: "Synthetic Android hub",
        httpBaseUrl: hub.origin,
        wsBaseUrl: hub.origin.replace(/^https/u, "wss"),
      },
      http: hub.http,
      webSocketCtor: new Proxy(WebSocket, {
        construct(_target, [address, protocols]: [URL, string[]]) {
          return fixture.openSocket(address, protocols);
        },
      }),
      onStatus: access.connectionChanged,
    });
    try {
      await fixture.login();
      const patient = await api.patient();
      queries.setQueryData(["chart", patient.id], await hub.patients.getPatient(patient.id));
      const epoch = hub.http.accessEpoch();
      const pendingTransfer = Promise.withResolvers<string | null>();
      snapshotSelectors.set(hub.origin, () => pendingTransfer.promise);
      const transfer = hub.snapshotFiles.save(crypto.randomUUID()).then(
        () => undefined,
        (error: unknown) => error,
      );
      if (status === 1001) {
        supervisor.start();
        await eventually(() => expect(supervisor.getStatus()).toBe("connected"));
        await api.runtime.runPromise(
          Effect.flatMap(WebSocketConnectionsService, (ws) =>
            ws.closeAll(1001, "Servidor encerrando"),
          ),
        );
        expect(await cleared.promise).toBe("disconnected");
      } else {
        const revoked =
          status === 401
            ? await api.send("/api/auth/lock-session", "POST", undefined, fixture.cookie())
            : await api.send("/api/vault/lock", "POST", {});
        expect(revoked.ok).toBe(true);
        const read = hub.patients.getPatient(patient.id);
        await expect(read).rejects.toThrow();
        expect(await cleared.promise).toBe("denied");
      }
      expect(hub.http.accessEpoch()).toBe(Number(epoch) + 1);
      expect(queries.getQueryData(["chart", patient.id])).toBeUndefined();
      pendingTransfer.resolve(null);
      expect(await transfer).toMatchObject({ message: "O contexto de acesso mudou." });
    } finally {
      access.dispose();
      supervisor.stop();
      unregister();
      await fixture.close();
    }
  },
  20_000,
);

test("Android converts pending AI fields without replacing surrounding text", () => {
  const doc = new Doc();
  try {
    const fragment = doc.getXmlFragment("default");
    const paragraph = new XmlElement("paragraph");
    const field = new XmlElement("clinicalTemplateField");
    field.setAttribute("id", crypto.randomUUID());
    field.setAttribute("label", "Exame físico");
    field.setAttribute("instruction", "Preenchimento sintético");
    const prefix = new XmlText();
    prefix.insert(0, "Texto preservado. ", { bold: {} });
    const suffix = new XmlText();
    suffix.insert(0, "Sufixo preservado.");
    paragraph.insert(0, [prefix, field, suffix]);
    fragment.insert(0, [paragraph]);

    convertNoteAiFieldsToText(fragment);

    expect(paragraph.toArray()[0]).toBe(prefix);
    expect(paragraph.toArray()[2]).toBe(suffix);
    expect(paragraph.get(1)).toBeInstanceOf(XmlText);
    expect(noteText(paragraph)).toBe("Texto preservado. Exame físico: Sufixo preservado.");
  } finally {
    doc.destroy();
  }
});

test("Android encounter notes synchronize across peers and the private draft survives reconnect", async () => {
  const fixture = await createAndroidFixture();
  const { hub } = fixture;
  const cleanup = new Set<() => void>();
  try {
    await fixture.login();
    const { patient } = await hub.patients.createPatient(scenario.patient);
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      appointmentId: null,
    });
    const { draft } = await hub.consultations.saveEncounterDraft(consultation.id, {
      expectedRevision: null,
      title: consultation.title,
      consultationDate: consultation.consultationDate,
      reasonForEncounter: scenario.consultation.reasonForEncounter,
      assessment: "",
      plan: "",
      richTextContentJson: consultation.richTextContentJson,
    });
    expect(draft?.reasonForEncounter).toBe(scenario.consultation.reasonForEncounter);

    function connect(onSocket?: (socket: WebSocket) => void) {
      const client = createEncounterRealtimeClient({
        baseUrl: hub.origin,
        encounterId: consultation.id,
        deviceKind: "mobile",
        http: hub.http,
        reconnectBaseMs: 50,
        createWebSocket(url, protocols) {
          const socket = fixture.openSocket(url, protocols);
          onSocket?.(socket);
          return socket;
        },
      });
      cleanup.add(client.dispose);
      client.connect();
      return client;
    }

    let mobileSocket: WebSocket | undefined;
    const mobile = connect((socket) => {
      mobileSocket = socket;
    });
    const peer = connect();
    await eventually(() => {
      expect(mobile.getConnectionState()).toBe("connected");
      expect(peer.getConnectionState()).toBe("connected");
    });
    const localNote = mobile.doc.getXmlFragment("default");
    const peerNote = peer.doc.getXmlFragment("default");
    appendNoteBlock(localNote, scenario.sync.initial, "paragraph");
    await eventually(() => expect(noteText(peerNote).trim()).toBe(scenario.sync.initial));

    const original = mobileSocket;
    if (!original) throw new Error("Android socket was not started");
    const dropped = Promise.withResolvers<void>();
    cleanup.add(
      mobile.onConnectionStateChange((state) => {
        if (state !== "reconnecting") return;
        appendNoteBlock(localNote, scenario.sync.offline, "paragraph");
        dropped.resolve();
      }),
    );
    original.close(4001, "Synthetic network interruption");
    await dropped.promise;
    await eventually(() => {
      expect(mobile.getConnectionState()).toBe("connected");
      expect(mobileSocket).not.toBe(original);
      expect(noteText(peerNote)).toContain(scenario.sync.offline);
    });
    appendNoteBlock(peerNote, scenario.sync.peer, "paragraph");
    await eventually(() => expect(noteText(localNote)).toContain(scenario.sync.peer));
    expect((await hub.consultations.getEncounterDraft(consultation.id)).draft).toEqual(draft);
    const block = new XmlElement("paragraph");
    const before = new XmlText();
    before.insert(0, "Primeira linha");
    const after = new XmlText();
    after.insert(0, "Segunda linha");
    block.insert(0, [before, new XmlElement("hardBreak"), after]);
    peerNote.push([block]);
    await eventually(() => expect(noteText(localNote)).toContain("Primeira linha\nSegunda linha"));
    const form = {
      ...encounterForm(consultation),
      clinicalReview: { pregnancy: "absent" as const },
      plan: "Plano local",
      reasonForEncounter: "Consulta sintética",
    };
    const { consultation: remote } = await hub.consultations.updateConsultation(consultation.id, {
      expectedUpdatedAt: consultation.updatedAt,
      assessment: "Avaliação de outro profissional",
      clinicalReview: { lactation: "present" },
    });
    const saves: string[] = [];
    const recordSave = (item: typeof consultation) => saves.push(item.id);
    await expect(
      saveReviewedEncounter(
        hub,
        mobile,
        consultation,
        form,
        false,
        recordSave,
        draft?.revision ?? null,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(saves).toEqual([]);
    const merged = reconcileEncounter(form, consultation, remote);
    await saveReviewedEncounter(
      hub,
      mobile,
      remote,
      merged,
      true,
      recordSave,
      draft?.revision ?? null,
    );
    expect(saves).toEqual([consultation.id]);
    const { consultations } = await hub.consultations.listConsultations(patient.id);
    expect(consultations).toMatchObject([
      { status: "completed", assessment: "Avaliação de outro profissional", plan: "Plano local" },
    ]);
    expect(consultations[0]?.clinicalReview).toEqual({ pregnancy: "absent", lactation: "present" });
    expect(consultations[0]?.renderedHtml).toContain("Primeira linha<br>Segunda linha");
  } finally {
    for (const dispose of cleanup) dispose();
    await fixture.close();
  }
}, 20_000);

test("Android cannot issue a prescription that the real hub blocks for an allergy", async () => {
  const fixture = await createAndroidFixture({
    models: {
      models: {
        rx_selector: new MockLanguageModelV4({
          doGenerate: ["outpatient:pneumologia", "pneumonia-comunitaria"].map((id) => ({
            content: [{ type: "text", text: JSON.stringify({ ids: [id] }) }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 10, text: 10, reasoning: undefined },
            },
            warnings: [],
          })),
        }),
      },
    },
  });
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const patient = await api.patient();
    const { consultation } = await hub.consultations.startConsultation({
      aiPreference: "informed",
      patientId: patient.id,
      appointmentId: null,
    });
    await hub.consultations.updateConsultation(consultation.id, {
      expectedUpdatedAt: consultation.updatedAt,
      reasonForEncounter: "Pneumonia adquirida na comunidade.",
    });
    const { clinicalSummary } = await hub.records.getClinicalSummary(patient.id);
    const localNarrative = editSummaryField(
      null,
      clinicalSummary,
      "currentMedications",
      "Relato sintético não conciliado.",
    );
    if (!localNarrative) throw Error("Missing draft");
    const { clinicalSummary: remoteSummary } = await hub.records.updateClinicalSummary(patient.id, {
      expectedUpdatedAt: clinicalSummary.updatedAt,
      currentMedications: "Relato de outra sessão",
      importantNotes: "Não sobrescrever.",
    });
    await expect(
      hub.records.updateClinicalSummary(patient.id, {
        expectedUpdatedAt: localNarrative.base.updatedAt,
        ...localNarrative.fields,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(summaryConflicts(localNarrative, remoteSummary)).toContain(
      "Medicações em uso (versão salva): Relato de outra sessão",
    );
    const merged = rebaseSummary(localNarrative, remoteSummary);
    if (!merged) throw Error("Draft unexpectedly cleared");
    const { clinicalSummary: updatedSummary } = await hub.records.updateClinicalSummary(
      patient.id,
      { expectedUpdatedAt: merged.base.updatedAt, ...merged.fields },
    );
    expect(updatedSummary).toMatchObject({
      currentMedications: "Relato sintético não conciliado.",
      importantNotes: "Não sobrescrever.",
    });
    const allergy = await api.send("/api/patient-safety", "POST", {
      category: "allergy",
      label: "amoxicilina",
      patientId: patient.id,
    });
    expect(allergy.status).toBe(201);

    const [proposal] = await hub.clinical.proposeRx(consultation.id);
    if (!proposal) throw new Error("Expected a deterministic prescription proposal");
    expect(proposal.blocked).toBe(true);
    expect(proposal.alerts.map(({ code }) => code)).toContain("safety_reconciliation");
    expect(proposal.alerts.map(({ severity }) => severity)).toContain("blocking");
    expect(rxReviewAvailability(proposal, true)).toEqual({ blocked: true, canReview: false });
    const currentEncounter = (await hub.consultations.getConsultation(consultation.id))
      .consultation;
    await expect(
      hub.clinical.prepareRxReview(consultation.id, {
        proposalId: proposal.proposalId,
        quantities: proposal.medications.length
          ? proposal.medications.map(() => "quantidade sintética")
          : ["quantidade sintética"],
        editorScope: {
          kind: "active",
          patientId: patient.id,
          consultationId: consultation.id,
          expectedEncounterUpdatedAt: currentEncounter.updatedAt,
          expectedDraftRevision: null,
        },
        mode: "clinical_record",
      }),
    ).rejects.toBeInstanceOf(PrescriptionSafetyBlockedError);
    expect((await hub.prescriptions.listPrescriptions(patient.id)).prescriptions).toEqual([]);
    const chart = await hub.records.listPatientSafetyEntries(patient.id);
    const medicationReview = chart.reviews.find((r) => r.category === "medication");
    if (!medicationReview) throw Error("Missing medication review");
    const command = createReviewCommands(() => hub.newRequestId());
    await hub.records.reviewPatientSafety(patient.id, command(medicationReview));
    expect(
      (await hub.records.listPatientSafetyEntries(patient.id)).reviews.find(
        (r) => r.category === "medication",
      )?.state,
    ).toBe("none_known");
    const [entry] = chart.entries;
    if (!entry) throw Error("Missing structured allergy");
    const mobileDraft = {
      category: entry.category,
      label: entry.label,
      details: "Edição local mantida",
    };
    const { entry: remote } = await hub.records.updatePatientSafetyEntry(entry.id, {
      expectedUpdatedAt: entry.updatedAt,
      requestId: hub.newRequestId(),
      label: "Alteração remota",
    });
    await expect(
      hub.records.updatePatientSafetyEntry(entry.id, {
        expectedUpdatedAt: entry.updatedAt,
        requestId: hub.newRequestId(),
        ...mobileDraft,
      }),
    ).rejects.toMatchObject({ status: 409 });
    const corrected = rebaseSafetyDraft(entry, mobileDraft, remote);
    expect(corrected).toMatchObject({ label: "Alteração remota", details: "Edição local mantida" });
    await hub.records.updatePatientSafetyEntry(entry.id, {
      ...corrected,
      requestId: hub.newRequestId(),
      expectedUpdatedAt: remote.updatedAt,
    });
  } finally {
    await fixture.close();
  }
}, 20_000);

test("Android reviews and approves only the applicable CAM-ICU inputs against the native hub", async () => {
  const score = new MockLanguageModelV4({
    doGenerate: [{ fields: [] }].map((output) => ({
      content: [{ type: "text" as const, text: JSON.stringify(output) }],
      finishReason: { unified: "stop" as const, raw: "stop" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      },
      warnings: [],
    })),
  });
  const fixture = await createAndroidFixture({ models: { models: { score_extractor: score } } });
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const patient = await api.patient();
    const { consultation } = await hub.consultations.startConsultation({
      aiPreference: "informed",
      patientId: patient.id,
      appointmentId: null,
    });
    await hub.consultations.updateConsultation(consultation.id, {
      expectedUpdatedAt: consultation.updatedAt,
      reasonForEncounter: "Revisar CAM-ICU.",
    });
    const [card] = await hub.clinical.proposeScores(consultation.id, {
      calculatorId: "cam-icu-delirium",
    });
    if (card?.kind !== "partial") throw new Error("Expected an unanswered CAM-ICU proposal");
    const { calculator } = await hub.request(
      "/api/medcalc/calculators/cam-icu-delirium",
      MedCalcCalculator,
    );
    const form = compileScoreForm(calculator.inputSchema, calculator.id);
    const rass =
      form.kind === "object" && form.fields.find(({ name }) => name === "rassScore")?.node;
    if (!rass || rass.kind !== "choice") throw new Error("Missing RASS selector");
    const select = (value: number) => {
      const index = rass.options.findIndex((option) => option.value === value);
      expect(index).toBeGreaterThanOrEqual(0);
      const answers = Schema.decodeUnknownSync(Schema.Record(Schema.String, jsonValueSchema))(
        buildInput(form, { "/rassScore": String(index) }).candidate,
      );
      return reviewScoreInputs(card, calculator.inputSchema, answers);
    };
    expect(select(-3).missing).toContain("hasAcuteChangeOrFluctuation");
    const review = select(-5);
    expect(review.missing).toEqual([]);
    expect(review.editable).toEqual(["rassScore"]);
    expect(
      await calculatorEngine(hub).evaluate(
        calculator.id,
        review.values,
        new AbortController().signal,
      ),
    ).toMatchObject({
      ok: true,
      engineRuntime: "lean-native",
      value: { assessmentStatus: "unable-to-assess" },
    });
    expect(
      await hub.clinical.approveScore(consultation.id, {
        proposalId: card.proposalId,
        fields: review.fields,
      }),
    ).toMatchObject({
      scoreDisplay: "não avaliável",
      inputs: { rassScore: { value: -5 }, hasAcuteChangeOrFluctuation: { state: "Missing" } },
    });
  } finally {
    await fixture.close();
  }
}, 15_000);

class NativeXhr extends EventTarget {
  status = 200;
  readyState = 0;
  responseText = "";
  responseType = "";
  withCredentials = false;
  readonly started = Promise.withResolvers<void>();
  readonly headers = new Headers();
  aborted = false;

  open(method: string, url: string, asynchronous: boolean) {
    expect(method).toBe("POST");
    expect(new URL(url).pathname).toMatch(/^\/api\/assistant\/threads\/.+\/messages$/u);
    expect(asynchronous).toBe(true);
  }

  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }

  getResponseHeader(name: string) {
    return name.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null;
  }

  send(body: string) {
    expect(JSON.parse(body)).toMatchObject({ content: "Pergunta sintética" });
    expect(this.withCredentials).toBe(true);
    expect(this.headers.get("Accept")).toBe("text/event-stream");
    this.started.resolve();
  }

  progress(text: string) {
    this.readyState = 3;
    this.responseText += text;
    this.dispatchEvent(new Event("progress"));
  }

  abort() {
    this.aborted = true;
    this.dispatchEvent(new Event("abort"));
  }
}

test.each(["cancel", "session loss"] as const)(
  "Android Assistant ignores late SSE chunks after %s",
  async (interruption) => {
    const xhr = new NativeXhr();
    const fixture = await createAndroidFixture(undefined, () => xhr);
    const { api, hub } = fixture;
    const access = watchWorkspaceAccess(hub, () => {});
    const controller = new AbortController();
    try {
      await fixture.login();
      const thread = await hub.request("/api/assistant/threads", assistantThreadSchema, {
        method: "POST",
        body: { title: "Conversa sintética" },
      });
      const deltas: string[] = [];
      const stream = hub.streamAssistantMessage(
        thread.id,
        { content: "Pergunta sintética" },
        {
          signal: controller.signal,
          onDelta: (delta) => deltas.push(delta),
        },
      );
      const result = stream.then(
        () => undefined,
        (error: unknown) => error,
      );
      await Promise.race([
        xhr.started.promise,
        result.then((error) => {
          throw error ?? new Error("SSE completed before receiving any chunks");
        }),
      ]);
      xhr.progress('event: delta\r\ndata: {"delta":"Revi');
      xhr.progress('são"}\r\n\r\n');
      expect(deltas).toEqual(["Revisão"]);
      if (interruption === "cancel") {
        controller.abort();
      } else {
        expect(
          (await api.send("/api/auth/lock-session", "POST", undefined, fixture.cookie())).ok,
        ).toBe(true);
        await expect(hub.request("/api/patients", Schema.Unknown)).rejects.toThrow();
      }
      expect(await result).toBeInstanceOf(Error);
      expect(xhr.aborted).toBe(true);
      xhr.progress('event: delta\ndata: {"delta":"stale"}\n\n');
      expect(deltas).toEqual(["Revisão"]);
    } finally {
      controller.abort();
      access.dispose();
      await fixture.close();
    }
  },
  20_000,
);

test("Android selected reports stay in review until approval and scanned library PDFs use local OCR", async () => {
  const ocr = createOcrSidecarFixture();
  const fixture = await createAndroidFixture({ localAi: ocr.localAi });
  const { api, hub } = fixture;
  const oldPicker = patientFilePicker.choose;
  try {
    await fixture.login();
    const patient = await api.patient();
    const signal = new AbortController().signal;
    const upload = ocrTestUpload("Coleta: 15/02/2024\nCreatinina: 3,20");
    const content = {
      sizeBytes: Buffer.from(upload.contentBase64, "base64").length,
      contentBase64: upload.contentBase64,
    };
    patientFilePicker.choose = async () => ({
      ...content,
      fileName: "resultado.png",
      mimeType: upload.mediaType,
    });
    const file = await chooseLabReport(hub);
    if (!file) throw new Error("Expected the synthetic SAF selection");
    const proposal = await hub.clinical.extractLabs(patient.id, file, signal);
    const rows = reviewRows(proposal);
    expect(labApproval(rows, proposal)).toBeNull();
    expect(await hub.clinical.listPatientLabs(patient.id)).toEqual([]);
    const reviewed = labApproval(
      rows.map((row) => ({ ...row, included: true, unit: "mg/dL" })),
      proposal,
    );
    if (!reviewed) throw new Error("Expected a complete review after supplying the missing unit");
    await hub.clinical.approveExtractedLabs(patient.id, proposal.proposalId, reviewed);
    expect(await hub.clinical.listPatientLabs(patient.id)).toMatchObject([
      { value: 3.2, unit: "mg/dL", measuredAt: "2024-02-15", revision: 1 },
    ]);

    patientFilePicker.choose = async () => ({
      ...content,
      fileName: "fonte.pdf",
      mimeType: "application/pdf",
    });
    const scan = await chooseKnowledgeFile(hub);
    if (!scan || !("contentBase64" in scan)) throw new Error("Expected a scanned PDF");
    const recognized = await hub.clinical.extractOcr(
      {
        mediaType: scan.mimeType,
        contentBase64: scan.contentBase64,
      },
      signal,
    );
    expect(recognized.pages[0].blocks).toContain("Creatinina: 3,20");
  } finally {
    patientFilePicker.choose = oldPicker;
    try {
      await fixture.close();
    } finally {
      ocr.close();
    }
  }
});

test("Android hub submits the chosen clinic instant and must review live schedule conflicts", async () => {
  const fixture = await createAndroidFixture();
  const { api, hub } = fixture;
  try {
    await fixture.login();
    const patient = await api.patient();
    const data = {
      patientId: patient.id,
      patientName: patient.fullName,
      startsAt: parseClinicDateTime("2030-05-07T09:15")!.toISOString(),
      durationMinutes: 30,
      reason: "Consulta sintética",
      notes: "",
    };
    const first = await hub.agenda.createAppointment({ ...data, requestId: hub.newRequestId() });
    await expect(
      hub.agenda.createAppointment({ ...data, requestId: hub.newRequestId() }),
    ).rejects.toThrow("Conflito de agenda");
    const warnings = await hub.request(
      "/api/schedule/conflicts",
      Schema.Array(scheduleConflictSchema),
      {
        method: "POST",
        body: data,
      },
    );
    expect(warnings).toHaveLength(1);
    const reviewed = await hub.agenda.createAppointment({
      ...data,
      requestId: hub.newRequestId(),
      conflictReview: {
        reviewKey: warnings[0]!.reviewKey!,
        reason: "Encaixe sintético pelo Android",
      },
    });
    expect(reviewed.appointment.id).not.toBe(first.appointment.id);
    expect(reviewed.appointment.startsAt).toBe("2030-05-07T12:15:00.000Z");
    const { appointments } = await hub.agenda.listAppointments(calendarDayWindow("2030-05-07"));
    expect(appointments.map(({ id }) => id)).toEqual(
      expect.arrayContaining([first.appointment.id, reviewed.appointment.id]),
    );
  } finally {
    await fixture.close();
  }
}, 25_000);

test("Android manual lab preserves censored and zero values over the native hub", async () => {
  const fixture = await createAndroidFixture();
  try {
    await fixture.login();
    const { api, hub } = fixture;
    const patient = await api.patient();
    const original = await hub.clinical.createLabResult(patient.id, {
      requestId: hub.newRequestId(),
      consultationId: null,
      analyte: "RNI",
      value: { kind: "censored", operator: "≤", threshold: 0.9 },
      unit: null,
      measuredAt: "2025-02-13",
    });
    expect(original).toMatchObject({
      analyte: "inr",
      unit: null,
      measuredAt: "2025-02-13",
      value: { kind: "censored", operator: "≤", threshold: 0.9 },
    });
    if (!original.sourceHead) throw new Error("Missing source revision");
    const corrected = await hub.clinical.correctLabResult(patient.id, original.id, {
      requestId: hub.newRequestId(),
      expectedRevision: original.revision,
      expectedSourceHead: original.sourceHead,
      value: 0,
      reason: "Conferido no laudo sintético",
    });
    expect(corrected).toMatchObject({
      value: 0,
      unit: null,
      measuredAt: "2025-02-13",
      revision: 2,
    });
    expect(corrected.sourceHead).not.toBe(original.sourceHead);
    expect(await hub.clinical.listPatientLabs(patient.id)).toEqual([corrected]);
  } finally {
    await fixture.close();
  }
}, 20000);

test("Android reviews sourced claims at the hub, inserts the clinician's edit once and attributes only an explicit save", async () => {
  const sections = [
    {
      section: "História",
      content: "Paciente refere tosse seca.",
      citations: [{ turnIndex: 0, excerpt: "Paciente refere tosse seca." }],
    },
    {
      section: "História",
      content: "Apresenta febre.",
      citations: [{ turnIndex: 0, excerpt: "Nega febre." }],
    },
  ];
  const fixture = await createAndroidFixture({
    models: {
      models: {
        scribe: new MockLanguageModelV4({
          doGenerate: async () => ({
            content: [{ type: "text", text: JSON.stringify({ sections }) }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 6, text: 6, reasoning: undefined },
            },
            warnings: [],
          }),
        }),
      },
    },
  });
  const { hub, api } = fixture;
  let client: ReturnType<typeof createEncounterRealtimeClient> | undefined;
  try {
    await fixture.login();
    const patient = await api.patient();
    const { consultation } = await hub.consultations.startConsultation({
      patientId: patient.id,
      aiPreference: "informed",
      appointmentId: null,
    });
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (l) =>
        l.withVault((v) =>
          Effect.sync(() => {
            const actor = readVaultSession(v, new Headers({ Cookie: fixture.cookie() }))!.user;
            v.append(
              prepareTranscriptFinal(
                { id: actor.id, name: actor.name, role: actor.role },
                {
                  factType: "transcript_final",
                  turnId: crypto.randomUUID(),
                  streamId: crypto.randomUUID(),
                  patientId: patient.id,
                  encounterId: consultation.id,
                  sequence: 0,
                  text: "Paciente refere tosse seca. Nega febre.",
                  speaker: "patient",
                  startedAtMs: 0,
                  endedAtMs: 1500,
                  diarizationReconciled: false,
                  recordedAt: new Date().toISOString(),
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }),
        ),
      ),
    );
    client = createEncounterRealtimeClient({
      baseUrl: hub.origin,
      encounterId: consultation.id,
      deviceKind: "mobile",
      http: hub.http,
      createWebSocket: fixture.openSocket,
    });
    const mobile = client;
    mobile.connect();
    await eventually(() => expect(mobile.getConnectionState()).toBe("connected"));
    const draft = await hub.clinical.proposeScribe(consultation.id);
    const supported = draft.grounding?.claims.find(
      (c) => c.text === "Paciente refere tosse seca." && c.status === "supported",
    );
    const held = draft.grounding?.claims.find(
      (c) => c.text === "Apresenta febre." && c.status === "held",
    );
    if (!supported || !held)
      throw new Error("Expected a sourced and a held claim: " + JSON.stringify(draft.grounding));
    const scope = {
      epoch: hub.http.accessEpoch()!,
      choiceAt: consultation.aiPreferenceRecordedAt ?? null,
    };
    const review = createScribeClaimReview(draft);
    review.choose(held.id, { claimId: held.id, action: "accept" });
    expect(review.getSnapshot()).toEqual({ kind: "choose", choices: [] });
    review.choose(held.id, { claimId: held.id, action: "reject" });
    review.choose(supported.id, {
      claimId: supported.id,
      action: "edit",
      text: "Tosse seca referida na consulta.",
    });
    let command: ScribeDecisionInput | undefined;
    await review.submit({
      newId: hub.newRequestId,
      destination: {
        current: () => mobile.getConnectionState() === "connected",
        insert: (r) => insertScribeDecision(mobile.doc, draft, r, {}, scope),
      },
      authorize: async () =>
        matchesConsultationAiGrant(
          (await hub.consultations.getConsultation(consultation.id)).consultation,
          draft.aiChoiceAt,
        ),
      decide: (c) => {
        command = c;
        return hub.clinical.decideScribe(consultation.id, c);
      },
    });
    expect(review.getSnapshot()).toMatchObject({
      kind: "receipt",
      message: "Texto inserido no rascunho desta consulta.",
      receipt: { status: "draft_only" },
    });
    const local = noteText(mobile.doc.getXmlFragment("default"));
    expect(local).toContain("Tosse seca referida na consulta.");
    expect(local).not.toContain("Apresenta febre.");
    if (!command) throw new Error("Missing review request");
    const replay = await hub.clinical.decideScribe(consultation.id, command);
    expect(replay).toMatchObject({
      replayed: true,
      insertions: [],
      receipt: { status: "draft_only" },
    });
    expect(
      (await hub.consultations.getConsultation(consultation.id)).consultation.renderedHtml,
    ).not.toContain("Tosse seca referida na consulta.");
    await eventually(async () => {
      await saveReviewedEncounter(
        hub,
        mobile,
        consultation,
        encounterForm(consultation),
        false,
        () => {},
        null,
      );
    });
    expect(
      (await hub.consultations.getConsultation(consultation.id)).consultation.renderedHtml,
    ).toContain("Tosse seca referida na consulta.");
    expect((await hub.clinical.scribeReceipts(consultation.id)).receipts).toMatchObject([
      {
        id: replay.receipt.id,
        status: "recorded",
        recordedRevision: { revisionId: expect.any(String) },
      },
    ]);
  } finally {
    client?.dispose();
    await fixture.close();
  }
}, 30_000);

test("Android recovers untainted draft_only receipts after navigation, reports withheld receipts, and blocks cross-clinician retyped attribution", async () => {
  const { EncounterCollaboration } =
    await import("../../../packages/server-runtime/src/services/encounter-collaboration");
  const { NativeClinicalService } =
    await import("../../../packages/server-runtime/src/services/native-clinical");
  const phrase = "Paciente refere tosse seca.";
  const sections = [
    {
      section: "História",
      content: phrase,
      citations: [{ turnIndex: 0, excerpt: phrase }],
    },
  ];
  const fixture = await createAndroidFixture({
    models: {
      models: {
        scribe: new MockLanguageModelV4({
          doGenerate: async () => ({
            content: [{ type: "text", text: JSON.stringify({ sections }) }],
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
              outputTokens: { total: 6, text: 6, reasoning: undefined },
            },
            warnings: [],
          }),
        }),
      },
    },
  });
  const { hub, api } = fixture;
  const cleanup: (() => void)[] = [];
  const connectClient = (encounterId: string) => {
    const client = createEncounterRealtimeClient({
      baseUrl: hub.origin,
      encounterId,
      deviceKind: "mobile",
      http: hub.http,
      createWebSocket: fixture.openSocket,
    });
    cleanup.push(client.dispose);
    client.connect();
    return client;
  };
  const startEncounter = async (patientId: string) => {
    const { consultation } = await hub.consultations.startConsultation({
      patientId,
      aiPreference: "informed",
      appointmentId: null,
    });
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (l) =>
        l.withVault((v) =>
          Effect.sync(() => {
            const actor = readVaultSession(v, new Headers({ Cookie: fixture.cookie() }))!.user;
            v.append(
              prepareTranscriptFinal(
                { id: actor.id, name: actor.name, role: actor.role },
                {
                  factType: "transcript_final",
                  turnId: crypto.randomUUID(),
                  streamId: crypto.randomUUID(),
                  patientId,
                  encounterId: consultation.id,
                  sequence: 0,
                  text: phrase,
                  speaker: "patient",
                  startedAtMs: 0,
                  endedAtMs: 1500,
                  diarizationReconciled: false,
                  recordedAt: new Date().toISOString(),
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }),
        ),
      ),
    );
    return consultation;
  };
  const insertAccepted = async (
    patientId: string,
    client: ReturnType<typeof connectClient>,
    consultation: Awaited<ReturnType<typeof startEncounter>>,
  ) => {
    await eventually(() => expect(client.getConnectionState()).toBe("connected"));
    const draft = await hub.clinical.proposeScribe(consultation.id);
    const claim = draft.grounding?.claims.find((c) => c.status === "supported");
    if (!claim) throw new Error(`Expected supported claim for ${patientId}`);
    const decision = await hub.clinical.decideScribe(consultation.id, {
      requestId: hub.newRequestId(),
      proposalId: draft.proposalId,
      decisions: [{ claimId: claim.id, action: "accept" }],
    });
    expect(decision.insertions).toHaveLength(1);
    const scope = {
      epoch: hub.http.accessEpoch()!,
      choiceAt: consultation.aiPreferenceRecordedAt ?? null,
    };
    expect(insertScribeDecision(client.doc, draft, decision, {}, scope)).toBe(true);
    await Bun.sleep(100);
    return { claim, decision };
  };
  try {
    await fixture.login();
    const patient1 = await api.patient();
    const patient2 = (
      await hub.patients.createPatient({
        ...scenario.patient,
        fullName: "Paciente Dois Sintético",
        documentId: "11144477735",
      })
    ).patient;
    const patient3 = (
      await hub.patients.createPatient({
        ...scenario.patient,
        fullName: "Paciente Três Sintético",
        documentId: "39053344705",
      })
    ).patient;

    // (a) Navigate away and return before saving -> recovered draft_only receipt records cleanly.
    const consultation1 = await startEncounter(patient1.id);
    const firstDoc = connectClient(consultation1.id);
    const { decision: d1 } = await insertAccepted(patient1.id, firstDoc, consultation1);
    firstDoc.dispose();

    const reopened = connectClient(consultation1.id);
    await eventually(() => {
      expect(reopened.getConnectionState()).toBe("connected");
      expect(noteText(reopened.doc.getXmlFragment("default"))).toContain(phrase);
    });
    const recoveredResult = await saveReviewedEncounter(
      hub,
      reopened,
      consultation1,
      encounterForm(consultation1),
      false,
      () => {},
      null,
    );
    expect(recoveredResult.withheldReceiptIds).toEqual([]);
    expect((await hub.clinical.scribeReceipts(consultation1.id)).receipts).toMatchObject([
      { id: d1.receipt.id, status: "recorded" },
    ]);

    // (b) When clinical source changes after insertion, Android save preserves the note and reports withheld receipt.
    const consultation2 = await startEncounter(patient2.id);
    const client2 = connectClient(consultation2.id);
    const { decision: d2 } = await insertAccepted(patient2.id, client2, consultation2);
    await hub.clinical.createLabResult(patient2.id, {
      requestId: hub.newRequestId(),
      consultationId: consultation2.id,
      analyte: "creatinine",
      value: 1.4,
      unit: "mg/dL",
      measuredAt: "2026-01-02",
    });
    const withheldResult = await saveReviewedEncounter(
      hub,
      client2,
      consultation2,
      encounterForm(consultation2),
      false,
      () => {},
      null,
    );
    expect(withheldResult.withheldReceiptIds).toEqual([d2.receipt.id]);
    expect((await hub.clinical.scribeReceipts(consultation2.id)).receipts).toMatchObject([
      { id: d2.receipt.id, status: "draft_only" },
    ]);

    // (c) Blocker B: clinician 2 deletes & retypes accepted phrase before clinician 1 saves -> no ScribeDecisionRecorded.v1 or export attribution.
    const consultation3 = await startEncounter(patient3.id);
    const client3 = connectClient(consultation3.id);
    const { claim: claim3, decision: d3 } = await insertAccepted(
      patient3.id,
      client3,
      consultation3,
    );
    const { createLocalUser } =
      await import("../../../packages/server-runtime/src/auth/local-auth");
    const actor2 = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (l) =>
        l.withVault((v) =>
          Effect.gen(function* () {
            const admin = readVaultSession(v, new Headers({ Cookie: fixture.cookie() }))!.user;
            const created = yield* Effect.promise(() =>
              createLocalUser(
                v,
                { id: admin.id, name: admin.name, role: admin.role },
                {
                  name: "Dr. Dois",
                  email: "dois@example.invalid",
                  password: "synthetic-password-2",
                  role: "clinician",
                },
              ),
            );
            return { id: created.id, name: created.name, role: created.role };
          }),
        ),
      ),
    );
    const clinician2Doc = new Doc();
    try {
      await api.runtime.runPromise(
        Effect.gen(function* () {
          const collab = yield* EncounterCollaboration;
          const scope3 = yield* collab.check(actor2, consultation3.id, true);
          const room2 = yield* collab.joinRoom(actor2, scope3, {
            clientId: clinician2Doc.clientID,
            deviceKind: "desktop",
            send: () => {},
          });
          try {
            const frag = clinician2Doc.getXmlFragment("default");
            applyUpdate(clinician2Doc, room2.diff.payload);
            const rewriteVector = encodeStateVector(clinician2Doc);
            frag.delete(1, 1);
            const replacement = new XmlElement("paragraph");
            replacement.setAttribute("scribeDecisionId", d3.receipt.id);
            replacement.setAttribute("scribeClaimId", claim3.id);
            const replacementText = new XmlText();
            replacementText.insert(0, phrase);
            replacement.insert(0, [replacementText]);
            frag.insert(1, [replacement]);
            yield* room2.applyUpdate(encodeStateAsUpdate(clinician2Doc, rewriteVector));
          } finally {
            yield* room2.disconnect();
          }
        }),
      );
    } finally {
      clinician2Doc.destroy();
    }
    await Bun.sleep(100);
    const retypedCommit = await hub.clinical.commitYjsSnapshot(consultation3.id, {
      expectedUpdatedAt: consultation3.updatedAt,
      scribeReceiptIds: [d3.receipt.id],
    });
    expect(retypedCommit.recordedScribeReceiptIds).toEqual([]);
    expect((await hub.clinical.scribeReceipts(consultation3.id)).receipts).toMatchObject([
      { id: d3.receipt.id, status: "draft_only" },
    ]);
    const exported = await api.runtime.runPromise(
      Effect.flatMap(NativeClinicalService, (clinical) =>
        clinical.perform(actor2, (repo) =>
          repo.chart(patient3.id, "Verificação sintética de autoria."),
        ),
      ),
    );
    expect(exported.recordedScribeUses).toEqual([]);
  } finally {
    for (const dispose of cleanup) dispose();
    await fixture.close();
  }
}, 30_000);
