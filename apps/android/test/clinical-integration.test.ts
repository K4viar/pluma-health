import { createScribeClaimReview, insertScribeDecision } from "@pluma/client-runtime/scribe-review";
import { matchesConsultationAiGrant } from "@pluma/contracts/consultation";
import { VaultLifecycleService } from "../../../packages/server-runtime/src/services/vault-lifecycle";
import {
  createLocalUser,
  readVaultSession,
} from "../../../packages/server-runtime/src/auth/local-auth";
import { prepareTranscriptFinal } from "../../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../../packages/projections/src/system-audit";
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
import { EncounterCollaboration } from "../../../packages/server-runtime/src/services/encounter-collaboration";
import { chartExportSchema } from "@pluma/contracts/chart-export";
import {
  encounterForm,
  reconcileEncounter,
  saveReviewedEncounter,
} from "../src/screens/patients/encounter-note";
import {
  createEncounterRealtimeClient,
  summarizeEncounterPeers,
  type RoomPresence,
} from "@pluma/client-runtime/realtime";
import { DateTimeString } from "@pluma/contracts/schema";
import { PrescriptionSafetyBlockedError } from "@pluma/client-runtime/rpc";
import {
  appendNoteBlock,
  convertNoteAiFieldsToText,
  noteText,
} from "../src/screens/patients/note-edit";
import { rxReviewAvailability } from "../src/screens/patients/rx-review";
import { createAndroidFixture, eventually } from "./hub-fixture";
import { patientFilePicker } from "./native-modules";

const { chooseLabReport } = await import("../src/patient-files");

function modelOutput(reply: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(reply) }],
    finishReason: { unified: "stop" as const, raw: "stop" },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
      outputTokens: { total: 10, text: 10, reasoning: undefined },
    },
    warnings: [],
  };
}

function modelReplies(first: unknown, ...other: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: other.length ? [first, ...other].map(modelOutput) : modelOutput(first),
  });
}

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
      aiPreference: "informed",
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

    function connect(
      deviceKind: "mobile" | "desktop",
      clientRole: "workspace" | "microphone",
      onSocket?: (socket: WebSocket) => void,
    ) {
      const client = createEncounterRealtimeClient({
        baseUrl: hub.origin,
        encounterId: consultation.id,
        deviceKind,
        clientRole,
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
    const mobile = connect("mobile", "workspace", (socket) => {
      mobileSocket = socket;
    });
    const focused = await hub.clinical.setActiveEncounter({
      encounterId: consultation.id,
      deviceKind: "desktop",
      clientId: "desktop-test",
    });
    expect(focused.focused).toMatchObject({
      encounterId: consultation.id,
      patientName: patient.fullName,
    });
    const peer = connect("desktop", "workspace");
    const mic = connect("mobile", "microphone");
    const peers = new Map<number, RoomPresence>();
    cleanup.add(peer.onPresence((presence) => peers.set(presence.clientId, presence)));
    const commands: string[] = [];
    cleanup.add(mic.onMicCommand((command) => commands.push(command.action)));
    const summary = () => summarizeEncounterPeers([...peers.values()], peer.doc.clientID);
    await eventually(() => {
      expect(peer.getConnectionState()).toBe("connected");
      expect(mic.getConnectionState()).toBe("connected");
      expect(summary().remoteMicrophones).toHaveLength(1);
    });
    peer.sendMicCommand("start", mic.doc.clientID);
    await eventually(() => expect(commands).toEqual(["start"]));
    const startedAt = DateTimeString.make(new Date().toISOString());
    mic.updatePresence({
      isRecordingAudio: true,
      recordingPhase: "recording",
      recordingStartedAt: startedAt,
    });
    await eventually(() => {
      expect(summary().canStopRemote).toBe(true);
      expect(summary().remoteRecorder?.recordingStartedAt).toBe(startedAt);
    });
    peer.sendMicCommand("stop", mic.doc.clientID);
    await eventually(() => expect(commands).toEqual(["start", "stop"]));
    mic.dispose();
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
    expect(
      (
        await hub.clinical.clearActiveEncounter({
          encounterId: consultation.id,
          clientId: "desktop-test",
        })
      ).focused,
    ).toBeNull();
  } finally {
    for (const dispose of cleanup) dispose();
    await fixture.close();
  }
}, 20_000);

test("Android cannot issue a prescription that the real hub blocks for an allergy", async () => {
  const fixture = await createAndroidFixture({
    models: {
      models: {
        rx_selector: modelReplies(
          { ids: ["outpatient:pneumologia"] },
          { ids: ["pneumonia-comunitaria"] },
        ),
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
    await hub.records.createPatientSafetyEntry({
      category: "allergy",
      label: "amoxicilina",
      details: "Reação alérgica sintética",
      status: "active",
      patientId: patient.id,
    });

    const [proposal] = await hub.clinical.proposeRx(consultation.id);
    if (!proposal) throw new Error("Expected a deterministic prescription proposal");
    expect(proposal.blocked).toBe(true);
    expect(proposal.alerts).toContainEqual(
      expect.objectContaining({ code: "allergy", severity: "blocking" }),
    );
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
  } finally {
    await fixture.close();
  }
}, 20_000);

test("Android reviews and approves only the applicable CAM-ICU inputs against the native hub", async () => {
  const fixture = await createAndroidFixture({
    models: { models: { score_extractor: modelReplies({ fields: [] }) } },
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

test("Android selected reports stay in review until explicit approval", async () => {
  const ocr = createOcrSidecarFixture();
  let fixture: Awaited<ReturnType<typeof createAndroidFixture>> | undefined;
  const oldPicker = patientFilePicker.choose;
  try {
    fixture = await createAndroidFixture({ localAi: ocr.localAi });
    const { api, hub } = fixture;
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
  } finally {
    patientFilePicker.choose = oldPicker;
    try {
      await fixture?.close();
    } finally {
      ocr.close();
    }
  }
});

test("Android records Scribe attribution only on explicit save of the original reviewed text", async () => {
  const phrase = "Paciente refere tosse seca.";
  const heldText = "Apresenta febre.";
  const edited = "Tosse seca referida na consulta.";
  const fixture = await createAndroidFixture({
    models: {
      models: {
        scribe: modelReplies({
          sections: [
            {
              section: "História",
              content: phrase,
              citations: [{ turnIndex: 0, excerpt: phrase }],
            },
            {
              section: "História",
              content: heldText,
              citations: [{ turnIndex: 0, excerpt: "Nega febre." }],
            },
          ],
        }),
      },
    },
  });
  const { api, hub } = fixture;
  const clients = new Set<ReturnType<typeof createEncounterRealtimeClient>>();
  const connect = (encounterId: string) => {
    const client = createEncounterRealtimeClient({
      baseUrl: hub.origin,
      encounterId,
      deviceKind: "mobile",
      http: hub.http,
      createWebSocket: fixture.openSocket,
    });
    clients.add(client);
    client.connect();
    return client;
  };
  try {
    await fixture.login();
    for (const [documentId, outcome] of [
      ["93541134780", "recorded"],
      ["52998224725", "source changed"],
      ["11144477735", "retyped by peer"],
    ] as const) {
      const patient = await api.patient(documentId);
      const { consultation } = await hub.consultations.startConsultation({
        patientId: patient.id,
        aiPreference: "informed",
        appointmentId: null,
      });
      await api.runtime.runPromise(
        Effect.flatMap(VaultLifecycleService, (life) =>
          life.withVault((vault) =>
            Effect.sync(() => {
              const actor = readVaultSession(
                vault,
                new Headers({ Cookie: fixture.cookie() }),
              )!.user;
              vault.append(
                prepareTranscriptFinal(
                  { id: actor.id, name: actor.name, role: actor.role },
                  {
                    factType: "transcript_final",
                    turnId: crypto.randomUUID(),
                    streamId: crypto.randomUUID(),
                    patientId: patient.id,
                    encounterId: consultation.id,
                    sequence: 0,
                    text: phrase + " Nega febre.",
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
      const original = connect(consultation.id);
      await eventually(() => expect(original.getConnectionState()).toBe("connected"));
      const draft = await hub.clinical.proposeScribe(consultation.id);
      const supported = draft.grounding?.claims.find(
        (c) => c.text === phrase && c.status === "supported",
      );
      const held = draft.grounding?.claims.find((c) => c.text === heldText && c.status === "held");
      if (!supported || !held) throw new Error("Expected a supported claim and a held claim");
      const review = createScribeClaimReview(draft);
      review.choose(held.id, { claimId: held.id, action: "accept" });
      expect(review.getSnapshot()).toEqual({ kind: "choose", choices: [] });
      review.choose(held.id, { claimId: held.id, action: "reject" });
      review.choose(supported.id, { claimId: supported.id, action: "edit", text: edited });
      const scope = {
        epoch: hub.http.accessEpoch()!,
        choiceAt: consultation.aiPreferenceRecordedAt ?? null,
      };
      await review.submit({
        newId: hub.newRequestId,
        destination: {
          current: () => original.getConnectionState() === "connected",
          insert: (receipt) => insertScribeDecision(original.doc, draft, receipt, {}, scope),
        },
        authorize: async () =>
          matchesConsultationAiGrant(
            (await hub.consultations.getConsultation(consultation.id)).consultation,
            draft.aiChoiceAt,
          ),
        decide: (command) => hub.clinical.decideScribe(consultation.id, command),
      });
      expect(review.getSnapshot()).toMatchObject({
        kind: "receipt",
        receipt: { status: "draft_only" },
      });
      const [receipt] = (await hub.clinical.scribeReceipts(consultation.id)).receipts;
      if (!receipt) throw new Error("Missing decision receipt");
      expect(receipt.status).toBe("draft_only");
      expect(
        (await hub.consultations.getConsultation(consultation.id)).consultation.renderedHtml,
      ).not.toContain(edited);

      const reopened = connect(consultation.id);
      const fragment = reopened.doc.getXmlFragment("default");
      await eventually(() => expect(noteText(fragment)).toContain(edited));
      original.dispose();
      expect(noteText(fragment)).not.toContain(heldText);

      if (outcome === "source changed") {
        await hub.clinical.createLabResult(patient.id, {
          requestId: hub.newRequestId(),
          consultationId: consultation.id,
          analyte: "creatinine",
          value: 1.4,
          unit: "mg/dL",
          measuredAt: "2026-01-02",
        });
      }
      if (outcome === "retyped by peer") {
        const originalNode = fragment
          .toArray()
          .find(
            (node) =>
              node instanceof XmlElement && node.getAttribute("scribeDecisionId") === receipt.id,
          );
        expect(originalNode).toBeDefined();
        const peerDoc = new Doc();
        try {
          await api.runtime.runPromise(
            Effect.gen(function* () {
              const life = yield* VaultLifecycleService;
              const clinician = yield* life.withVault((vault) =>
                Effect.promise(() => {
                  const { id, name, role } = readVaultSession(
                    vault,
                    new Headers({ Cookie: fixture.cookie() }),
                  )!.user;
                  return createLocalUser(
                    vault,
                    { id, name, role },
                    {
                      name: "Dr. Dois",
                      email: "dois@example.invalid",
                      password: "synthetic-password-2",
                      role: "clinician",
                    },
                  );
                }),
              );
              const peer = { id: clinician.id, name: clinician.name, role: clinician.role };
              const collaboration = yield* EncounterCollaboration;
              const peerScope = yield* collaboration.check(peer, consultation.id, true);
              const room = yield* collaboration.joinRoom(peer, peerScope, {
                clientId: peerDoc.clientID,
                deviceKind: "desktop",
                send: () => {},
              });
              try {
                applyUpdate(peerDoc, room.diff.payload);
                const peerNote = peerDoc.getXmlFragment("default");
                const index = peerNote
                  .toArray()
                  .findIndex(
                    (node) =>
                      node instanceof XmlElement &&
                      node.getAttribute("scribeDecisionId") === receipt.id,
                  );
                expect(index).toBeGreaterThanOrEqual(0);
                const vector = encodeStateVector(peerDoc);
                const replacement = new XmlElement("paragraph");
                replacement.setAttribute("scribeDecisionId", receipt.id);
                replacement.setAttribute("scribeClaimId", supported.id);
                const text = new XmlText();
                text.insert(0, edited);
                replacement.insert(0, [text]);
                peerNote.delete(index, 1);
                peerNote.insert(index, [replacement]);
                yield* room.applyUpdate(encodeStateAsUpdate(peerDoc, vector));
              } finally {
                yield* room.disconnect();
              }
            }),
          );
          await eventually(() => expect(fragment.toArray()).not.toContain(originalNode));
        } finally {
          peerDoc.destroy();
        }
      }
      if (outcome === "retyped by peer") {
        const commit = await hub.clinical.commitYjsSnapshot(consultation.id, {
          expectedUpdatedAt: consultation.updatedAt,
          scribeReceiptIds: [receipt.id],
        });
        expect(commit.recordedScribeReceiptIds).toEqual([]);
        const exported = await hub.request(
          "/api/exports/patients/" + patient.id + "/chart",
          chartExportSchema,
          {
            method: "POST",
            body: {
              confirmation: "EXPORTAR PRONTUARIO SEM CRIPTOGRAFIA",
              purpose: "Verificação sintética.",
            },
          },
        );
        expect(exported.recordedScribeUses).toEqual([]);
      } else {
        const saved = await saveReviewedEncounter(
          hub,
          reopened,
          consultation,
          encounterForm(consultation),
          false,
          () => {},
          null,
        );
        expect(saved.withheldReceiptIds).toEqual(outcome === "recorded" ? [] : [receipt.id]);
      }
      expect(
        (await hub.consultations.getConsultation(consultation.id)).consultation.renderedHtml,
      ).toContain(edited);
      expect((await hub.clinical.scribeReceipts(consultation.id)).receipts).toMatchObject([
        { id: receipt.id, status: outcome === "recorded" ? "recorded" : "draft_only" },
      ]);
      reopened.dispose();
    }
  } finally {
    for (const client of clients) client.dispose();
    await fixture.close();
  }
}, 30_000);
