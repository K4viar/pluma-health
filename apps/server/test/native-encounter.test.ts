import { afterEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Fiber, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import { WebSocket } from "ws";
import * as Y from "yjs";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import {
  clinicalLibraryReviewSchema,
  resolveVersionedLibraryReview,
} from "@pluma/contracts/clinical/library";
import { getProtocol } from "@pluma/rx-protocols";
import { confirmDocumentReviewResultSchema } from "@pluma/contracts/clinical/document-review";
import {
  confirmSyntheticDocumentResponse,
  confirmSyntheticDocument,
  prepareSyntheticAiReviewResponse,
  prepareSyntheticDocument,
  readActiveSyntheticEditorScope,
  readSyntheticReviewResponse,
  requireReviewableDocument,
  syntheticPrescriptionContent,
  syntheticReviewWarnings,
} from "../../../quality/fixtures/document-review";
import {
  EncounterCaptureSession,
  VersionedEncounterLabResult,
} from "@pluma/contracts/realtime/encounter-api";
import { PrescriptionProposal } from "@pluma/contracts/rx/proposal";
import { YjsSnapshotCommit } from "@pluma/contracts/realtime/yjs-sync";
import { MedCalcService } from "@pluma/server-runtime/medcalc";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import type { Vault } from "@pluma/vault-store";
import { NativeUserSessionSchema } from "@pluma/contracts/native-auth";
import { createNativeHttpFixture, issueWebSocketProtocol } from "../bun-test/native-http-helpers";
import { nativeSyntheticPassphrase } from "../bun-test/native-http-helpers";

async function reaches<A extends boolean | number | string | undefined>(
  read: () => A | Promise<A>,
  expected: A,
) {
  const deadline = Date.now() + 5000;
  let actual = await read();
  while (actual !== expected && Date.now() < deadline) {
    await Bun.sleep(10);
    actual = await read();
  }
  expect(actual).toBe(expected);
}

const fixtures: Awaited<ReturnType<typeof createNativeHttpFixture>>[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.terminate();
  for (const fixture of fixtures.splice(0)) await fixture.close();
});

const provider = { kind: "local", baseUrl: "http://127.0.0.1:8123/v1", model: "synthetic" };
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 10, text: 10, reasoning: undefined },
};
function responses(...values: unknown[]) {
  return new MockLanguageModelV4({
    doGenerate: values.map((value) => ({
      content: [{ type: "text", text: JSON.stringify(value) }],
      finishReason: { unified: "stop", raw: "stop" },
      usage,
      warnings: [],
    })),
  });
}

async function setup(options?: Parameters<typeof createNativeHttpFixture>[0]) {
  const api = await createNativeHttpFixture(options);
  fixtures.push(api);
  const account = {
    name: "Clínica sintética",
    email: "encounter-fixture@example.invalid",
    password: "SYNTHETIC_ENCOUNTER_SESSION_51",
    role: "clinician",
  };
  expect((await api.send("/api/users", "POST", account)).status).toBe(201);
  const login = await api.send(
    "/api/auth/sign-in/password",
    "POST",
    {
      email: account.email,
      password: account.password,
    },
    "",
  );
  expect(login.status).toBe(200);
  const cookie = login.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const send = (path: string, method = "GET", payload?: unknown) =>
    api.send(path, method, payload, cookie);
  const actor = Schema.decodeUnknownSync(Schema.Struct({ user: NativeUserSessionSchema }))(
    await (await send("/api/session")).json(),
  ).user;
  const patient = await api.patient();
  const started = await send("/api/consultations/start", "POST", {
    aiPreference: "informed",
    patientId: patient.id,
  });
  expect(started.status).toBe(201);
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const path = "/api/encounters/" + consultation.id;
  const open = async (optionsLocal: { token?: string; id?: string } = {}) => {
    const encounterId = optionsLocal.id ?? consultation.id;
    const socket = new WebSocket(
      api.origin.replace("http:", "ws:") + "/ws/encounters/" + encounterId,
      optionsLocal.token
        ? ["pluma-capture." + optionsLocal.token]
        : [await issueWebSocketProtocol(api.origin, cookie, { purpose: "encounter", encounterId })],
      { headers: { Origin: api.origin, Cookie: optionsLocal.token ? "" : cookie } },
    );
    sockets.push(socket);
    type Message = { type: string; payload?: { [key: string]: unknown } };
    const events: Message[] = [];
    const binary: Buffer[] = [];
    socket.on("message", (data, isBinary) => {
      if (!Buffer.isBuffer(data)) throw new Error("Expected a WebSocket buffer");
      if (isBinary) binary.push(data);
      else events.push(JSON.parse(data.toString()));
    });
    await new Promise<void>((resolve, reject) => {
      socket.once("open", resolve);
      socket.on("error", reject);
    });
    await reaches(() => events.some(({ type }) => type === "ready"), true);
    return {
      socket,
      events,
      binary,
      send: (type: string, rest = {}) => socket.send(JSON.stringify({ version: 1, type, ...rest })),
    };
  };
  const inVault = <A>(use: (vault: Vault) => Effect.Effect<A>) =>
    api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (service) => service.withVault(use)),
    );
  return {
    ...api,
    clinicianCookie: cookie,
    actor,
    send,
    registerPatient: api.patient,
    adminSend: api.send,
    patient,
    consultation,
    path,
    open,
    inVault,
  };
}

const confirmed = (field: string, value: unknown, excerpt: string) => ({
  field,
  value,
  excerpt,
  state: "Confirmed",
  sourceIndex: 0,
});

test("native encounter sockets converge, commit snapshots, enforce ZDR/Rx blocks and persist clinician-completed scores", async () => {
  const api = await setup({
    models: {
      models: {
        score_extractor: responses(
          {
            fields: [
              confirmed("mode", "curb-65", "CURB-65"),
              {
                field: "confusion",
                state: "ExplicitlyDenied",
                sourceIndex: 0,
                excerpt: "Nega confusão",
              },
              confirmed("respiratoryRate", 22, "FR 22"),
              confirmed("systolicBloodPressure", 120, "PAS 120"),
              confirmed("diastolicBloodPressure", 70, "PAD 70"),
              confirmed("ageYears", 70, "idade 70"),
              confirmed("urea", { value: 5, unit: "mmol-l" }, "ureia 5 mmol/L"),
            ],
          },
          {
            fields: [
              {
                field: "mode",
                value: "crb-65",
                excerpt: "crb-65",
                state: "Confirmed",
                sourceIndex: 0,
              },
            ],
          },
        ),
        rx_selector: responses(
          { ids: ["outpatient:pneumologia"] },
          { ids: ["pneumonia-comunitaria"] },
        ),
      },
    },
  });

  const a = await api.open(),
    b = await api.open();
  const local = new Y.Doc(),
    remote = new Y.Doc();
  try {
    a.send("join", { clientId: local.clientID, deviceKind: "desktop" });
    b.send("join", { clientId: remote.clientID, deviceKind: "mobile" });
    await reaches(
      () => a.binary.some((frame) => frame[0] === 2) && b.binary.some((frame) => frame[0] === 2),
      true,
    );
    a.send("presence", { status: "idle", cursor: null, isRecordingAudio: false });
    await reaches(
      () =>
        b.events.some(
          ({ type, payload }) =>
            type === "presence" &&
            payload?.["clientId"] === local.clientID &&
            payload["status"] === "idle",
        ),
      true,
    );
    local.getText("note").insert(0, "Nota sintética A.");
    remote.getText("note").insert(0, "Nota sintética B.");
    a.socket.send(Buffer.concat([Buffer.from([3]), Y.encodeStateAsUpdate(local)]));
    b.socket.send(Buffer.concat([Buffer.from([3]), Y.encodeStateAsUpdate(remote)]));
    await reaches(
      () => a.binary.some((frame) => frame[0] === 3) && b.binary.some((frame) => frame[0] === 3),
      true,
    );
    for (const frame of a.binary.filter((frameLocal) => frameLocal[0] === 3))
      Y.applyUpdate(local, frame.subarray(1));
    for (const frame of b.binary.filter((frameLocal2) => frameLocal2[0] === 3))
      Y.applyUpdate(remote, frame.subarray(1));
    expect(local.getText("note").toString()).toEqual(remote.getText("note").toString());
    const commit = await api.send(api.path + "/yjs/snapshot", "POST", {
      expectedUpdatedAt: api.consultation.updatedAt,
    });
    expect(commit.status).toBe(201);
    const snapshot = Schema.decodeUnknownSync(YjsSnapshotCommit)(await commit.json());
    expect(snapshot.previousRevisionId).toBeTruthy();
    expect(
      await api.inVault((vault) =>
        Effect.sync(() => vault.blobInfo(snapshot.snapshotBlobId).retentionPolicy),
      ),
    ).toBe("durable");
    const refreshed = await api.send("/api/consultations/" + api.consultation.id);
    expect(
      Schema.decodeUnknownSync(consultationOutputSchema)(await refreshed.json()).consultation
        .renderedHtml,
    ).toContain(local.getText("note").toString());
    expect(
      (
        await api.send(api.path + "/yjs/snapshot", "POST", {
          expectedUpdatedAt: api.consultation.updatedAt,
        })
      ).status,
    ).toBe(409);
  } finally {
    local.destroy();
    remote.destroy();
  }

  const rejected = await api.send("/api/settings/ai", "PUT", {
    scribe: {
      kind: "cloud_zdr",
      providerId: "synthetic",
      baseUrl: "https://unlisted.invalid",
      model: "test",
      apiKeyRef: "TEST",
      requireDeidentification: true,
      zdrAllowlistId: "test",
    },
  });
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({ code: "ZdrPolicyViolationError" });

  const scorePatient = await api.registerPatient("52998224725");
  const scoreConsult = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send("/api/consultations/start", "POST", {
        aiPreference: "informed",
        patientId: scorePatient.id,
      })
    ).json(),
  ).consultation;
  const scorePath = "/api/encounters/" + scoreConsult.id;
  const chart = await api.send("/api/consultations/" + scoreConsult.id, "PATCH", {
    expectedUpdatedAt: scoreConsult.updatedAt,
    reasonForEncounter:
      "CURB-65. Nega confusão. FR 22; PAS 120; PAD 70; idade 70; ureia 5 mmol/L. Pneumonia.",
  });
  expect(chart.status).toBe(200);
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        category: "allergy",
        label: "amoxicilina",
        patientId: scorePatient.id,
      })
    ).status,
  ).toBe(201);
  const factTypes = () =>
    api.inVault((vault) =>
      Effect.sync(() => {
        const types: string[] = [];
        vault.visitFacts(({ content }) => {
          types.push(content.type);
        });
        return types;
      }),
    );
  const reviewScope = await readActiveSyntheticEditorScope(
    api.send,
    scorePatient.id,
    scoreConsult.id,
    "prescription",
  );
  const before = await factTypes();
  expect((await api.send(scorePath + "/scribe/propose", "POST", {})).status).toBe(200);
  expect(await factTypes()).toEqual([...before, "ScribeGenerated.v1"]);
  const scores = await api.send(scorePath + "/scores/propose", "POST", { calculatorId: "curb-65" });
  expect(scores.status).toBe(200);
  const [score] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(await scores.json());
  expect(score).toMatchObject({ kind: "computable", numericScore: 1 });
  const rx = await api.send(scorePath + "/rx/propose", "POST", {});
  expect(rx.status).toBe(200);
  const [proposal] = Schema.decodeUnknownSync(Schema.Array(PrescriptionProposal))(await rx.json());
  expect(proposal).toMatchObject({
    blocked: true,
    alerts: expect.arrayContaining([expect.objectContaining({ severity: "blocking" })]),
  });
  expect(await factTypes()).toEqual([...before, "ScribeGenerated.v1"]);
  const refusal = await api.send(scorePath + "/rx/preview", "POST", {
    proposalId: proposal?.proposalId,
    editorScope: reviewScope,
    mode: "clinical_record",
    quantities: ["1 embalagem"],
  });
  expect(refusal.status).toBe(409);
  expect(await refusal.json()).toMatchObject({ code: "PrescriptionSafetyBlockedError" });
  expect(await factTypes()).toEqual([...before, "ScribeGenerated.v1"]);
  const approveScore = () =>
    api.send(scorePath + "/scores/approve", "POST", { proposalId: score?.proposalId });
  const accepted = await approveScore();
  expect(accepted.status).toBe(201);
  expect(await accepted.json()).toMatchObject({ factType: "accepted_score", numericScore: 1 });
  expect((await approveScore()).status).toBe(201);
  expect(await factTypes()).toEqual([...before, "ScribeGenerated.v1", "AcceptedScoreFact.v1"]);
  expect(
    await (await api.send("/api/patients/" + scorePatient.id + "/longitudinal")).json(),
  ).toMatchObject({
    acceptedScores: [{ numericScore: 1 }],
  });

  const partialPatient = await api.registerPatient("11144477735");
  const partialConsult = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send("/api/consultations/start", "POST", {
        aiPreference: "informed",
        patientId: partialPatient.id,
      })
    ).json(),
  ).consultation;
  const partialPath = "/api/encounters/" + partialConsult.id;
  expect(
    (
      await api.send("/api/consultations/" + partialConsult.id, "PATCH", {
        expectedUpdatedAt: partialConsult.updatedAt,
        reasonForEncounter: "Avaliar crb-65.",
      })
    ).status,
  ).toBe(200);
  const suggested = await api.send(partialPath + "/scores/propose", "POST", {
    calculatorId: "curb-65",
  });
  expect(suggested.status).toBe(200);
  const [card] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(await suggested.json());
  if (card?.kind !== "partial") throw new Error("Expected a partial CRB-65 proposal");
  const { proposalId } = card;
  const approvePartial = (input: Readonly<Record<string, unknown>>) =>
    api.send(partialPath + "/scores/approve", "POST", { proposalId, ...input });
  const evidence = { sourceKind: "clinician_input", sourceId: proposalId };
  const fields = {
    ...card.fields,
    confusion: { state: "ExplicitlyDenied", evidence },
    respiratoryRate: { state: "Confirmed", value: 32, evidence },
    systolicBloodPressure: { state: "Confirmed", value: 120, evidence },
    diastolicBloodPressure: { state: "Confirmed", value: 70, evidence },
  };
  expect((await approvePartial({})).status).toBe(409);
  expect((await approvePartial({ fields: card.fields })).status).toBe(409);
  expect(
    (
      await approvePartial({
        fields: { ...fields, respiratoryRate: { state: "Confirmed", value: 32 } },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await approvePartial({
        fields: {
          ...fields,
          respiratoryRate: { ...fields.respiratoryRate, value: "invalid" },
        },
      })
    ).status,
  ).toBe(409);
  expect((await approvePartial({ fields, numericScore: 99 })).status).toBe(400);
  const partialAccepted = await approvePartial({ fields });
  expect(partialAccepted.status).toBe(201);
  const saved = await partialAccepted.json();
  expect(saved).toMatchObject({
    factType: "accepted_score",
    numericScore: 1,
    inputs: fields,
    engineStamp: { engine: "medcalc-lean" },
  });
  expect(
    await (await api.send("/api/patients/" + partialPatient.id + "/longitudinal")).json(),
  ).toMatchObject({ acceptedScores: [saved] });
  expect((await approvePartial({ fields })).status).toBe(201);
  const auditFacts = await api.inVault((vault) =>
    Effect.sync(() => {
      vault.verify();
      const facts: unknown[] = [];
      vault.visitFacts(({ content }) => {
        if (content.type === "AcceptedScoreFact.v1") facts.push(content.payload);
      });
      return facts;
    }),
  );
  expect(auditFacts).toHaveLength(2);
  expect(auditFacts.slice(-1)).toMatchObject([
    { entity: saved, actor: { id: api.actor.id }, reason: "Escore aceito pelo profissional" },
  ]);
}, 25_000);

test("a stalled proposal interrupts the model and returns a timeout without accepting a score", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const model = new MockLanguageModelV4({
    doGenerate: ({ abortSignal }) =>
      new Promise((_resolve, reject) => {
        if (!abortSignal) throw new Error("A cancellable model request is required");
        abortSignal.addEventListener("abort", () => reject(abortSignal.reason), { once: true });
        started.resolve(abortSignal);
      }),
  });
  const api = await setup({ models: { models: { score_extractor: model } } });
  const note = await api.send("/api/consultations/" + api.consultation.id, "PATCH", {
    expectedUpdatedAt: api.consultation.updatedAt,
    reasonForEncounter: "Revisar CURB-65.",
  });
  expect(note.status).toBe(200);
  await api.runtime.runPromise(
    Effect.gen(function* () {
      const ai = yield* EncounterAiService;
      const generation = yield* ai
        .proposeScores(api.actor, api.consultation.id, "curb-65")
        .pipe(Effect.flip, Effect.forkChild);
      const signal = yield* Effect.promise(() => started.promise);
      yield* TestClock.adjust("6 minutes");
      expect(signal.aborted).toBe(false);
      yield* TestClock.adjust("9 minutes");
      expect(yield* Fiber.join(generation)).toMatchObject({ status: 504 });
      expect(signal.aborted).toBe(true);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  const response = await api.send("/api/patients/" + api.patient.id + "/longitudinal");
  expect(await response.json()).toMatchObject({ acceptedScores: [] });
});

test("reviewing audio measurements recalculates CRB-65 on the server and requires a separate approval", async () => {
  const text =
    "Fico em segura para sair. CRB-65. Nega confusão. FR 32. PAS 120. PAD 70. idade 70. Observação geral.";
  const model = responses({
    fields: [
      { ...confirmed("mode", "crb-65", "CRB-65"), sourceIndex: 1 },
      { field: "confusion", state: "ExplicitlyDenied", sourceIndex: 1, excerpt: "Nega confusão" },
      { ...confirmed("respiratoryRate", 32, "FR 32"), sourceIndex: 1 },
      { ...confirmed("systolicBloodPressure", 120, "PAS 120"), sourceIndex: 1 },
      { ...confirmed("diastolicBloodPressure", 70, "PAD 70"), sourceIndex: 1 },
      confirmed("ageYears", 70, "Idade: 70 anos"),
    ],
  });
  const api = await setup({ models: { models: { score_extractor: model } } });
  const dob70 = `${new Date().getUTCFullYear() - 70}-01-01`;
  expect(
    (
      await api.send("/api/patients/" + api.patient.id, "PATCH", {
        requestId: crypto.randomUUID(),
        expectedRevision: api.patient.revision,
        reason: "Ajuste sintético de data de nascimento",
        demographics: {
          fullName: api.patient.fullName,
          documentId: api.patient.documentId,
          dateOfBirth: dob70,
          sexGender: api.patient.sexGender,
        },
      })
    ).status,
  ).toBe(200);
  const { id, name, role } = api.actor;
  const turnId = crypto.randomUUID();
  const choices = [
    ["polar", "em segura", "insegura"],
    ["fr", "32", "22"],
    ["pas", "120", "80"],
    ["outro", "Observação geral", "Observações gerais"],
  ] as const;
  await api.inVault((vault) =>
    Effect.sync(() => {
      vault.append(
        prepareTranscriptFinal(
          { id, name, role },
          {
            factType: "transcript_final",
            patientId: api.patient.id,
            encounterId: api.consultation.id,
            turnId,
            streamId: crypto.randomUUID(),
            sequence: 0,
            text,
            speaker: "unknown",
            startedAtMs: 0,
            endedAtMs: 4000,
            recordedAt: new Date().toISOString(),
            diarizationReconciled: false,
            segment: { id: "1-1", speakerId: "1", revision: 2 },
            uncertainties: choices.map(([point, surfaceText, alt], index) => ({
              id: point,
              kind: "substitution",
              surfaceText,
              alternatives: [{ text: alt, supportCount: 1, beamSize: 4, deltaScore: 0.04 }],
              triggerReasons: ["tight_beam_tie"],
              wordConfidence: 0.78,
              startMs: 1000 * index,
              endMs: 1000 * index + 500,
              startChar: Array.from(text.slice(0, text.indexOf(surfaceText))).length,
              endChar: Array.from(text.slice(0, text.indexOf(surfaceText) + surfaceText.length))
                .length,
            })),
          },
          crypto.randomUUID(),
        ),
        nativeVaultReducer,
      );
    }),
  );
  const approve = (proposalId: string) =>
    api.send(api.path + "/scores/approve", "POST", { proposalId });
  const propose = await api.send(api.path + "/scores/propose", "POST", { calculatorId: "curb-65" });
  expect(propose.status).toBe(200);
  const [old] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(await propose.json());
  if (!old) throw new Error("Missing score");
  expect(old).toMatchObject({
    kind: "computable",
    numericScore: 2,
    engineStamp: { engine: "medcalc-lean" },
  });
  expect(old.pendingReview?.map((item) => item.uncertaintyId).toSorted()).toEqual(["fr", "pas"]);
  const refresh = async (proposalId: string) => {
    const response = await api.send(api.path + "/scores/review", "POST", { proposalId });
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(ScoreProposalCard)(await response.json());
  };
  expect((await approve(old.proposalId)).status).toBe(409);
  expect(
    (
      await api.send(api.path + "/uncertainties/polar", "PATCH", {
        status: "replaced_with_alternative",
        chosenText: "insegura",
        reviewTimeMs: 1350,
      })
    ).status,
  ).toBe(200);

  expect(
    (
      await api.send(api.path + "/uncertainties/fr", "PATCH", {
        status: "replaced_with_alternative",
        chosenText: "22",
        reviewTimeMs: 1300,
      })
    ).status,
  ).toBe(200);
  const next = await refresh(old.proposalId);
  expect(next).toMatchObject({
    kind: "computable",
    numericScore: 1,
    engineStamp: { engine: "medcalc-lean" },
    fields: { respiratoryRate: { state: "Confirmed", value: 22 } },
    pendingReview: [{ uncertaintyId: "pas" }],
  });
  expect(next.proposalId).not.toBe(old.proposalId);
  expect(await refresh(old.proposalId)).toEqual(next);
  expect((await approve(next.proposalId)).status).toBe(409);
  expect(
    (
      await api.send(api.path + "/uncertainties/pas", "PATCH", {
        status: "edited_manual",
        chosenText: "85",
        reviewTimeMs: 1400,
      })
    ).status,
  ).toBe(200);
  const final = await refresh(next.proposalId);
  expect(await refresh(old.proposalId)).toEqual(final);
  expect(final).toMatchObject({
    kind: "computable",
    numericScore: 2,
    pendingReview: [],
    fields: {
      systolicBloodPressure: {
        state: "Confirmed",
        value: 85,
        evidence: { sourceKind: "clinician_input", sourceId: "pas" },
      },
    },
  });
  expect(
    (await api.clinicalFacts()).filter((f) => f.content.type === "AcceptedScoreFact.v1"),
  ).toHaveLength(0);
  expect(await (await api.send(api.path + "/audio-review/telemetry")).json()).toMatchObject({
    replacedCount: 2,
    editedCount: 1,
    avgReviewTimeMs: 1350,
  });
  expect((await approve(final.proposalId)).status).toBe(201);
  expect((await approve(old.proposalId)).status).toBe(409);
  expect(model.doGenerateCalls).toHaveLength(1);
  expect(
    (
      await api.send(api.path + "/uncertainties/outro", "PATCH", {
        status: "edited_manual",
        chosenText: "FR 12",
        reviewTimeMs: 1000,
      })
    ).status,
  ).toBe(200);
  const clinicalChange = await api.send(api.path + "/scores/review", "POST", {
    proposalId: old.proposalId,
  });
  expect(clinicalChange.status).toBe(409);
  expect(await clinicalChange.json()).toMatchObject({
    error: "A revisão alterou outra fonte do escore. Gere uma nova proposta.",
  });

  expect(
    (
      await api.send("/api/consultations/" + api.consultation.id, "PATCH", {
        expectedUpdatedAt: api.consultation.updatedAt,
        assessment: "Nova informação clínica.",
      })
    ).status,
  ).toBe(200);
  expect(
    (await api.send(api.path + "/scores/review", "POST", { proposalId: old.proposalId })).status,
  ).toBe(409);
});

test("a lab correction invalidates a computed proposal and a partial approval in flight", async () => {
  const common = [
    confirmed("mode", "curb-65", "CURB-65"),
    confirmed("respiratoryRate", 22, "FR 22"),
    confirmed("systolicBloodPressure", 120, "PAS 120"),
    confirmed("diastolicBloodPressure", 70, "PAD 70"),
    confirmed("ageYears", 70, "idade 70"),
    { ...confirmed("urea", { value: 5, unit: "mmol-l" }, "Ureia: 5 mmol/L"), sourceIndex: 2 },
  ];
  const api = await setup({
    models: {
      models: {
        score_extractor: responses(
          {
            fields: [
              ...common,
              {
                field: "confusion",
                state: "ExplicitlyDenied",
                sourceIndex: 3,
                excerpt: "Nega confusão",
              },
            ],
          },
          { fields: common },
        ),
      },
    },
  });
  expect(
    (
      await api.send("/api/consultations/" + api.consultation.id, "PATCH", {
        expectedUpdatedAt: api.consultation.updatedAt,
        reasonForEncounter: "CURB-65. FR 22; PAS 120; PAD 70; idade 70.",
      })
    ).status,
  ).toBe(200);
  const labs = "/api/patients/" + api.patient.id + "/labs";
  const lab = Schema.decodeUnknownSync(VersionedEncounterLabResult)(
    await (
      await api.send(labs, "POST", {
        analyte: "Ureia",
        value: 5,
        unit: "mmol/L",
        measuredAt: "2020-01-01T12:00:00Z",
      })
    ).json(),
  );
  const { id, name, role } = api.actor;
  await api.inVault((vault) =>
    Effect.sync(() => {
      vault.append(
        prepareTranscriptFinal(
          { id, name, role },
          {
            factType: "transcript_final",
            patientId: api.patient.id,
            encounterId: api.consultation.id,
            turnId: crypto.randomUUID(),
            streamId: crypto.randomUUID(),
            sequence: 0,
            text: "Nega confusão.",
            speaker: "unknown",
            startedAtMs: 0,
            endedAtMs: 1200,
            recordedAt: new Date().toISOString(),
            diarizationReconciled: false,
            segment: { id: "1-1", speakerId: "1", revision: 1 },
          },
          crypto.randomUUID(),
        ),
        nativeVaultReducer,
      );
    }),
  );
  const propose = async () =>
    Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(
      await (
        await api.send(api.path + "/scores/propose", "POST", { calculatorId: "curb-65" })
      ).json(),
    );
  const [complete] = await propose();
  const [partial] = await propose();
  if (complete?.kind !== "computable" || partial?.kind !== "partial")
    throw new Error("Expected both kinds of CURB-65 proposal");
  expect(complete.numericScore).toBe(1);
  expect(partial.missingFields).toEqual(["confusion"]);
  const adapter = await api.runtime.runPromise(MedCalcService);
  const evaluate = adapter.evaluate.bind(adapter);
  const evaluated = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const paused = spyOn(adapter, "evaluate").mockImplementation(async (...args) => {
    const output = await evaluate(...args);
    evaluated.resolve();
    await release.promise;
    return output;
  });
  try {
    const approval = api.send(api.path + "/scores/approve", "POST", {
      proposalId: partial.proposalId,
      fields: {
        confusion: {
          state: "ExplicitlyDenied",
          evidence: { sourceKind: "clinician_input", sourceId: partial.proposalId },
        },
      },
    });
    await Promise.race([
      evaluated.promise,
      approval.then(() => {
        throw new Error("Approval returned before native evaluation");
      }),
    ]);
    expect(
      (
        await api.send(labs + "/" + lab.id, "PATCH", {
          expectedRevision: lab.revision,
          expectedSourceHead: lab.sourceHead,
          value: 11,
          reason: "Correção sintética do laudo",
        })
      ).status,
    ).toBe(200);
    release.resolve();
    expect((await approval).status).toBe(409);
    expect(
      (await api.send(api.path + "/scores/approve", "POST", { proposalId: complete.proposalId }))
        .status,
    ).toBe(409);
    expect(
      await (await api.send("/api/patients/" + api.patient.id + "/longitudinal")).json(),
    ).toMatchObject({ acceptedScores: [] });
  } finally {
    release.resolve();
    paused.mockRestore();
  }
}, 15_000);

test("consented audio becomes a durable document, survives snapshot restore and preserves the encoded bytes", async () => {
  const api = await setup({
    audio: { transcription: () => ({ recognize: ({ frames }) => Stream.drain(frames) }) },
  });
  expect((await api.send("/api/settings/ai", "PUT", { stt: provider })).status).toBe(200);
  const consentBytes = Buffer.from("%PDF-1.7\nSynthetic test document\n%%EOF");
  const response = await api.send("/api/patient-documents", "POST", {
    patientId: api.patient.id,
    consultationId: api.consultation.id,
    documentType: "recording_consent",
    title: "Synthetic consent fixture",
    fileName: "consent.pdf",
    mimeType: "application/pdf",
    sizeBytes: consentBytes.length,
    contentBase64: consentBytes.toString("base64"),
  });
  expect(response.status).toBe(201);
  const consentId = (await response.json()).patientDocument.id;
  const client = await api.open();
  client.send("join", { clientId: 1234, deviceKind: "desktop" });
  await reaches(() => client.binary.length, 2);
  const config = {
    sampleRateHz: 16000,
    channels: 1,
    encoding: "pcm_s16le",
    frameDurationMs: 250,
    ttlSeconds: 300,
  };
  client.send("audio.start", {
    streamId: crypto.randomUUID(),
    config: {
      ...config,
      archive: {
        consentDocumentId: crypto.randomUUID(),
        format: "opus-16",
        attested: true,
        retention: { mode: "indefinite", justification: "Preservação clínica sintética" },
      },
    },
  });
  await reaches(() => client.events.some(({ type }) => type === "error"), true);
  const streamId = crypto.randomUUID();
  client.send("audio.start", {
    streamId,
    config: {
      ...config,
      archive: {
        consentDocumentId: consentId,
        format: "opus-16",
        attested: true,
        retention: { mode: "indefinite", justification: "Preservação clínica sintética" },
      },
    },
  });
  await reaches(
    () =>
      client.events.some(
        ({ type, payload }) => type === "audio.ack" && payload?.["lastAckedSequence"] === -1,
      ),
    true,
  );
  const frame = Buffer.alloc(8041, 55);
  frame[0] = 4;
  frame.write(streamId, 1, "ascii");
  frame.writeUInt32BE(0, 37);
  client.socket.send(frame);
  await reaches(
    () =>
      client.events.some(
        ({ type, payload }) => type === "audio.ack" && payload?.["lastAckedSequence"] === 0,
      ),
    true,
  );
  client.send("audio.stop", { streamId });
  await reaches(() => client.events.some(({ type }) => type === "audio.stopped"), true);
  const documents = await (
    await api.send("/api/patient-documents?patientId=" + api.patient.id)
  ).json();
  const archived = documents.patientDocuments.find(
    (item: { documentType: string }) => item.documentType === "consultation_audio",
  );
  expect(archived.audioArchive).toMatchObject({
    consentDocumentId: consentId,
    format: "opus-16",
    retention: { mode: "indefinite", justification: "Preservação clínica sintética" },
    pcmBytes: 8000,
  });
  const archivePath = "/api/patient-documents/" + archived.id;
  const patch = (body: object) => api.send(archivePath, "PATCH", body);
  const reason = "Preservação de evidência sintética";
  const review = {
    action: "retention",
    expectedUpdatedAt: archived.updatedAt,
    requestId: crypto.randomUUID(),
    reason,
    retention: { mode: "review", reviewDate: "2099-01-01", justification: reason },
  };
  const revised = await patch(review);
  expect(revised.status).toBe(200);
  const revisedDocument = (await revised.json()).patientDocument;
  expect(revisedDocument.archiveGovernance).toEqual({
    retention: review.retention,
    legalHold: null,
  });
  expect(revisedDocument.audioArchive).toEqual(archived.audioArchive);
  expect((await patch(review)).status).toBe(200);
  expect((await patch({ ...review, requestId: crypto.randomUUID() })).status).toBe(409);
  const snapshotBeforeHold = await api.adminSend("/api/vault/snapshots", "POST", {
    requestId: crypto.randomUUID(),
  });
  expect(snapshotBeforeHold.status).toBe(202);
  const snapshotJobId = (await snapshotBeforeHold.json()).jobId;
  await reaches(
    async () => (await (await api.adminSend("/api/jobs/" + snapshotJobId)).json()).job.status,
    "succeeded",
  );
  const oldArtifact = (await (await api.adminSend("/api/jobs/" + snapshotJobId)).json()).job.result
    .artifactId;
  const held = await patch({
    action: "place-hold",
    expectedUpdatedAt: revisedDocument.updatedAt,
    requestId: crypto.randomUUID(),
    reason,
  });
  expect(held.status).toBe(200);
  const heldDocument = (await held.json()).patientDocument;
  expect(heldDocument.archiveGovernance.legalHold.reason).toBe(reason);
  const blocked = await api.adminSend("/api/vault/restore/preflight", "POST", {
    requestId: crypto.randomUUID(),
    artifactId: oldArtifact,
    passphrase: nativeSyntheticPassphrase,
  });
  expect(blocked.status).toBe(202);
  const blockedId = (await blocked.json()).jobId;
  await reaches(
    async () => (await (await api.adminSend("/api/jobs/" + blockedId)).json()).job.status,
    "failed",
  );
  expect((await (await api.adminSend("/api/jobs/" + blockedId)).json()).job.error).toContain(
    "preservação legal",
  );
  const changedWhileHeld = await patch({
    ...review,
    expectedUpdatedAt: heldDocument.updatedAt,
    requestId: crypto.randomUUID(),
    retention: { mode: "indefinite", justification: reason },
  });
  expect(changedWhileHeld.status).toBe(200);
  const changedDocument = (await changedWhileHeld.json()).patientDocument;
  expect(changedDocument.archiveGovernance.legalHold).toEqual(
    heldDocument.archiveGovernance.legalHold,
  );
  const released = await patch({
    action: "release-hold",
    expectedUpdatedAt: changedDocument.updatedAt,
    requestId: crypto.randomUUID(),
    reason,
  });
  expect(released.status).toBe(200);
  expect((await released.json()).patientDocument.archiveGovernance.legalHold).toBeNull();
  const file = await api.send(archivePath + "/file");
  expect(file.status).toBe(200);
  const bytes = Buffer.from(await file.arrayBuffer());
  expect(bytes.subarray(0, 4).toString()).toBe("OggS");
  expect(bytes.length).toBeLessThan(8000);
  await api.inVault((vault) =>
    Effect.promise(async () => {
      expect(vault.blobInfo(archived.id).retentionPolicy).toBe("durable");
      const directory = join(api.directory, "archive-test");
      mkdirSync(directory);
      const { publishSnapshot, restoreSnapshot, openVault } = await import("@pluma/vault-store");
      const { validateNativeGraph } = await import("@pluma/projections/integrity");
      validateNativeGraph(vault);
      const snapshot = await publishSnapshot(vault, directory, directory, { repository: true });
      const restoredPath = join(directory, "restored.plumavault");
      await restoreSnapshot(snapshot.path, nativeSyntheticPassphrase, restoredPath);
      const restored = await openVault(restoredPath, nativeSyntheticPassphrase);
      try {
        validateNativeGraph(restored);
        expect(restored.readBlob(archived.id)).toEqual(bytes);
        expect(() => restored.blobInfo(streamId)).toThrow();
      } finally {
        restored.close();
      }
    }),
  );
}, 30000);

test("native scoped capture drains a PCM burst in order, streams an interim without a row, persists one final, then queues reconciliation", async () => {
  const finishRecognition = Promise.withResolvers<void>();
  const secondPass = Promise.withResolvers<void>();
  const transcript = "TRANSCRIÇÃO SINTÉTICA 9f003";
  const api = await setup({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          Stream.concat(
            Stream.map(
              frames,
              () =>
                ({
                  kind: "interim",
                  text: transcript,
                  speaker: "unknown",
                  startedAtMs: 0,
                  updatedAtMs: 250,
                }) as const,
            ),
            Stream.fromEffect(
              Effect.promise(() => finishRecognition.promise).pipe(
                Effect.as({
                  kind: "final" as const,
                  text: transcript,
                  speaker: "unknown" as const,
                  startedAtMs: 0,
                  endedAtMs: 250,
                }),
              ),
            ),
          ),
      }),
      diarize: async (_provider, wave, [turn], signal) => {
        expect(Buffer.from(wave.subarray(0, 4)).toString()).toBe("RIFF");
        await Promise.race([
          secondPass.promise,
          new Promise<void>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
          ),
        ]);
        return turn ? [{ turnId: TranscriptTurnId.make(turn.turnId), speaker: "patient" }] : [];
      },
    },
    models: {
      models: {
        scribe: responses({ sections: [] }),
        score_router: responses({ ids: [] }),
        rx_selector: responses({ ids: [] }),
      },
    },
  });
  const file = join(api.directory, "clinic.plumavault");
  const db = new Database(file, { readonly: true });
  const count = () =>
    db.query<{ total: number }, []>("SELECT count(*) AS total FROM clinical_facts").get()?.total ??
    -1;
  try {
    const settings = await api.send("/api/settings/ai", "PUT", {
      stt: { ...provider, apiKey: "SYNTH_AUDIO_KEY" },
    });
    expect(settings.status).toBe(200);
    expect(await settings.json()).toEqual({ stt: { ...provider, hasApiKey: true } });
    expect(await (await api.send("/api/settings/ai")).json()).toEqual({
      stt: { ...provider, hasApiKey: true },
    });
    const settingsFact = (await api.clinicalFacts()).find(
      ({ content }) => content.type === "ClinicianAiSettingsUpdated.v1",
    );
    expect(settingsFact).toBeDefined();
    expect(JSON.stringify(settingsFact?.content)).not.toContain("SYNTH_AUDIO_KEY");
    const reader = await api.open();
    reader.send("join", { clientId: 123, deviceKind: "desktop" });
    await reaches(() => reader.binary.length, 2);
    const issued = await api.send(api.path + "/capture-session", "POST", {});
    expect(issued.status).toBe(201);
    const { token } = Schema.decodeUnknownSync(EncounterCaptureSession)(await issued.json());
    const otherPatient = await api.registerPatient("52998224725");
    const started = await api.send("/api/consultations/start", "POST", {
      aiPreference: "informed",
      patientId: otherPatient.id,
    });
    expect(started.status).toBe(201);
    const other = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
    await expect(api.open({ token, id: other.consultation.id })).rejects.toThrow(/401/u);
    const capture = await api.open({ token });
    capture.send("join", { clientId: 456, deviceKind: "mobile" });
    await reaches(() => capture.binary.length, 2);
    const draft = new Y.Doc();
    try {
      draft.getText("note").insert(0, "Nota pareada.");
      capture.socket.send(Buffer.concat([Buffer.from([3]), Y.encodeStateAsUpdate(draft)]));
      await reaches(() => reader.binary.some((frame) => frame[0] === 3), true);
    } finally {
      draft.destroy();
    }
    const streamId = crypto.randomUUID();
    const before = count();
    capture.send("audio.start", {
      streamId,
      config: {
        sampleRateHz: 16000,
        channels: 1,
        encoding: "pcm_s16le",
        frameDurationMs: 500,
        ttlSeconds: 300,
      },
    });
    await reaches(
      () =>
        capture.events.some(
          ({ type, payload }) => type === "audio.ack" && payload?.["lastAckedSequence"] === -1,
        ),
      true,
    );
    const frameBytes = 16_000;
    const frame = Buffer.alloc(41 + frameBytes, 55);
    frame[0] = 4;
    frame.write(streamId, 1, "ascii");
    frame.writeUInt32BE(1, 37);
    capture.socket.send(frame);
    await reaches(
      () =>
        capture.events.some(
          ({ type, payload }) =>
            type === "error" && payload?.["code"] === "AudioStreamSequenceError",
        ),
      true,
    );
    // Replay a burst longer than the server's inbound queue and require ordered delivery.
    const chunks = Array.from({ length: 40 }, (_, sequence) =>
      Buffer.alloc(frameBytes, sequence + 1),
    );
    for (const [sequence, chunk] of chunks.entries()) {
      frame.writeUInt32BE(sequence, 37);
      chunk.copy(frame, 41);
      capture.socket.send(frame);
    }
    const acknowledgments = () =>
      capture.events
        .filter(({ type }) => type === "audio.ack")
        .map(({ payload }) => payload?.["lastAckedSequence"]);
    await reaches(() => acknowledgments().length, chunks.length + 1);
    expect(acknowledgments()).toEqual([-1, ...chunks.keys()]);
    await reaches(
      () =>
        reader.events.some(
          ({ type, payload }) => type === "transcript" && payload?.["kind"] === "interim",
        ),
      true,
    );
    expect(count()).toBe(before);
    const stagingName = readdirSync(api.directory).find((name) => name.startsWith("pluma-audio-"));
    if (!stagingName) throw new Error("Missing encrypted audio stage");
    const staging = join(api.directory, stagingName);
    const [stagedFile] = readdirSync(staging);
    if (!stagedFile) throw new Error("Missing staged PCM");
    expect(readFileSync(join(staging, stagedFile)).includes(frame.subarray(41))).toBe(false);
    capture.send("audio.stop", { streamId });
    capture.send("ping", {});
    await reaches(() => capture.events.some(({ type }) => type === "pong"), true);
    expect(capture.events.some(({ type }) => type === "audio.stopped")).toBe(false);
    finishRecognition.resolve();
    await reaches(() => capture.events.some(({ type }) => type === "audio.stopped"), true);
    await reaches(
      () =>
        reader.events.filter(
          ({ type, payload }) => type === "transcript" && payload?.["kind"] === "final",
        ).length,
      1,
    );
    expect(capture.events.filter(({ type }) => type === "transcript")).toEqual(
      reader.events.filter(({ type }) => type === "transcript"),
    );
    expect(
      await api.inVault((vault) =>
        Effect.sync(() => {
          const recorded: string[] = [];
          vault.visitFacts((fact) => {
            if (fact.content.type === "TranscriptFinal.v1") recorded.push(fact.header.factId);
          });
          const blob = vault.blobInfo(streamId);
          return {
            recorded,
            blob,
            exactPcm: vault.readBlob(streamId).equals(Buffer.concat(chunks)),
          };
        }),
      ),
    ).toMatchObject({
      recorded: [expect.any(String)],
      blob: {
        retentionPolicy: "ephemeral_audio",
        ttlSeconds: 300,
        bytes: frameBytes * chunks.length,
      },
      exactPcm: true,
    });
    expect(readFileSync(file + "-wal").includes(transcript)).toBe(false);
    expect(readdirSync(staging)).toHaveLength(0);
    const jobs = await api.runtime.runPromise(
      Effect.flatMap(NativeJobsService, (service) => service.list(api.actor)),
    );
    expect(jobs.map(({ type }) => type)).toEqual(
      expect.arrayContaining(["encounter.diarization", "encounter.proposals"]),
    );
    secondPass.resolve();
    await reaches(
      async () => (await (await api.send(api.path + "/transcripts")).json())[0]?.speaker,
      "patient",
    );
    const turnsPath = api.path + "/transcripts";
    const [original] = await (await api.send(turnsPath)).json();
    const correction = await api.send(turnsPath + "/" + original.turnId, "PATCH", {
      speaker: "companion",
    });
    expect(correction.status).toBe(200);
    expect(await correction.json()).toEqual({ ...original, speaker: "companion" });
    expect(await (await api.send(turnsPath)).json()).toEqual([
      { ...original, speaker: "companion" },
    ]);
    await reaches(() => reader.events.some(({ type }) => type === "proposal"), true);
    expect(capture.events.some(({ type }) => type === "proposal")).toBe(false);
    const closed = Promise.withResolvers<number>();
    capture.socket.once("close", closed.resolve);
    expect((await api.send("/api/auth/sign-out", "POST", {})).status).toBe(200);
    const timeout = AbortSignal.timeout(2500);
    const revoked = new Promise<never>((_, reject) =>
      timeout.addEventListener("abort", () => reject(timeout.reason), { once: true }),
    );
    expect(await Promise.race([closed.promise, revoked])).toBe(1008);
    expect(
      await api.inVault((vault) =>
        Effect.sync(
          () => vault.purgeExpiredBlobs({ now: new Date(Date.now() + 301_000) }).purgedBlobIds,
        ),
      ),
    ).toContain(streamId);
  } finally {
    finishRecognition.resolve();
    secondPass.resolve();
    db.close();
  }
}, 20_000);

async function sendQrFixtureFrame(api: Awaited<ReturnType<typeof setup>>, expiresAt: number) {
  const session = await api.inVault((vault) =>
    Effect.sync(() => readVaultSession(vault, new Headers({ cookie: api.clinicianCookie }))),
  );
  if (!session) throw new Error("Missing clinician session");
  const { token } = await api.runtime.runPromise(
    Effect.flatMap(EncounterCollaboration, (service) =>
      service.captureSession(api.actor, session.sessionId, expiresAt, api.consultation.id),
    ),
  );
  const capture = await api.open({ token });
  capture.send("join", { clientId: 9876, deviceKind: "mobile" });
  await reaches(() => capture.binary.length, 2);
  const streamId = crypto.randomUUID();
  capture.send("audio.start", {
    streamId,
    config: {
      sampleRateHz: 16000,
      channels: 1,
      encoding: "pcm_s16le",
      frameDurationMs: 250,
      ttlSeconds: 300,
    },
  });
  await reaches(() => capture.events.some(({ type }) => type === "audio.ack"), true);
  const pcm = readFileSync(
    new URL("../../local-ai/portable/speech-test.pcm", import.meta.url),
  ).subarray(0, 8000);
  const frame = Buffer.concat([Buffer.alloc(41), pcm]);
  frame[0] = 4;
  frame.write(streamId, 1, "ascii");
  frame.writeUInt32BE(0, 37);
  capture.socket.send(frame);
  await reaches(
    () =>
      capture.events.some(
        ({ type, payload }) => type === "audio.ack" && payload?.lastAckedSequence === 0,
      ),
    true,
  );
  return { capture, streamId, pcm };
}

test("an expired capture grant finalizes the audio already accepted by the hub", async () => {
  const text = "Final sintético após o fim da captura.";
  const observed = Promise.withResolvers<void>();
  const api = await setup({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          Stream.concat(
            Stream.drain(Stream.tap(frames, () => Effect.sync(() => observed.resolve()))),
            // The recognizer consumed the original frame under a live grant. Closing
            // its input releases the final; this sends no more PCM to a provider.
            Stream.succeed({
              kind: "final",
              text,
              speaker: "unknown",
              startedAtMs: 0,
              endedAtMs: 250,
            }),
          ),
      }),
    },
  });
  expect((await api.send("/api/settings/ai", "PUT", { stt: provider })).status).toBe(200);
  const actualNow = Date.now;
  const expires = actualNow() + 60_000;
  const { capture, streamId, pcm } = await sendQrFixtureFrame(api, expires);
  await observed.promise;
  const transcripts = async () => await (await api.send(api.path + "/transcripts")).json();
  expect(await transcripts()).toEqual([]);
  using clock = spyOn(Date, "now");
  clock.mockImplementation(() => actualNow() + 60_001);
  await reaches(async () => (await transcripts())[0]?.text, text);
  expect(await transcripts()).toMatchObject([
    { text, encounterId: api.consultation.id, audioBlobId: streamId },
  ]);
  expect(
    await api.inVault((vault) => Effect.sync(() => vault.readBlob(streamId).equals(pcm))),
  ).toBe(true);
  expect(capture.events.some(({ type }) => type === "transcript")).toBe(false);
}, 30000);

test("an expired capture grant drops a late interim preview without losing the final turn", async () => {
  const interimText = "Prévia efêmera após o fim da captura.";
  const finalText = "Final persistido após prévia expirada.";
  const observed = Promise.withResolvers<void>();
  const api = await setup({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          Stream.concat(
            Stream.drain(Stream.tap(frames, () => Effect.sync(() => observed.resolve()))),
            Stream.fromIterable([
              {
                kind: "interim" as const,
                text: interimText,
                speaker: "unknown" as const,
                segment: { id: "seg-expired", speakerId: "spk-0", revision: 0 },
                startedAtMs: 0,
                updatedAtMs: 200,
              },
              {
                kind: "final" as const,
                text: finalText,
                speaker: "unknown" as const,
                segment: { id: "seg-expired", speakerId: "spk-0", revision: 1 },
                startedAtMs: 0,
                endedAtMs: 250,
              },
            ]),
          ),
      }),
    },
  });
  expect((await api.send("/api/settings/ai", "PUT", { stt: provider })).status).toBe(200);
  const reader = await api.open();
  reader.send("join", { clientId: 9878, deviceKind: "desktop" });
  await reaches(() => reader.binary.length, 2);
  const actualNow = Date.now;
  const expires = actualNow() + 60_000;
  const { capture, streamId, pcm } = await sendQrFixtureFrame(api, expires);
  await observed.promise;
  const transcripts = async () => await (await api.send(api.path + "/transcripts")).json();
  expect(await transcripts()).toEqual([]);
  using clock = spyOn(Date, "now");
  clock.mockImplementation(() => actualNow() + 60_001);
  await reaches(async () => (await transcripts())[0]?.text, finalText);
  await reaches(
    () =>
      reader.events.some(
        ({ type, payload }) =>
          type === "transcript" && payload?.["kind"] === "final" && payload?.["text"] === finalText,
      ),
    true,
  );
  expect(await transcripts()).toMatchObject([
    { text: finalText, encounterId: api.consultation.id, audioBlobId: streamId },
  ]);
  expect(
    await api.inVault((vault) => Effect.sync(() => vault.readBlob(streamId).equals(pcm))),
  ).toBe(true);
  expect(
    reader.events.some(
      ({ type, payload }) => type === "transcript" && payload?.["kind"] === "interim",
    ),
  ).toBe(false);
  expect(
    reader.events.some(
      ({ type, payload }) =>
        type === "proposal.generation" && payload?.["status"] === "transcription_failed",
    ),
  ).toBe(false);
  expect(capture.events.some(({ type }) => type === "transcript")).toBe(false);
}, 30000);

test("an expired capture grant seals buffered audio without sending it to Whisper and reports incomplete transcription", async () => {
  const received: string[] = [];
  const receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const media = (await request.formData()).get("file");
      if (!(media instanceof Blob) || media.size !== 8044)
        return new Response(null, { status: 400 });
      received.push(new URL(request.url).pathname);
      return Response.json({ text: "Retorno do receptor autorizado." });
    },
  });
  try {
    const api = await setup({ audio: { diarize: async () => null } });
    expect(
      (
        await api.send("/api/settings/ai", "PUT", {
          stt: { ...provider, baseUrl: receiver.url.origin + "/v1" },
        })
      ).status,
    ).toBe(200);
    const actualNow = Date.now;
    const expires = actualNow() + 60_000;
    const positive = await sendQrFixtureFrame(api, expires);
    positive.capture.send("audio.stop", { streamId: positive.streamId });
    const transcripts = async () => await (await api.send(api.path + "/transcripts")).json();
    await reaches(async () => (await transcripts())[0]?.text, "Retorno do receptor autorizado.");
    await reaches(() => positive.capture.events.some(({ type }) => type === "audio.stopped"), true);
    expect(received).toEqual(["/v1/inference"]);
    positive.capture.socket.terminate();

    const reader = await api.open();
    reader.send("join", { clientId: 9877, deviceKind: "desktop" });
    await reaches(() => reader.binary.length, 2);
    const denied = await sendQrFixtureFrame(api, expires);
    // Whisper has not accumulated a full inference window. Auto-finalization would
    // need its first POST; the clinician sees the incomplete state instead.
    using clock = spyOn(Date, "now");
    clock.mockImplementation(() => actualNow() + 60_001);
    await reaches(
      () =>
        reader.events.some(
          ({ type, payload }) =>
            type === "proposal.generation" && payload?.status === "transcription_failed",
        ),
      true,
    );
    expect(received).toEqual(["/v1/inference"]);
    expect(await transcripts()).toMatchObject([
      { audioBlobId: positive.streamId, text: "Retorno do receptor autorizado." },
    ]);
    expect(
      await api.inVault((vault) =>
        Effect.sync(() => vault.readBlob(denied.streamId).equals(denied.pcm)),
      ),
    ).toBe(true);
    expect(
      denied.capture.events.some(
        ({ type }) => type === "transcript" || type === "proposal.generation",
      ),
    ).toBe(false);
  } finally {
    await receiver.stop(true);
  }
}, 30000);

test("audio is accepted and sealed before Nemotron has GPU capacity", async () => {
  const directory = mkdtempSync(join(tmpdir(), "pluma-nemotron-capacity-"));
  const capacity = Promise.withResolvers<void>();
  try {
    for (const model of ["nemotron-3.5-asr-streaming-0.6b", "Nemotron-3-Diarization"]) {
      const path = join(directory, "models", model);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, "model_config.yaml"), "");
      writeFileSync(join(path, "model_weights.ckpt"), "");
    }
    const sidecarPath = join(directory, "sidecar.py");
    writeFileSync(sidecarPath, "");
    const api = await setup({
      audio: {
        resolveNemotronInstallation: () => ({
          python: process.execPath,
          models: join(directory, "models"),
        }),
        sidecarPath,
        resolveNemotronVramMib: () => Effect.promise(() => capacity.promise).pipe(Effect.as(3500)),
      },
      gpu: {
        handoffTimeoutMs: 35,
        readVram: () => Effect.succeed({ freeMib: 1334, totalMib: 12282 }),
      },
    });
    expect((await api.send("/api/settings/ai", "PUT", { stt: { kind: "nemotron" } })).status).toBe(
      200,
    );
    const client = await api.open();
    client.send("join", { clientId: 123, deviceKind: "desktop" });
    await reaches(() => client.binary.length, 2);
    const streamId = crypto.randomUUID();
    client.send("audio.start", {
      streamId,
      config: {
        sampleRateHz: 16000,
        channels: 1,
        encoding: "pcm_s16le",
        frameDurationMs: 250,
        ttlSeconds: 300,
      },
    });
    const acked = (sequence: number) =>
      client.events.some(
        ({ type, payload }) => type === "audio.ack" && payload?.["lastAckedSequence"] === sequence,
      );
    await reaches(() => acked(-1), true);
    const frame = Buffer.alloc(41 + 8000, 55);
    frame[0] = 4;
    frame.write(streamId, 1, "ascii");
    frame.writeUInt32BE(0, 37);
    client.socket.send(frame);
    await reaches(() => acked(0), true);
    client.send("audio.stop", { streamId });
    capacity.resolve();
    await reaches(() => client.events.some(({ type }) => type === "audio.stopped"), true);
    expect(client.events.find(({ type }) => type === "audio.stopped")?.payload).toMatchObject({
      streamId,
      warning: expect.stringContaining("transcrição"),
    });
    expect(await api.inVault((vault) => Effect.sync(() => vault.readBlob(streamId)))).toEqual(
      frame.subarray(41),
    );
  } finally {
    capacity.resolve();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a local OpenAI-compatible STT ends a turn at a pause and keeps final turns when diarization returns 404 or 501", async () => {
  let diarizationStatus = 404;
  const seen: { path: string; samples?: number }[] = [];
  const stt = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("Authorization") !== "Bearer SYNTH_STT_LOCAL_ONLY")
        return new Response(null, { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === "/v1/inference") {
        seen.push({ path });
        return new Response(null, { status: 404 });
      }
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return new Response(null, { status: 400 });
      seen.push({ path, samples: (file.size - 44) / 2 });
      if (path === "/v1/diarization") return new Response(null, { status: diarizationStatus });
      return Response.json({ text: "Turno sintético final." });
    },
  });
  try {
    const api = await setup({
      models: {
        models: {
          scribe: responses({ sections: [] }, { sections: [] }),
          score_extractor: responses({ fields: [] }, { fields: [] }),
          rx_selector: responses({ ids: [] }, { ids: [] }),
        },
        decisionModels: {
          score_router: {
            decide: (_state, questions) =>
              Effect.succeed(
                Object.fromEntries(
                  Object.keys(questions).map((key) => [
                    key,
                    {
                      type: "noul" as const,
                      noul: key === "respiratory-oxygenation" || key === "curb-65" ? 0.99 : 0.1,
                    },
                  ]),
                ),
              ),
          },
        },
      },
    });
    expect(
      (
        await api.send("/api/settings/ai", "PUT", {
          stt: { ...provider, baseUrl: stt.url.origin + "/v1", apiKey: "SYNTH_STT_LOCAL_ONLY" },
        })
      ).status,
    ).toBe(200);
    const completedJobIds = new Set<string>();
    for (const status of [404, 501] as const) {
      diarizationStatus = status;
      seen.length = 0;
      const consultation =
        status === 404
          ? api.consultation
          : Schema.decodeUnknownSync(consultationOutputSchema)(
              await (
                await api.send("/api/consultations/start", "POST", {
                  aiPreference: "informed",
                  patientId: (await api.registerPatient("52998224725")).id,
                })
              ).json(),
            ).consultation;
      const client = await api.open({ id: consultation.id });
      client.send("join", { clientId: 123, deviceKind: "desktop" });
      await reaches(() => client.binary.length, 2);
      const streamId = crypto.randomUUID();
      client.send("audio.start", {
        streamId,
        config: {
          sampleRateHz: 16000,
          channels: 1,
          encoding: "pcm_s16le",
          frameDurationMs: 250,
          ttlSeconds: 300,
        },
      });
      await reaches(() => client.events.some(({ type }) => type === "audio.ack"), true);
      const frame = Buffer.alloc(41 + 8000);
      frame[0] = 4;
      frame.write(streamId, 1, "ascii");
      for (let sequence = 0; sequence < 8; sequence++) {
        frame.writeUInt32BE(sequence, 37);
        frame.fill(sequence < 6 ? 12 : 0, 41);
        client.socket.send(frame);
      }
      await reaches(
        () =>
          client.events.some(
            ({ type, payload }) =>
              type === "transcript" &&
              payload?.["kind"] === "final" &&
              payload["endedAtMs"] === 2000,
          ),
        true,
      );
      client.send("audio.stop", { streamId });
      await reaches(() => client.events.some(({ type }) => type === "audio.stopped"), true);
      const jobs = await api.runtime.runPromise(
        Effect.flatMap(NativeJobsService, (service) =>
          Effect.gen(function* () {
            const queued = (yield* service.list(api.actor)).filter(
              ({ id }) => !completedJobIds.has(id),
            );
            return yield* Effect.forEach(queued, ({ id }) => service.await(api.actor, id));
          }),
        ),
      );
      for (const job of jobs) completedJobIds.add(job.id);
      expect(jobs).toHaveLength(2);
      expect(jobs.map(({ status: jobStatus }) => jobStatus)).toEqual(["succeeded", "succeeded"]);
      expect(jobs.find((job) => job.type === "encounter.proposals")?.result).toEqual({
        type: "proposals",
        scoreRouting: "evaluated",
      });
      const rejoined = await api.open({ id: consultation.id });
      rejoined.send("join", { clientId: 124, deviceKind: "desktop" });
      await reaches(() => rejoined.events.some(({ type }) => type === "proposal.generation"), true);
      expect(rejoined.events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: "proposal",
            payload: {
              kind: "score",
              proposal: expect.objectContaining({ calculatorId: "curb-65" }),
            },
          }),
          expect.objectContaining({
            type: "proposal.generation",
            payload: expect.objectContaining({ status: "ready", encounterId: consultation.id }),
          }),
        ]),
      );
      const transcript = await api.send("/api/encounters/" + consultation.id + "/transcripts");
      expect(await transcript.json()).toMatchObject([
        {
          text: "Turno sintético final.",
          speaker: "unknown",
          diarizationReconciled: false,
          startedAtMs: 0,
          endedAtMs: 2000,
        },
      ]);
      expect(seen).toEqual([
        { path: "/v1/inference" },
        { path: "/v1/audio/transcriptions", samples: 32000 },
        { path: "/v1/diarization", samples: 32000 },
      ]);
      client.socket.terminate();
    }
  } finally {
    await stt.stop(true);
  }
}, 20_000);

test("historical encounter proposals respect consultation date and admin/clinician Rx approval enforces RBAC and model validation", async () => {
  const api = await setup({
    models: {
      models: {
        rx_selector: responses(
          { ids: ["outpatient:cardiologia-e-vascular"] },
          { ids: ["fibrilacao-atrial-nao-valvar"] },
          { ids: ["outpatient:cardiologia-e-vascular"] },
          { ids: ["fibrilacao-atrial-nao-valvar"] },
          { ids: ["outpatient:pneumologia"] },
          { ids: ["crise-asmatica"] },
          { ids: ["outpatient:pneumologia"] },
          { ids: ["crise-asmatica"] },
          { invalid: true },
        ),
      },
    },
  });
  const registered = await api.send("/api/patients", "POST", {
    requestId: crypto.randomUUID(),
    demographics: {
      fullName: "Paciente Sintético Rx",
      documentId: "52998224725",
      dateOfBirth: "1940-11-24",
      sexGender: "male",
    },
  });
  expect(registered.status).toBe(201);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(await registered.json());
  const started = await api.send("/api/consultations/start", "POST", {
    aiPreference: "informed",
    patientId: patient.id,
  });
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await started.json());
  const note = await api.send("/api/consultations/" + consultation.id, "PATCH", {
    expectedUpdatedAt: consultation.updatedAt,
    consultationDate: "2020-11-23",
    clinicalReviewDate: "2020-11-23",
    clinicalReview: {
      pregnancy: "absent",
      unstableCreatinine: "absent",
      kidneyReplacementTherapy: "absent",
    },
    reasonForEncounter: "Avaliar anticoagulação na fibrilação atrial não valvar.",
  });
  expect(note.status).toBe(200);
  for (const [takenAt, vital] of [
    ["2020-11-22T12:00:00.000Z", { weightKg: 59, heightCm: 170 }],
    [
      new Date("2020-11-23T23:59:59.998").toISOString(),
      { bloodPressure: "120/80", heartRateBpm: 72, respiratoryRateBpm: 18 },
    ],

    ["2022-03-05T12:00:00.000Z", { weightKg: 48, heartRateBpm: 97 }],
  ] as const) {
    const result = await api.send("/api/vital-signs", "POST", {
      patientId: patient.id,
      consultationId: consultation.id,
      takenAt,
      ...vital,
    });
    expect(result.status).toBe(201);
  }
  const labsPath = "/api/patients/" + patient.id + "/labs";
  expect(
    (
      await api.send("/api/vital-signs", "POST", {
        patientId: patient.id,
        takenAt: new Date("2020-11-23T23:59:59.999").toISOString(),
        bloodPressure: "140/90",
      })
    ).status,
  ).toBe(201);
  const expectedLabs = [];
  for (const [measuredAt, value] of [
    [new Date("2020-11-23T23:59:59.999").toISOString(), 1.1],
    ["2022-03-05T12:00:00.000Z", 1.6],
  ] as const) {
    const command = {
      requestId: crypto.randomUUID(),
      consultationId: consultation.id,
      analyte: "creatinine",
      value,
      unit: "mg/dL",
      measuredAt,
    };
    const result = await api.send(labsPath, "POST", command);
    expect(result.status).toBe(201);
    const lab = await result.json();
    expect(lab).toMatchObject({ patientId: patient.id, consultationId: consultation.id, value });
    expect(await (await api.send(labsPath, "POST", command)).json()).toEqual(lab);
    expectedLabs.push(lab);
  }
  expect(await (await api.send(labsPath)).json()).toEqual(expectedLabs);
  const encounterPath = "/api/encounters/" + consultation.id;
  const suggested = await api.send(encounterPath + "/rx/propose", "POST", {});
  expect(suggested.status).toBe(200);
  const [proposal] = Schema.decodeUnknownSync(Schema.Array(PrescriptionProposal))(
    await suggested.json(),
  );
  expect(proposal).toMatchObject({
    blocked: false,
    medications: [{ dcb: "apixabana", dose: { value: 5, unit: "mg" } }],
  });
  const scribe = await api.send(encounterPath + "/scribe/propose", "POST", {});
  expect(scribe.status).toBe(200);
  const draft = await scribe.json();
  expect(draft.sections["exames laboratoriais"]).toBe(
    "Creatinina: 1.1 mg/dL (coleta: 2020-11-23T23:59:59.999Z)",
  );
  expect(draft.sections["sinais vitais"]).toBe(
    "PA: 120/80\nFC: 72 bpm\nFR: 18 irpm\nData da aferição: 2020-11-23T23:59:59.998Z",
  );
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "problem",
        label: "Lesão renal aguda",
      })
    ).status,
  ).toBe(201);
  const reevaluation = await api.send(encounterPath + "/rx/propose", "POST", {});
  expect(reevaluation.status).toBe(200);
  const [blocked] = Schema.decodeUnknownSync(Schema.Array(PrescriptionProposal))(
    await reevaluation.json(),
  );
  expect(blocked).toMatchObject({
    blocked: true,
    medications: [],
    alerts: expect.arrayContaining([
      expect.objectContaining({ code: "unstable_creatinine", severity: "blocking" }),
    ]),
  });
  if (!proposal) throw new Error("Expected renal proposal.");
  const blockedApproval = await prepareSyntheticAiReviewResponse(
    api.send,
    patient.id,
    consultation.id,
    {
      proposalId: proposal.proposalId,
      quantities: ["1 embalagem"],
    },
  );
  expect(blockedApproval.status).toBe(409);
  expect(await blockedApproval.json()).toMatchObject({ code: "PrescriptionSafetyBlockedError" });

  expect(
    (
      await api.send("/api/consultations/" + api.consultation.id, "PATCH", {
        expectedUpdatedAt: api.consultation.updatedAt,
        reasonForEncounter: "Avaliar crise asmática.",
      })
    ).status,
  ).toBe(200);
  const viewer = {
    name: "Leitor sintético",
    role: "viewer",
    email: "rx-viewer@example.invalid",
    password: "SYNTHETIC_RX_VIEWER_PASSWORD",
  };
  expect((await api.adminSend("/api/users", "POST", viewer)).status).toBe(201);
  const viewerLogin = await api.adminSend(
    "/api/auth/sign-in/password",
    "POST",
    { email: viewer.email, password: viewer.password },
    "",
  );
  expect(viewerLogin.status).toBe(200);
  const viewerCookie = viewerLogin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  const viewerResponse = await fetch(api.origin + api.path + "/rx/approve", {
    method: "POST",
    headers: { origin: api.origin, cookie: viewerCookie, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(viewerResponse.status).toBe(403);
  for (const send of [api.adminSend, api.send]) {
    const response = await send(api.path + "/rx/propose", "POST", {});
    expect(response.status).toBe(200);
    const [regimen] = Schema.decodeUnknownSync(Schema.Array(PrescriptionProposal))(
      await response.json(),
    );
    expect(regimen).toMatchObject({
      blocked: false,
      medications: [{ dcb: "sulfato de salbutamol" }, { dcb: "prednisona", conditional: true }],
    });
    if (!regimen) throw new Error("Expected asthma proposal");
    const protocolWarnings = regimen.alerts
      .filter(({ severity }) => severity === "warning")
      .map(({ message }) => message);
    expect(protocolWarnings.length).toBeGreaterThan(0);
    const prepare = (selectedMedications: readonly string[], quantities: readonly string[]) =>
      prepareSyntheticAiReviewResponse(send, api.patient.id, api.consultation.id, {
        proposalId: regimen.proposalId,
        selectedMedications,
        quantities,
      });
    expect((await prepare([], [])).status).toBe(400);
    expect((await prepare(["Não proposto"], ["1 embalagem"])).status).toBe(400);
    expect((await prepare(["sulfato de salbutamol"], [])).status).toBe(400);
    const review = await readSyntheticReviewResponse(
      await prepare(["sulfato de salbutamol"], ["1 embalagem"]),
    );
    const reviewedWarnings = syntheticReviewWarnings(review);
    expect(reviewedWarnings).toEqual(expect.arrayContaining(protocolWarnings));
    const requestId = crypto.randomUUID();
    const reason = "Alertas do protocolo revisados na consulta sintética";
    expect((await confirmSyntheticDocumentResponse(send, review, { requestId })).status).toBe(409);
    const approved = await confirmSyntheticDocumentResponse(send, review, {
      requestId,
      warningOverride: { acknowledged: true, reviewedWarnings, reason },
    });
    expect(approved.status).toBe(201);
    const issuedResult = Schema.decodeUnknownSync(confirmDocumentReviewResultSchema)(
      await approved.json(),
    );
    if (issuedResult.kind !== "prescription") throw new Error("Expected prescription");
    const issued = issuedResult.entity;
    expect(issued).toMatchObject({
      medications: [{ medicationName: "sulfato de salbutamol", quantity: "1 embalagem" }],
      interactionWarnings: reviewedWarnings,
    });
    const path = "/api/prescriptions/" + issued.id;
    const notesOnly = {
      expectedUpdatedAt: issued.updatedAt,
      ...(send === api.send && { medications: issued.medications }),
      notes: "Observação administrativa sintética",
    };
    const preview = await send(path + "/preview", "POST", notesOnly);
    expect(await preview.json()).toMatchObject({
      blocked: false,
      interactionWarnings: expect.arrayContaining(protocolWarnings),
      priorAcknowledgementReason: issued.warningAcknowledgementReason,
    });
    const amend = async (
      current: typeof issuedResult,
      medications = current.entity.medications,
      notes = current.entity.notes,
    ) =>
      prepareSyntheticDocument(send, {
        target: {
          operation: "amend",
          id: current.entity.id,
          expectedUpdatedAt: current.entity.updatedAt,
          expectedSourceHead: current.sourceHead,
        },
        editorScope: await readActiveSyntheticEditorScope(
          send,
          api.patient.id,
          api.consultation.id,
          "prescription",
        ),
        mode: "clinical_record",
        content: syntheticPrescriptionContent({ medications, notes }),
      });
    // Every changed content now requires an exact, fresh canonical review, including notes-only edits.
    expect((await send(path, "PATCH", notesOnly)).status).toBe(409);
    const noteReview = requireReviewableDocument(
      await amend(issuedResult, issued.medications, notesOnly.notes),
    );
    const newWarnings = syntheticReviewWarnings(noteReview);
    expect(newWarnings).toEqual(expect.arrayContaining(protocolWarnings));
    const editedResult = await confirmSyntheticDocument(send, noteReview, {
      requestId: crypto.randomUUID(),
      amendmentReason: "Observação administrativa revisada",
      warningOverride: { acknowledged: true, reviewedWarnings: newWarnings, reason },
    });
    if (editedResult.kind !== "prescription") throw new Error("Expected prescription");
    const edited = editedResult.entity;
    expect(edited).toMatchObject({
      interactionWarnings: newWarnings,
      warningAcknowledgementReason: reason,
    });
    expect(edited.issue?.previousSourceHead).toBe(issuedResult.sourceHead);
    const revisedQuantity = [{ ...edited.medications[0]!, quantity: "2 embalagens" }];
    const quantityReview = requireReviewableDocument(await amend(editedResult, revisedQuantity));
    expect(
      (
        await confirmSyntheticDocumentResponse(send, quantityReview, {
          requestId: crypto.randomUUID(),
          amendmentReason: "Revisão sintética da quantidade",
        })
      ).status,
    ).toBe(409);
    if (send === api.send) {
      expect(
        (
          await send("/api/patient-safety", "POST", {
            patientId: issued.patientId,
            category: "medication",
            label: "sulfato de salbutamol",
          })
        ).status,
      ).toBe(201);
      const blockedEdit = { ...notesOnly, expectedUpdatedAt: edited.updatedAt };
      const blockedPreview = await send(path + "/preview", "POST", blockedEdit);
      expect(await blockedPreview.json()).toMatchObject({
        blocked: true,
        alerts: expect.arrayContaining([expect.objectContaining({ severity: "blocking" })]),
      });
      const blockedReview = await amend(editedResult, edited.medications, notesOnly.notes);
      expect(blockedReview).toMatchObject({ status: "blocked", reviewId: null });
      const unknownReplacement = await amend(editedResult, [
        { ...edited.medications[0]!, medicationName: "Medicamento sintético distinto" },
      ]);
      expect(unknownReplacement).toMatchObject({ status: "blocked", reviewId: null });
      // A genuinely identified, distinct ingredient may leave the former protocol. Free text cannot.
      const replacementReview = requireReviewableDocument(
        await amend(editedResult, [
          {
            medicationName: "Paracetamol",
            dosage: "500 mg",
            route: "oral",
            frequency: "a cada 8 horas",
            duration: "3 dias",
            quantity: "1 caixa",
            instructions: "",
          },
        ]),
      );
      const replacementWarnings = syntheticReviewWarnings(replacementReview);
      const replacement = await confirmSyntheticDocument(send, replacementReview, {
        requestId: crypto.randomUUID(),
        amendmentReason: "Substituição sintética revisada",
        ...(replacementWarnings.length && {
          warningOverride: {
            acknowledged: true as const,
            reviewedWarnings: replacementWarnings,
            reason,
          },
        }),
      });
      expect(replacement.entity).toMatchObject({
        protocolId: null,
        interactionWarnings: replacementWarnings,
      });
      expect(replacementWarnings).not.toEqual(expect.arrayContaining(protocolWarnings));
      const history = await send("/api/revisions?entityType=prescription&entityId=" + issued.id);
      expect((await history.json()).revisions.at(-1)).toMatchObject({
        previousSnapshot: {
          interactionWarnings: newWarnings,
          warningAcknowledgementReason: reason,
          warningAcknowledgedAt: edited.warningAcknowledgedAt,
        },
        nextSnapshot: { interactionWarnings: replacementWarnings, protocolId: null },
      });
    }
  }
  const invalidModelResponse = await api.send(api.path + "/rx/propose", "POST", {});
  expect(invalidModelResponse.status).toBe(502);
  expect(await invalidModelResponse.json()).toMatchObject({
    error: "Falha ao obter uma resposta válida do modelo.",
  });
}, 25_000);

test("Rx uses the current renal result and reviewed pregnancy, and rejects newly contraindicated ciprofloxacin on approval", async () => {
  const diabetes = [
    { ids: ["outpatient:endocrinologia-e-eletrolitos"] },
    { ids: ["diabetes-tipo-2-inicial"] },
  ];
  const urinary = [{ ids: ["outpatient:urologia"] }, { ids: ["pielonefrite-aguda"] }];
  const api = await setup({
    models: {
      models: {
        rx_selector: responses(...diabetes, ...diabetes, ...diabetes, ...diabetes, ...urinary),
      },
    },
  });
  const demographics = {
    fullName: "Paciente de teste renal",
    documentId: "52998224725",
    dateOfBirth: "1961-01-01",
    sexGender: "female",
  };
  const register = (dateOfBirth: string) =>
    api.send("/api/patients", "POST", {
      requestId: crypto.randomUUID(),
      demographics: { ...demographics, dateOfBirth },
    });
  expect((await register("2999-01-01")).ok).toBe(false);
  const { patient } = Schema.decodeUnknownSync(NativePatientOutputSchema)(
    await (await register(demographics.dateOfBirth)).json(),
  );
  const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
    await (
      await api.send("/api/consultations/start", "POST", {
        aiPreference: "informed",
        patientId: patient.id,
      })
    ).json(),
  );
  const encounter = "/api/consultations/" + consultation.id;
  const rx = "/api/encounters/" + consultation.id + "/rx";
  let revision = consultation.updatedAt;
  async function update(fields: Record<string, unknown>) {
    const response = await api.send(encounter, "PATCH", { ...fields, expectedUpdatedAt: revision });
    expect(response.status).toBe(200);
    revision = Schema.decodeUnknownSync(consultationOutputSchema)(await response.json())
      .consultation.updatedAt;
  }
  async function currentReview() {
    return Schema.decodeUnknownSync(consultationOutputSchema)(
      await (await api.send(encounter)).json(),
    ).consultation.clinicalReview;
  }
  await update({ clinicalReview: { pregnancy: "absent" } });
  await update({ title: "Revisão sintética" });
  expect(await currentReview()).toEqual({ pregnancy: "absent" });
  const staleReview = await api.send(encounter, "PATCH", {
    expectedUpdatedAt: revision,
    consultationDate: "2026-05-01",
    clinicalReview: { pregnancy: "absent" },
  });
  expect(staleReview.status).toBe(409);
  await update({
    consultationDate: "2026-05-01",
    clinicalReviewDate: "2026-05-01",
    clinicalReview: { pregnancy: "present" },
  });
  expect(await currentReview()).toEqual({ pregnancy: "present" });
  const beforeBirth = await api.send(encounter, "PATCH", {
    expectedUpdatedAt: revision,
    consultationDate: "1960-12-31",
  });
  expect(beforeBirth.status).toBe(400);
  await update({
    consultationDate: "2026-06-01",
    reasonForEncounter: "DM2 inicial com revisão da função renal.",
  });
  async function lab(analyte: string, value: number, unit: string, measuredAt: string) {
    expect(
      (
        await api.send("/api/patients/" + patient.id + "/labs", "POST", {
          consultationId: consultation.id,
          analyte,
          value,
          unit,
          measuredAt,
        })
      ).status,
    ).toBe(201);
  }
  async function propose() {
    const response = await api.send(rx + "/propose", "POST", {});
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(Schema.NonEmptyArray(PrescriptionProposal))(
      await response.json(),
    )[0];
  }
  await lab("egfr", 90, "mL/min/1.73 m²", "2024-01-01T12:00:00Z");
  await lab("creatinine", 3.03, "mg/dL", "2026-05-30T12:00:00Z");
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "alert",
        label: "Sem gestação",
      })
    ).status,
  ).toBe(201);
  const unknown = await propose();
  expect(unknown.alerts.map(({ code }) => code)).toContain("pregnancy_status_missing");
  expect(unknown.alerts.map(({ code }) => code)).not.toContain("pregnancy");
  await update({
    clinicalReview: {
      pregnancy: "absent",
      unstableCreatinine: "absent",
      kidneyReplacementTherapy: "absent",
    },
  });
  const blocked = await propose();
  expect(blocked.blocked).toBe(true);
  expect(blocked.engineStamp.engine).toBe("medcalc-lean");
  expect(blocked.alerts.map(({ code }) => code)).toContain("renal_block");
  await update({ clinicalReview: { pregnancy: "present" } });
  expect((await propose()).alerts.map(({ code }) => code)).toContain("pregnancy");
  await update({ clinicalReview: { pregnancy: "absent" } });
  await lab("creatinine", 1.4, "mg/dL", "2026-06-01T10:00:00Z");
  const eligible = await propose();
  expect(eligible.medications[0]?.dose.value).toBe(250);
  const approve = async (proposal: PrescriptionProposal) => {
    const prepared = await prepareSyntheticAiReviewResponse(api.send, patient.id, consultation.id, {
      proposalId: proposal.proposalId,
      quantities: ["1 caixa"],
    });
    if (!prepared.ok) return prepared;
    const review = await readSyntheticReviewResponse(prepared);
    const reviewedWarnings = syntheticReviewWarnings(review);
    return confirmSyntheticDocumentResponse(api.send, review, {
      requestId: crypto.randomUUID(),
      ...(reviewedWarnings.length && {
        warningOverride: {
          acknowledged: true as const,
          reason: "Revisão clínica dos alertas",
          reviewedWarnings,
        },
      }),
    });
  };
  expect((await approve(eligible)).ok).toBe(true);
  await update({ reasonForEncounter: "Pielonefrite aguda." });
  await lab("creatinine_clearance", 27.8, "mL/min", "2026-06-01T10:00:00Z");
  const cipro = await propose();
  expect(cipro.medications[0]?.frequency).toContain("18 horas");
  expect(
    (
      await api.send("/api/patient-safety", "POST", {
        patientId: patient.id,
        category: "medication",
        label: "Tizanidina",
      })
    ).status,
  ).toBe(201);
  expect((await approve(cipro)).status).toBe(409);
  const manual = {
    patientId: patient.id,
    consultationId: consultation.id,
    medications: [
      {
        medicationName: "Ciprofloxacino",
        route: "oral",
        dosage: "500 mg",
        frequency: "a cada 18 horas",
        duration: "7 dias",
        quantity: "1 caixa",
      },
    ],
  };
  const preview = await api.send("/api/prescriptions/preview", "POST", manual);
  expect(await preview.json()).toMatchObject({
    blocked: true,
    alerts: expect.arrayContaining([expect.objectContaining({ code: "ciprofloxacin_tizanidine" })]),
  });
  expect((await api.send("/api/prescriptions", "POST", manual)).status).toBe(409);
}, 15_000);

test("calculator discovery is private, persistent, independent of provider settings and manual execution", async () => {
  const questions: string[][] = [];
  const model = responses({ fields: [] });
  const api = await setup({
    models: {
      models: { score_extractor: model },
      decisionModels: {
        score_router: {
          decide: (_state, q) => {
            const keys = Object.keys(q);
            questions.push(keys);
            return Effect.succeed(
              Object.fromEntries(
                keys.map((key) => [
                  key,
                  {
                    type: "noul" as const,
                    noul: key === "respiratory-oxygenation" || key === "curb-65" ? 0.99 : 0.1,
                  },
                ]),
              ),
            );
          },
        },
      },
    },
  });
  const url = "/api/settings/ai/calculator-discovery";
  expect(await (await api.send(url)).json()).toEqual({ enabled: true, excludedIds: [] });
  expect(
    (await api.send(url, "PATCH", { calculatorId: "nonexistent", enabled: false })).status,
  ).toBe(400);
  const excluded = await api.send(url, "PATCH", { calculatorId: "curb-65", enabled: false });
  expect(excluded.status).toBe(200);
  expect(await excluded.json()).toEqual({ enabled: true, excludedIds: ["curb-65"] });
  expect(await (await api.adminSend(url)).json()).toEqual({ enabled: true, excludedIds: [] });
  expect(
    (
      await api.send("/api/settings/ai", "PUT", {
        score_extractor: {
          ...provider,
          calculatorTools: "structured",
          apiKey: "SYNTHETIC_DISCOVERY_TEST_KEY",
        },
      })
    ).status,
  ).toBe(200);
  expect(await (await api.send(url)).json()).toEqual({ enabled: true, excludedIds: ["curb-65"] });
  expect(
    (
      await api.send("/api/consultations/" + api.consultation.id, "PATCH", {
        expectedUpdatedAt: api.consultation.updatedAt,
        reasonForEncounter: "Pneumonia. Avaliar CURB-65.",
      })
    ).status,
  ).toBe(200);
  const discovered = await api.send(api.path + "/scores/propose", "POST", {});
  expect(discovered.status).toBe(200);
  expect(await discovered.json()).toEqual([]);
  expect(questions.length).toBeGreaterThan(0);
  expect(questions.flat()).not.toContain("curb-65");
  questions.length = 0;
  expect(await (await api.send(url, "PATCH", { enabled: false })).json()).toEqual({
    enabled: false,
    excludedIds: ["curb-65"],
  });
  expect(await (await api.send(api.path + "/scores/propose", "POST", {})).json()).toEqual([]);
  expect(questions).toHaveLength(0);
  expect(model.doGenerateCalls).toHaveLength(0);
  const explicit = await api.send(api.path + "/scores/propose", "POST", {
    calculatorId: "curb-65",
  });
  expect(explicit.status).toBe(200);
  expect(
    String(
      Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(await explicit.json())[0]
        ?.calculatorId,
    ),
  ).toEqual("curb-65");
  expect(model.doGenerateCalls).toHaveLength(1);
  expect(
    await (await api.send(url, "PATCH", { calculatorId: "curb-65", enabled: true })).json(),
  ).toEqual({ enabled: false, excludedIds: [] });
  expect(await (await api.send("/api/settings/ai")).json()).toMatchObject({
    score_extractor: { hasApiKey: true, calculatorTools: "structured" },
  });
  expect(await (await api.send(url, "PATCH", { enabled: true })).json()).toEqual({
    enabled: true,
    excludedIds: [],
  });
});

test("the integrated score reader keeps a censored result visible but does not substitute its threshold or an older exact lab", async () => {
  const model = responses({ fields: [] }, { fields: [] });
  const api = await setup({ models: { models: { score_extractor: model } } });
  const record = async (
    measuredAt: string,
    value: typeof VersionedEncounterLabResult.Type.value,
  ) => {
    const response = await api.send("/api/patients/" + api.patient.id + "/labs", "POST", {
      requestId: crypto.randomUUID(),
      analyte: "Ureia",
      value,
      unit: "mmol/L",
      measuredAt,
    });
    expect(response.status).toBe(201);
    return Schema.decodeUnknownSync(VersionedEncounterLabResult)(await response.json());
  };
  const propose = async () => {
    const response = await api.send(api.path + "/scores/propose", "POST", {
      calculatorId: "curb-65",
    });
    expect(response.status).toBe(200);
    const [proposal] = Schema.decodeUnknownSync(Schema.Array(ScoreProposalCard))(
      await response.json(),
    );
    return proposal?.fields.urea;
  };
  const early = await record("2025-08-01", 7);
  expect(await propose()).toMatchObject({
    state: "Confirmed",
    value: { value: 7, unit: "mmol-l" },
    evidence: { sourceKind: "lab_result", sourceId: early.id },
  });
  await record("2025-09-01", { kind: "censored", operator: "<", threshold: 5 });
  expect(await propose()).toMatchObject({ state: "Missing" });
  expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain("Ureia: <5 mmol/L");
}, 30_000);

test("versioned clinical library reviews require explicit human act, preserve prior versions, enforce RBAC, and keep consultative Rx protocols ineligible", async () => {
  const api = await setup();
  const listReviews = async (query = "") => {
    const res = await api.send(`/api/library/clinical-reviews${query}`);
    expect(res.status).toBe(200);
    return Schema.decodeUnknownSync(
      Schema.Struct({ reviews: Schema.Array(clinicalLibraryReviewSchema) }),
    )(await res.json()).reviews;
  };

  // Default: zero reviews -> effective status is pending with humanReviewConfirmed=false
  const initial = await listReviews("?itemKind=medcalc&itemId=qtc");
  expect(initial).toEqual([]);
  expect(
    resolveVersionedLibraryReview(initial, {
      itemKind: "medcalc",
      itemId: "qtc",
      currentVersion: "1.1.0",
    }),
  ).toMatchObject({
    currentReview: null,
    priorVersions: [],
    effectiveStatus: "pending",
    humanReviewConfirmed: false,
  });

  // Rejects approval without explicit human confirmation
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "approved",
        humanReviewConfirmed: false,
      })
    ).status,
  ).toBe(400);

  // Rejects limited without divergenceReason
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "limited",
        humanReviewConfirmed: true,
      })
    ).status,
  ).toBe(400);

  // Rejects pending status with humanReviewConfirmed === true
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "pending",
        humanReviewConfirmed: true,
      })
    ).status,
  ).toBe(400);

  // Rejects non-ISO sourceCheckedAt and validUntil earlier than sourceCheckedAt
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "approved",
        humanReviewConfirmed: true,
        sourceCheckedAt: "26/12/2026",
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "approved",
        humanReviewConfirmed: true,
        sourceCheckedAt: "2026-12-26",
        validUntil: "2026-12-20",
      })
    ).status,
  ).toBe(400);

  // Rejects mismatched associatedCalculation version
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "qtc",
        itemVersion: "1.1.0",
        status: "approved",
        humanReviewConfirmed: true,
        associatedCalculation: {
          calculatorId: "qtc",
          calculatorVersion: "0.0.1-stale",
        },
      })
    ).status,
  ).toBe(400);

  // Rejects unknown calculator / protocol IDs
  expect(
    (
      await api.send("/api/library/clinical-reviews", "POST", {
        itemKind: "medcalc",
        itemId: "inexistente",
        itemVersion: "1.0.0",
        status: "pending",
      })
    ).status,
  ).toBe(404);

  // Record prior version 1.0.0 as limited with divergence reason + associated calculation + temporal provenance
  const v100Res = await api.send("/api/library/clinical-reviews", "POST", {
    itemKind: "medcalc",
    itemId: "qtc",
    itemVersion: "1.0.0",
    status: "limited",
    humanReviewConfirmed: true,
    divergenceReason: "Divergência SBC 450/470 ms vs AHA 470/480 ms documentada para conferência.",
    associatedCalculation: {
      calculatorId: "qtc",
      calculatorVersion: "1.1.0",
      verificationStatus: "partially-verified",
    },
    sourceCheckedAt: "2026-12-26",
    sourceReference: "SBC Diretrizes ECG 2022",
    validUntil: "2027-12-26",
  });
  expect(v100Res.status).toBe(201);

  // Record current version 1.1.0 as approved with explicit human confirmation
  const v110Res = await api.send("/api/library/clinical-reviews", "POST", {
    itemKind: "medcalc",
    itemId: "qtc",
    itemVersion: "1.1.0",
    status: "approved",
    humanReviewConfirmed: true,
    associatedCalculation: {
      calculatorId: "qtc",
      calculatorVersion: "1.1.0",
    },
    sourceCheckedAt: "2026-12-26",
    sourceReference: "SBC 2022 / Vandenberk 2016",
  });
  expect(v110Res.status).toBe(201);

  const allQtc = await listReviews("?itemKind=medcalc&itemId=qtc");
  expect(allQtc).toHaveLength(2);
  const forCurrent = resolveVersionedLibraryReview(allQtc, {
    itemKind: "medcalc",
    itemId: "qtc",
    currentVersion: "1.1.0",
  });
  expect(forCurrent.effectiveStatus).toBe("approved");
  expect(forCurrent.humanReviewConfirmed).toBe(true);
  expect(forCurrent.priorVersions.map((r) => r.itemVersion)).toEqual(["1.0.0"]);

  // A future version 1.2.0 automatically falls back to pending without inheriting 1.1.0 approval
  const forFuture = resolveVersionedLibraryReview(allQtc, {
    itemKind: "medcalc",
    itemId: "qtc",
    currentVersion: "1.2.0",
  });
  expect(forFuture.effectiveStatus).toBe("pending");
  expect(forFuture.humanReviewConfirmed).toBe(false);
  expect(forFuture.priorVersions.map((r) => r.itemVersion).toSorted()).toEqual(["1.0.0", "1.1.0"]);

  // Consultative Rx reference protocol review preserves issuanceEligible === false
  const refReviewRes = await api.send("/api/library/clinical-reviews", "POST", {
    itemKind: "rx_protocol",
    itemId: "ref-anafilaxia",
    itemVersion: "reference-v1",
    status: "limited",
    humanReviewConfirmed: true,
    divergenceReason: "Protocolo de emergência consultivo; uso apenas como referência local.",
  });
  expect(refReviewRes.status).toBe(201);
  expect(getProtocol("ref-anafilaxia")?.issuanceEligible).toBe(false);

  // Viewer cannot write clinical library reviews (403) but can read them (200)
  const viewer = {
    name: "Observador Biblioteca",
    role: "viewer",
    email: "viewer-library@example.invalid",
    password: "SYNTHETIC_LIBRARY_VIEWER_PASSWORD",
  };
  expect((await api.adminSend("/api/users", "POST", viewer)).status).toBe(201);
  const viewerLogin = await api.adminSend(
    "/api/auth/sign-in/password",
    "POST",
    { email: viewer.email, password: viewer.password },
    "",
  );
  expect(viewerLogin.status).toBe(200);
  const viewerCookie = viewerLogin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect(
    (
      await fetch(api.origin + "/api/library/clinical-reviews?itemKind=medcalc&itemId=qtc", {
        method: "GET",
        headers: { origin: api.origin, cookie: viewerCookie },
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await fetch(api.origin + "/api/library/clinical-reviews", {
        method: "POST",
        headers: { origin: api.origin, cookie: viewerCookie, "content-type": "application/json" },
        body: JSON.stringify({
          itemKind: "medcalc",
          itemId: "qtc",
          itemVersion: "1.1.0",
          status: "approved",
          humanReviewConfirmed: true,
        }),
      })
    ).status,
  ).toBe(403);
}, 30_000);
