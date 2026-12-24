import { afterEach, expect, spyOn, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Stream, Schema } from "effect";
import {
  createClinicalHttpClient,
  createEncounterRealtimeClient,
  createPcmAudioStreamSender,
  initialTranscriptFeed,
  makeClientRuntime,
  makeEncounterState,
  PrescriptionSafetyBlockedError,
  updateTranscriptFeed,
  type ClientHttpOptions,
  type EncounterRealtimeClient,
  type EncounterRealtimeOptions,
} from "../src";
import { ScribeDraftProposal } from "@pluma/contracts/ai/scribe";
import {
  matchesConsultationAiGrant,
  consultationOutputSchema,
} from "@pluma/contracts/consultation";
import { TransportError } from "@pluma/contracts/errors";
import { LiveTranscriptEvent, TranscriptFinal } from "@pluma/contracts/realtime/audio-stream";
import { VaultLifecycleService } from "../../server-runtime/src/services/vault-lifecycle";
import { NativeJobsService } from "../../server-runtime/src/services/native-jobs";
import { NativeActorSchema } from "@pluma/contracts/native-patient";
import { plainNoteField } from "@pluma/realtime-sync/browser";
import * as Y from "yjs";
import { createNativeHttpFixture } from "../../../apps/server/bun-test/native-http-helpers";

const resources: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const close of resources.splice(0).toReversed()) await close();
});
const provider = {
  kind: "local",
  baseUrl: "http://127.0.0.1:8123/v1",
  model: "synthetic",
} as const;

test("keeps overlapping speakers visible through revisions and independent consolidation", () => {
  const base = {
    streamId: "consulta-sintética",
    encounterId: "consulta",
    patientId: "paciente",
    speaker: "unknown",
    startedAtMs: 0,
    sequence: 0,
  };
  const first = {
    ...base,
    kind: "interim",
    segment: { id: "trecho-a", speakerId: "1", revision: 1 },
    text: "Comecei",
    updatedAtMs: 1000,
  };
  const second = {
    ...first,
    segment: { id: "trecho-b", speakerId: "2", revision: 1 },
    text: "Qual remédio?",
    startedAtMs: 500,
  };
  const updated = { ...first, segment: { ...first.segment, revision: 2 }, text: "Comecei ontem." };
  let feed = initialTranscriptFeed;
  const ingest = (event: unknown) => {
    feed = updateTranscriptFeed(feed, Schema.decodeUnknownSync(LiveTranscriptEvent)(event));
  };
  for (const event of [first, second, updated, first]) ingest(event);
  expect(Object.values(feed.interims).map(({ text }) => text)).toEqual([
    "Comecei ontem.",
    "Qual remédio?",
  ]);
  const final = {
    ...base,
    kind: "final",
    segment: { ...updated.segment, revision: 3 },
    turnId: "turno-a",
    text: updated.text,
    endedAtMs: 1300,
    diarizationReconciled: false,
    recordedAt: "2026-05-02T12:00:00Z",
  };
  for (const event of [final, first, final]) ingest(event);
  expect(Object.values(feed.finals)).toEqual([Schema.decodeUnknownSync(TranscriptFinal)(final)]);
  const { segment, ...turn } = final;
  const refined = {
    ...turn,
    kind: "refined",
    segmentId: segment.id,
    speakerId: segment.speakerId,
    revision: segment.revision + 1,
    text: "Começou ontem.",
    uncertainties: [],
  };
  for (const event of [refined, { ...refined, text: "Repetido" }, final, first]) ingest(event);
  expect(Object.values(feed.finals)).toHaveLength(1);
  expect(Object.values(feed.finals)[0]).toMatchObject({
    kind: "refined",
    turnId: final.turnId,
    text: "Começou ontem.",
    segment: { ...segment, revision: 4 },
    uncertainties: [],
  });
  expect(Object.values(feed.interims).map(({ text }) => text)).toEqual(["Qual remédio?"]);
});

async function eventually(assert: () => void) {
  const deadline = Date.now() + 4000;
  for (;;) {
    try {
      assert();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await Bun.sleep(10);
  }
}

async function setup(options?: Parameters<typeof createNativeHttpFixture>[0]) {
  const api = await createNativeHttpFixture(options);
  resources.push(api.close);
  const account = {
    name: "Clínica sintética",
    email: "client-runtime@example.invalid",
    password: "SYNTHETIC_CLIENT_RUNTIME_PASSWORD_a29",
    role: "clinician",
  };
  expect((await api.send("/api/users", "POST", account)).status).toBe(201);
  const login = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    { email: account.email, password: account.password },
    "",
  );
  expect(login.status).toBe(200);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const patient = await api.patient();
  const started = await api.send(
    "/api/consultations/start",
    "POST",
    { aiPreference: "informed", patientId: patient.id },
    cookie,
  );
  expect(started.status).toBe(201);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const fetchWithSession: NonNullable<ClientHttpOptions["fetch"]> = (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("Origin", api.origin);
    headers.set("Cookie", cookie);
    return fetch(input, { ...init, headers });
  };
  const http = createClinicalHttpClient(api.origin, { fetch: fetchWithSession });
  const openSocket: NonNullable<EncounterRealtimeOptions["createWebSocket"]> = (url, protocols) => {
    const optionsLocal: Bun.WebSocketOptions = {
      protocols,
      headers: {
        Origin: api.origin,
        ...(protocols.some((protocol) => protocol.startsWith("pluma-capture."))
          ? {}
          : { Cookie: cookie }),
      },
    };
    const socket: unknown = Reflect.construct(WebSocket, [url, optionsLocal]);
    if (!(socket instanceof WebSocket)) throw new Error("Expected Bun WebSocket");
    return socket;
  };
  const socketOptions = {
    baseUrl: api.origin,
    encounterId: consultation.id,
    createWebSocket: openSocket,
    http: { fetch: fetchWithSession },
    reconnectBaseMs: 100,
  };
  function client(overrides?: Partial<EncounterRealtimeOptions>): EncounterRealtimeClient {
    const connection = createEncounterRealtimeClient({ ...socketOptions, ...overrides });
    resources.push(connection.dispose);
    return connection;
  }
  return { api, patient, consultation, cookie, http, client, openSocket, socketOptions };
}

test("a previously offered scribe section cannot cross a changed choice or replace the manual note", async () => {
  const { api, consultation, patient, socketOptions, cookie } = await setup();
  const path = "/api/consultations/" + consultation.id;
  const { consultation: updated } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send(
        path,
        "PATCH",
        { expectedUpdatedAt: consultation.updatedAt, reasonForEncounter: "REVISÃO_SINTÉTICA" },
        cookie,
      )
    ).json(),
  );
  const draftPath = "/api/encounters/" + consultation.id + "/scribe/propose";
  const response = await api.send(draftPath, "POST", {}, cookie);
  expect(response.status).toBe(200);
  const proposal = Schema.decodeUnknownSync(ScribeDraftProposal)(await response.json());
  expect(proposal.aiChoiceAt).toBe(updated.aiPreferenceRecordedAt);
  expect(matchesConsultationAiGrant(updated, proposal.aiChoiceAt)).toBe(true);
  const runtime = makeClientRuntime();
  resources.push(() => runtime.dispose());
  const state = makeEncounterState({
    registry: runtime.atoms,
    patientId: patient.id,
    encounterId: updated.id,
  });
  resources.push(
    state.attach(
      { ...socketOptions, deviceKind: "desktop" },
      { isActive: () => true, subscribe: () => () => {} },
    ),
  );
  const epoch = updated.aiPreferenceRecordedAt ?? null;
  state.resetAiChoice(epoch);
  const event = { kind: "scribe", proposal } as const;
  state.receiveProposal(event, epoch);
  const previous = runtime.atoms.get(state.live);
  expect(previous.proposals[proposal.proposalId]).toEqual(event);
  const read = await api.send(
    path,
    "PATCH",
    { expectedUpdatedAt: updated.updatedAt, aiPreference: "declined" },
    cookie,
  );
  const { consultation: declined } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await read.json(),
  );
  expect(matchesConsultationAiGrant(declined, epoch)).toBe(false);
  const { consultation: restored } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send(
        path,
        "PATCH",
        { expectedUpdatedAt: declined.updatedAt, aiPreference: "informed" },
        cookie,
      )
    ).json(),
  );
  expect(matchesConsultationAiGrant(restored, epoch)).toBe(false);
  expect(matchesConsultationAiGrant(restored, undefined)).toBe(false);
  expect(matchesConsultationAiGrant(restored, restored.aiPreferenceRecordedAt)).toBe(true);
  state.resetAiChoice(restored.aiPreferenceRecordedAt ?? null);
  state.receiveProposal(event, epoch);
  state.receiveProposal(event);
  const current = runtime.atoms.get(state.live);
  expect(current.proposals).toEqual({});
  expect(current.client).toBe(previous.client);
  expect(restored.reasonForEncounter).toBe(updated.reasonForEncounter);
});

test("a full job queue acknowledges the saved recording and explains which follow-ups need attention", async () => {
  const { api, cookie, consultation, http, client } = await setup({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          frames.pipe(
            Stream.map(() => ({
              kind: "final" as const,
              text: "Fala sintética.",
              speaker: "unknown" as const,
              startedAtMs: 0,
              endedAtMs: 250,
            })),
          ),
      }),
    },
  });
  const session = await (await api.send("/api/session", "GET", undefined, cookie)).json();
  const actor = Schema.decodeUnknownSync(NativeActorSchema)(session.user);
  const capacity = Promise.withResolvers<void>();
  const occupied = Promise.withResolvers<void>();
  const runtime = makeClientRuntime();
  try {
    await api.runtime.runPromise(
      Effect.gen(function* () {
        const jobs = yield* NativeJobsService;
        const enqueue = () =>
          jobs.enqueue(actor, "encounter.proposals", crypto.randomUUID(), {}, () =>
            Effect.promise(async () => {
              occupied.resolve();
              await capacity.promise;
              return { type: "proposals" as const };
            }),
          );
        yield* enqueue();
        yield* Effect.promise(() => occupied.promise);
        yield* Effect.forEach(Array.from({ length: 8 }), enqueue);
      }),
    );
    const capture = runtime.makeVoiceCapture(client(), {
      openMicrophone: async ({ onFrame }) => ({
        start: () => onFrame(new Int16Array(4000)),
        stop: async () => {},
      }),
    });
    const checkRecording = async (scribe: boolean) => {
      await http.updateAiSettings({ stt: provider, ...(scribe && { scribe: provider }) });
      await capture.start();
      await capture.stop();
      const state = runtime.atoms.get(capture.state);
      expect(state).toMatchObject({ phase: "idle", error: undefined, acked: 1 });
      expect(state.warning).toContain("Transcrição salva.");
      expect(state.warning).toContain("falantes");
      expect(state.warning?.includes("propostas")).toBe(scribe);
    };
    await checkRecording(false);
    await checkRecording(true);
    expect((await http.listEncounterTranscripts(consultation.id)).map(({ text }) => text)).toEqual([
      "Fala sintética.",
      "Fala sintética.",
    ]);
  } finally {
    capacity.resolve();
    await runtime.dispose();
  }
}, 15000);

test("Y.Doc sync, capture-token audio resume, expired token revocation and MedCalc HTTP work end to end", async () => {
  const { api, cookie, consultation, http, client, openSocket, socketOptions } = await setup({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          Stream.concat(
            Stream.map(
              frames,
              (frame) =>
                ({
                  kind: "interim",
                  text: String(new DataView(frame.buffer, frame.byteOffset).getInt16(0, true)),
                  speaker: "unknown",
                  startedAtMs: 0,
                  updatedAtMs: 250,
                }) as const,
            ),
            Stream.succeed({
              kind: "final",
              text: "Áudio sintético completo.",
              speaker: "unknown",
              startedAtMs: 0,
              endedAtMs: 750,
            }),
          ),
      }),
    },
  });

  const [health, catalog, calculator, priority] = await Promise.all([
    http.getMedCalcHealth(),
    http.listMedCalcCalculators(),
    http.getMedCalcCalculator("curb-65"),
    http.listPriorityMedCalcCalculators(),
  ]);
  expect(health).toMatchObject({
    status: "ok",
    engineRuntime: "lean-native",
    calculatorsCount: catalog.count,
  });
  expect(catalog.calculators.find(({ id }) => id === "curb-65")).toEqual(calculator.calculator);
  expect(priority.calculators.find(({ id }) => id === "curb-65")?.clinicalTriggers).toEqual(
    calculator.calculator.clinicalTriggers,
  );
  const medcalcInput = { cutDown: true, annoyed: false, guilty: true, eyeOpener: false };
  const single = await http.evaluateMedCalc("cage", medcalcInput);
  expect(single).toMatchObject({
    ok: true,
    calculatorId: "cage",
    value: { score: 2, isPositiveScreen: true },
  });
  const batch = await http.evaluateMedCalcBatch([
    { id: "known", calculatorId: "cage", input: medcalcInput },
    { id: "missing", calculatorId: "does-not-exist", input: {} },
  ]);
  expect(batch.results).toMatchObject([
    { index: 0, id: "known", status: 200, value: single.value },
    { index: 1, id: "missing", status: 404, code: "UNKNOWN_CALCULATOR" },
  ]);
  await expect(http.evaluateMedCalc("cage", {})).rejects.toBeInstanceOf(TransportError);

  const first = client();
  const second = client({ deviceKind: "mobile" });
  const errors: unknown[] = [];
  first.onError((error) => errors.push(error));
  second.onError((error) => errors.push(error));
  const local = first.doc.getText(plainNoteField);
  const remote = second.doc.getText(plainNoteField);
  local.insert(0, "Nota sintética. ");
  let mobileIdle = false;
  const remoteCursor = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(remote, 0));
  first.onPresence((presence) => {
    if (presence.clientId === second.doc.clientID && presence.status === "idle") {
      expect(presence.deviceKind).toBe("mobile");
      expect(presence.cursor?.anchor).toEqual(remoteCursor);
      mobileIdle = true;
    }
  });
  first.connect();
  second.connect();
  await eventually(() => expect(remote.toString()).toBe("Nota sintética. "));
  second.updatePresence({ status: "idle", cursor: { anchor: remoteCursor, head: remoteCursor } });
  remote.insert(remote.length, "Atualização.");
  await eventually(() => {
    expect(local.toString()).toBe("Nota sintética. Atualização.");
    expect(mobileIdle).toBe(true);
  });
  first.disconnect();
  local.insert(local.length, " Offline.");
  first.connect();
  await eventually(() => {
    expect(first.getConnectionState()).toBe("connected");
    expect(remote.toString()).toBe("Nota sintética. Atualização. Offline.");
  });
  expect(local.toString()).toBe(remote.toString());
  const snapshotReq = { expectedUpdatedAt: consultation.updatedAt };
  const snapshot = await http.commitYjsSnapshot(consultation.id, snapshotReq);
  expect(String(snapshot.room.encounterId)).toBe(consultation.id);
  const refreshed = await api.send(
    "/api/consultations/" + consultation.id,
    "GET",
    undefined,
    cookie,
  );
  expect(
    Schema.decodeUnknownSync(consultationOutputSchema)(await refreshed.json()).consultation
      .renderedHtml,
  ).toContain("Nota sintética. Atualização. Offline.");
  await expect(http.commitYjsSnapshot(consultation.id, snapshotReq)).rejects.toMatchObject({
    status: 409,
  });
  expect(errors).toEqual([]);

  expect(await http.listEncounterTranscripts(consultation.id)).toEqual([]);
  const settings = { stt: { ...provider, apiKey: "SYNTH_AUDIO_KEY" } };
  const publicSettings = { stt: { ...provider, hasApiKey: true } };
  expect(await http.updateAiSettings(settings)).toEqual(publicSettings);
  expect(await http.getAiSettings()).toEqual(publicSettings);

  const transcriptEvents: string[] = [];
  first.onTranscript((event) => transcriptEvents.push(event.kind + ":" + event.text));
  const { token, websocketPath } = await http.createCaptureSession(consultation.id);
  expect(websocketPath).toBe("/ws/encounters/" + consultation.id);
  let dropped = false;
  const negotiated: string[] = [];
  const sender = createPcmAudioStreamSender({
    ...socketOptions,
    captureToken: token,
    createWebSocket(url, protocols) {
      const socket = openSocket(url, protocols);
      socket.addEventListener("open", () => negotiated.push(socket.protocol));
      socket.addEventListener("message", (event) => {
        if (dropped || typeof event.data !== "string") return;
        if (!event.data.includes('"type":"audio.ack"')) return;
        if (event.data.includes('"lastAckedSequence":0')) event.stopImmediatePropagation();
        if (event.data.includes('"lastAckedSequence":1')) {
          event.stopImmediatePropagation();
          dropped = true;
          socket.close(4001, "Synthetic loss after two staged frames");
        }
      });
      return socket;
    },
  });
  resources.push(sender.dispose);
  await sender.start();
  const started = sender.getStatus();
  if (started.state !== "recording") throw new Error("Audio did not start");
  await sender.pushPcmChunk(new Int16Array(4000).fill(-123));
  const next = new Uint8Array(8000);
  new DataView(next.buffer).setInt16(0, 456, true);
  await sender.pushPcmChunk(next);
  await eventually(() =>
    expect(sender.getStatus()).toMatchObject({
      state: "resuming",
      lastAckedSequence: -1,
      queuedFrames: 2,
    }),
  );
  await sender.pushPcmChunk(new Int16Array(4000).fill(789));
  expect(sender.getStatus()).toMatchObject({ lastAckedSequence: -1, queuedFrames: 3 });
  next.fill(0);
  await sender.stop();
  expect(sender.getStatus()).toEqual({ state: "idle" });
  expect(dropped).toBe(true);
  expect(negotiated).toEqual(Array(2).fill("pluma-capture." + token));
  await eventually(() => expect(transcriptEvents).toContain("final:Áudio sintético completo."));
  expect(transcriptEvents.filter((event) => event.startsWith("interim:"))).toEqual([
    "interim:-123",
    "interim:456",
    "interim:789",
  ]);
  const turns = await http.listEncounterTranscripts(consultation.id);
  expect(turns).toMatchObject([
    { factType: "transcript_final", streamId: started.streamId, text: "Áudio sintético completo." },
  ]);
  const [turn] = turns;
  if (!turn) throw new Error("Expected the persisted transcript turn");
  const corrected = await http.updateTranscriptSpeaker(consultation.id, turn.turnId, {
    speaker: "patient",
  });
  expect(corrected).toEqual({ ...turn, speaker: "patient", diarizationReconciled: true });
  expect(await http.listEncounterTranscripts(consultation.id)).toEqual([corrected]);
  const pcm = await api.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) => Effect.sync(() => vault.readBlob(started.streamId))),
    ),
  );
  expect(pcm.byteLength).toBe(24_000);
  expect([0, 8000, 16000].map((offset) => pcm.readInt16LE(offset))).toEqual([-123, 456, 789]);

  const expiring = await http.createCaptureSession(consultation.id);
  const paired = client({ captureToken: expiring.token });
  paired.connect();
  await eventually(() => expect(paired.getConnectionState()).toBe("connected"));
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse(expiring.expiresAt));
  try {
    paired.revalidateCaptureAccess();
    expect(paired.getConnectionState()).toBe("auth-error");
    expect(paired.doc.isDestroyed).toBe(true);
    expect(() => paired.connect()).toThrow("A sessão de captura foi encerrada.");
    const address = new URL(expiring.websocketPath, socketOptions.baseUrl);
    address.protocol = "ws:";
    const socket = openSocket(address, ["pluma-capture." + expiring.token]);
    resources.push(() => socket.close());
    const result = await new Promise<string>((resolve) => {
      socket.addEventListener("open", () => resolve("open"), { once: true });
      socket.addEventListener("close", () => resolve("close"), { once: true });
    });
    expect(result).toBe("close");
  } finally {
    clock.mockRestore();
  }

  const unauthenticated = client({ http: {} });
  unauthenticated.connect();
  await eventually(() => expect(unauthenticated.getConnectionState()).toBe("auth-error"));
  unauthenticated.disconnect();
  expect(unauthenticated.getConnectionState()).toBe("auth-error");
  expect(() => unauthenticated.connect()).toThrow("O acesso à consulta foi encerrado.");
}, 25_000);

function model(...values: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: values.map((value) => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      },
      warnings: [],
    })),
  });
}

const field = (name: string, value: unknown, excerpt: string) => ({
  field: name,
  value,
  excerpt,
  state: "Confirmed",
  sourceIndex: 0,
});

test("HTTP proposals require explicit approval and a blocked Rx throws the typed 409 error", async () => {
  const { api, cookie, patient, consultation, http, client } = await setup({
    models: {
      models: {
        score_extractor: model({
          fields: [
            field("mode", "curb-65", "CURB-65"),
            {
              field: "confusion",
              state: "ExplicitlyDenied",
              sourceIndex: 0,
              excerpt: "Nega confusão",
            },
            field("respiratoryRate", 22, "FR 22"),
            field("systolicBloodPressure", 120, "PAS 120"),
            field("diastolicBloodPressure", 70, "PAD 70"),
            field("ageYears", 70, "idade 70"),
            field("urea", { value: 5, unit: "mmol-l" }, "ureia 5 mmol/L"),
          ],
        }),
        rx_selector: model({ ids: ["outpatient:pneumologia"] }, { ids: ["pneumonia-comunitaria"] }),
      },
    },
  });
  const encounterId = consultation.id;
  expect(
    (
      await api.send(
        "/api/consultations/" + encounterId,
        "PATCH",
        {
          expectedUpdatedAt: consultation.updatedAt,
          reasonForEncounter:
            "CURB-65. Nega confusão. FR 22; PAS 120; PAD 70; idade 70; ureia 5 mmol/L. Pneumonia.",
        },
        cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await api.send(
        "/api/patient-safety",
        "POST",
        {
          category: "allergy",
          label: "amoxicilina",
          patientId: patient.id,
        },
        cookie,
      )
    ).status,
  ).toBe(201);

  const lab = await http.createLabResult(patient.id, {
    consultationId: encounterId,
    analyte: "creatinine",
    value: 1.1,
    unit: "mg/dL",
  });
  expect(lab).toMatchObject({ patientId: patient.id, consultationId: encounterId, value: 1.1 });
  expect(await http.listPatientLabs(patient.id)).toEqual([lab]);
  const listening = client();
  const received: string[] = [];
  listening.onProposal(({ kind }) => received.push(kind));
  listening.connect();
  await eventually(() => expect(listening.getConnectionState()).toBe("connected"));

  expect(await http.proposeScribe(encounterId, {})).toMatchObject({ encounterId });
  const [score] = await http.proposeScores(encounterId, { calculatorId: "curb-65" });
  const [rx] = await http.proposeRx(encounterId, {});
  if (!score || !rx) throw new Error("Expected clinical proposals");
  expect(score).toMatchObject({ kind: "computable", numericScore: 1 });
  expect(rx.blocked).toBe(true);
  const { consultation: current } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (await api.send("/api/consultations/" + encounterId, "GET", undefined, cookie)).json(),
  );
  await expect(
    http.prepareRxReview(encounterId, {
      proposalId: rx.proposalId,
      quantities: rx.medications.length ? rx.medications.map(() => "1 caixa") : ["1 caixa"],
      mode: "clinical_record",
      editorScope: {
        kind: "active",
        patientId: patient.id,
        consultationId: encounterId,
        expectedEncounterUpdatedAt: current.updatedAt,
        expectedDraftRevision: null,
      },
    }),
  ).rejects.toBeInstanceOf(PrescriptionSafetyBlockedError);
  const direct = await api.send(
    "/api/encounters/" + encounterId + "/rx/approve",
    "POST",
    { proposalId: rx.proposalId },
    cookie,
  );
  expect(direct.status).toBe(409);
  const prescriptions = await api.send(
    "/api/prescriptions?patientId=" + patient.id,
    "GET",
    undefined,
    cookie,
  );
  expect(prescriptions.status).toBe(200);
  expect(await prescriptions.json()).toMatchObject({ prescriptions: [] });
  expect(await http.getPatientLongitudinalContext(patient.id)).toMatchObject({
    acceptedScores: [],
    activeAllergies: [{ label: "amoxicilina" }],
  });
  const accepted = await http.approveScore(encounterId, { proposalId: score.proposalId });
  expect(accepted).toMatchObject({ factType: "accepted_score", numericScore: 1 });
  expect((await http.getPatientLongitudinalContext(patient.id)).acceptedScores).toEqual([accepted]);
  await eventually(() => expect(received).toEqual(["scribe", "score", "rx"]));
}, 20_000);
