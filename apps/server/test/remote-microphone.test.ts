import { afterEach, expect, test } from "bun:test";
import { Schema } from "effect";
import { WebSocket } from "ws";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { ActiveEncounterState } from "@pluma/contracts/realtime/encounter-api";
import { createNativeHttpFixture, issueWebSocketProtocol } from "../bun-test/native-http-helpers";

async function reaches<A extends boolean | number | string | undefined>(
  read: () => A | Promise<A>,
  expected: A,
) {
  const deadline = Date.now() + 5000;
  const poll = async (): Promise<A> => {
    const actual = await read();
    if (actual === expected || Date.now() >= deadline) return actual;
    await Bun.sleep(15);
    return poll();
  };
  expect(await poll()).toBe(expected);
}

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  await Promise.all(fixtures.splice(0).map((fixture) => fixture.close()));
});

const eventEnvelopeSchema = Schema.Struct({
  type: Schema.String,
  event: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

const encounterEnvelopeSchema = Schema.Struct({
  type: Schema.String,
  payload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});

function rawToText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (Buffer.isBuffer(raw)) return raw.toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  if (Array.isArray(raw))
    return Buffer.concat(raw.filter((item): item is Buffer => Buffer.isBuffer(item))).toString(
      "utf8",
    );
  throw new Error("Unsupported WebSocket payload");
}

function rawToBuffer(raw: unknown): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (raw instanceof ArrayBuffer) return Buffer.from(raw);
  if (Array.isArray(raw))
    return Buffer.concat(raw.filter((item): item is Buffer => Buffer.isBuffer(item)));
  throw new Error("Unsupported binary WebSocket payload");
}

async function openEventSocket(origin: string, cookie: string) {
  const protocol = await issueWebSocketProtocol(origin, cookie, { purpose: "events" });
  const wsUrl = new URL("/ws", origin);
  wsUrl.protocol = "ws:";
  const socket = new WebSocket(wsUrl, [protocol], { headers: { Origin: origin, Cookie: cookie } });
  sockets.push(socket);
  const events: Array<typeof eventEnvelopeSchema.Type> = [];
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.once("open", () => {
      socket.send(JSON.stringify({ type: "connection.hello", protocolVersion: 2 }));
    });
    socket.on("message", (raw) => {
      const parsed = Schema.decodeUnknownSync(eventEnvelopeSchema)(JSON.parse(rawToText(raw)));
      events.push(parsed);
      if (parsed.type === "connection.ready") resolve();
    });
  });
  return { socket, events };
}

async function openEncounterSocket(origin: string, cookie: string, encounterId: string) {
  const protocol = await issueWebSocketProtocol(origin, cookie, {
    purpose: "encounter",
    encounterId,
  });
  const wsUrl = new URL(`/ws/encounters/${encounterId}`, origin);
  wsUrl.protocol = "ws:";
  const socket = new WebSocket(wsUrl, [protocol], { headers: { Origin: origin, Cookie: cookie } });
  sockets.push(socket);
  const messages: Array<typeof encounterEnvelopeSchema.Type> = [];
  const binary: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        binary.push(rawToBuffer(data));
        return;
      }
      const parsed = Schema.decodeUnknownSync(encounterEnvelopeSchema)(JSON.parse(rawToText(data)));
      messages.push(parsed);
      if (parsed.type === "ready") resolve();
    });
  });
  return {
    socket,
    messages,
    binary,
    send(type: string, fields: Record<string, unknown> = {}) {
      socket.send(JSON.stringify({ version: 1, type, ...fields }));
    },
  };
}

test("active encounter focus, presence, and remote mic commands sync across platforms and stay isolated per clinician", async () => {
  const api = await createNativeHttpFixture();
  fixtures.push(api);

  const clinicianA = {
    name: "Dra. Microfone A",
    email: "mic-a@example.invalid",
    password: "SYNTHETIC_MIC_PASSWORD_A1",
    role: "clinician",
  };
  const clinicianB = {
    name: "Dr. Microfone B",
    email: "mic-b@example.invalid",
    password: "SYNTHETIC_MIC_PASSWORD_B2",
    role: "clinician",
  };
  expect((await api.send("/api/users", "POST", clinicianA)).status).toBe(201);
  expect((await api.send("/api/users", "POST", clinicianB)).status).toBe(201);

  const login = async (account: typeof clinicianA) => {
    const response = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: account.email, password: account.password },
      "",
    );
    expect(response.status).toBe(200);
    return response.headers.get("set-cookie")!.split(";")[0]!;
  };
  const cookieA = await login(clinicianA);
  const cookieB = await login(clinicianB);

  const createEncounter = async (name: string, documentId: string, title: string) => {
    const patientRes = await api.send(
      "/api/patients",
      "POST",
      {
        requestId: crypto.randomUUID(),
        demographics: {
          fullName: name,
          documentId,
          dateOfBirth: "1985-04-12",
          sexGender: "female",
        },
      },
      cookieA,
    );
    expect(patientRes.status).toBe(201);
    const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
      await patientRes.json(),
    );
    const consultRes = await api.send(
      "/api/consultations/start",
      "POST",
      { patientId: patient.id, appointmentId: null, title, aiPreference: "informed" },
      cookieA,
    );
    expect(consultRes.status).toBe(201);
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await consultRes.json(),
    );
    return { patient, consultation };
  };

  const first = await createEncounter("Paciente Um Sintético", "52998224725", "Retorno clínico");
  const second = await createEncounter(
    "Paciente Dois Sintético",
    "11144477735",
    "Primeira consulta",
  );

  const eventsA = await openEventSocket(api.origin, cookieA);
  const eventsB = await openEventSocket(api.origin, cookieB);

  const settings = await api.send(
    "/api/settings/ai",
    "PUT",
    {
      stt: { kind: "local", model: "whisper", baseUrl: "http://127.0.0.1:41234/v1" },
    },
    cookieA,
  );
  expect(settings.status).toBe(200);
  const settingsChange = (channel: typeof eventsA) =>
    channel.events.find((msg) => msg.event?.["type"] === "ai.settings.changed")?.event;
  await reaches(() => Boolean(settingsChange(eventsA)), true);
  expect(settingsChange(eventsA)).toEqual({ type: "ai.settings.changed" });

  const desktopFirst = await openEncounterSocket(api.origin, cookieA, first.consultation.id);
  desktopFirst.send("join", {
    clientId: 1001,
    deviceKind: "desktop",
    clientRole: "workspace",
  });

  await reaches(
    () =>
      eventsA.events.some(
        (msg) =>
          msg.type === "server.event" &&
          msg.event?.["type"] === "encounter.focus.changed" &&
          msg.event?.["encounterId"] === first.consultation.id,
      ),
    true,
  );

  const focusEventA = eventsA.events.find(
    (msg) =>
      msg.type === "server.event" &&
      msg.event?.["type"] === "encounter.focus.changed" &&
      msg.event?.["encounterId"] === first.consultation.id,
  )?.event;
  expect(settingsChange(eventsB)).toBeUndefined();
  expect(focusEventA).toEqual({
    type: "encounter.focus.changed",
    encounterId: first.consultation.id,
    patientId: first.patient.id,
    sourceDevice: "desktop",
  });
  expect(JSON.stringify(focusEventA)).not.toContain(first.patient.fullName);

  await Bun.sleep(50);
  expect(
    eventsB.events.some(
      (msg) => msg.type === "server.event" && msg.event?.["type"] === "encounter.focus.changed",
    ),
  ).toBe(false);

  const activeRes1 = await api.send("/api/encounters/active", "GET", undefined, cookieA);
  expect(activeRes1.status).toBe(200);
  const active1 = Schema.decodeUnknownSync(ActiveEncounterState)(await activeRes1.json());
  expect(active1.focused?.encounterId).toBe(first.consultation.id);
  expect(active1.focused?.patientName).toBe(first.patient.fullName);
  expect(active1.focused?.patientBirthDate).toBe(first.patient.dateOfBirth);
  expect(active1.focused?.patientDocumentId).toBe(first.patient.documentId);
  expect(active1.focused?.aiPreference).toBe("informed");
  expect(active1.focused?.sourceDevice).toBe("desktop");
  expect(active1.inProgress).toHaveLength(2);
  expect(active1.microphone).toBeNull();

  const phoneMic = await openEncounterSocket(api.origin, cookieA, first.consultation.id);
  phoneMic.send("join", {
    clientId: 2002,
    deviceKind: "mobile",
    clientRole: "microphone",
  });
  await reaches(
    () =>
      desktopFirst.messages.some(
        (msg) =>
          msg.type === "presence" &&
          msg.payload?.["clientId"] === 2002 &&
          msg.payload?.["clientRole"] === "microphone",
      ),
    true,
  );

  const activeConnectedRes = await api.send("/api/encounters/active", "GET", undefined, cookieA);
  const activeConnected = Schema.decodeUnknownSync(ActiveEncounterState)(
    await activeConnectedRes.json(),
  );
  expect(activeConnected.microphone).toMatchObject({
    encounterId: first.consultation.id,
    connectedMicrophones: 1,
    recording: false,
    recordingPhase: null,
  });
  const activeOtherRes = await api.send("/api/encounters/active", "GET", undefined, cookieB);
  const activeOther = Schema.decodeUnknownSync(ActiveEncounterState)(await activeOtherRes.json());
  expect(activeOther.microphone).toBeNull();

  desktopFirst.send("mic.command", { action: "start", targetClientId: 2002 });
  await reaches(
    () =>
      phoneMic.messages.some(
        (msg) =>
          msg.type === "mic.command" &&
          msg.payload?.["action"] === "start" &&
          msg.payload?.["fromClientId"] === 1001 &&
          msg.payload?.["fromDeviceKind"] === "desktop",
      ),
    true,
  );

  const startedAt = new Date().toISOString();
  phoneMic.send("presence", {
    status: "active",
    cursor: null,
    isRecordingAudio: true,
    recordingPhase: "recording",
    recordingStartedAt: startedAt,
  });
  await reaches(
    () =>
      desktopFirst.messages.some(
        (msg) =>
          msg.type === "presence" &&
          msg.payload?.["clientId"] === 2002 &&
          msg.payload?.["isRecordingAudio"] === true &&
          msg.payload?.["recordingPhase"] === "recording" &&
          msg.payload?.["recordingStartedAt"] === startedAt,
      ),
    true,
  );

  const activeRecordingRes = await api.send("/api/encounters/active", "GET", undefined, cookieA);
  const activeRecording = Schema.decodeUnknownSync(ActiveEncounterState)(
    await activeRecordingRes.json(),
  );
  expect(activeRecording.microphone).toMatchObject({
    encounterId: first.consultation.id,
    connectedMicrophones: 1,
    recording: true,
    recordingPhase: "recording",
    recorderDevice: "mobile",
  });

  const otherClinicianSocket = await openEncounterSocket(
    api.origin,
    cookieB,
    first.consultation.id,
  );
  otherClinicianSocket.send("join", {
    clientId: 3003,
    deviceKind: "desktop",
    clientRole: "workspace",
  });
  await reaches(() => otherClinicianSocket.binary.some((frame) => frame[0] === 2), true);
  otherClinicianSocket.send("mic.command", { action: "stop", targetClientId: 2002 });
  await Bun.sleep(60);
  expect(
    phoneMic.messages.some(
      (msg) => msg.type === "mic.command" && msg.payload?.["fromClientId"] === 3003,
    ),
  ).toBe(false);

  desktopFirst.send("mic.command", { action: "stop", targetClientId: 2002 });
  await reaches(
    () =>
      phoneMic.messages.some(
        (msg) =>
          msg.type === "mic.command" &&
          msg.payload?.["action"] === "stop" &&
          msg.payload?.["fromClientId"] === 1001,
      ),
    true,
  );

  const androidSecond = await openEncounterSocket(api.origin, cookieA, second.consultation.id);
  androidSecond.send("join", {
    clientId: 4004,
    deviceKind: "mobile",
    clientRole: "workspace",
  });
  await reaches(() => androidSecond.binary.some((frame) => frame[0] === 2), true);
  const secondController = await openEncounterSocket(api.origin, cookieA, second.consultation.id);
  secondController.send("join", {
    clientId: 5005,
    deviceKind: "desktop",
    clientRole: "microphone",
  });
  await reaches(() => secondController.binary.some((frame) => frame[0] === 2), true);
  secondController.send("mic.command", { action: "start" });
  secondController.send("mic.command", { action: "start", targetClientId: 4004 });
  secondController.send("presence", { status: "idle", isRecordingAudio: false, cursor: null });
  await reaches(
    () =>
      androidSecond.messages.some(
        (msg) =>
          msg.type === "presence" &&
          msg.payload?.["clientId"] === 5005 &&
          msg.payload?.["status"] === "idle",
      ),
    true,
  );
  expect(androidSecond.messages.some((msg) => msg.type === "mic.command")).toBe(false);
  secondController.socket.close();
  await reaches(
    () =>
      eventsA.events.some(
        (msg) =>
          msg.type === "server.event" &&
          msg.event?.["type"] === "encounter.focus.changed" &&
          msg.event?.["encounterId"] === second.consultation.id &&
          msg.event?.["sourceDevice"] === "mobile",
      ),
    true,
  );

  androidSecond.socket.close();
  await reaches(async () => {
    const res = await api.send("/api/encounters/active", "GET", undefined, cookieA);
    const state = Schema.decodeUnknownSync(ActiveEncounterState)(await res.json());
    return state.focused?.encounterId;
  }, first.consultation.id);

  const stale = await api.send(
    "/api/encounters/active",
    "PUT",
    { encounterId: second.consultation.id, clientId: "room:4004", deviceKind: "mobile" },
    cookieA,
  );
  expect(stale.status).toBe(200);
  expect(
    Schema.decodeUnknownSync(ActiveEncounterState)(await stale.json()).focused?.encounterId,
  ).toBe(first.consultation.id);

  desktopFirst.socket.close();
  await reaches(async () => {
    const res = await api.send("/api/encounters/active", "GET", undefined, cookieA);
    const state = Schema.decodeUnknownSync(ActiveEncounterState)(await res.json());
    return state.focused === null;
  }, true);
}, 20_000);

test("active encounter microphone summary ignores non-recording microphone peers on manual or unconsented encounters", async () => {
  const api = await createNativeHttpFixture();
  fixtures.push(api);

  const patient = await api.patient("52998224725");
  const manualRes = await api.send("/api/consultations/start", "POST", {
    patientId: patient.id,
    appointmentId: null,
    title: "Atendimento sem IA",
    aiPreference: "manual",
  });
  expect(manualRes.status).toBe(201);
  const { consultation: manualEncounter } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await manualRes.json(),
  );

  const micSocket = await openEncounterSocket(api.origin, api.cookie, manualEncounter.id);
  micSocket.send("join", {
    clientId: 6006,
    deviceKind: "mobile",
    clientRole: "microphone",
  });
  await reaches(() => micSocket.binary.some((frame) => frame[0] === 2), true);

  const stateRes = await api.send("/api/encounters/active", "GET");
  expect(stateRes.status).toBe(200);
  const state = Schema.decodeUnknownSync(ActiveEncounterState)(await stateRes.json());
  expect(
    state.inProgress.find((item) => item.encounterId === manualEncounter.id)?.aiPreference,
  ).toBe("manual");
  expect(state.microphone).toBeNull();
}, 15_000);
