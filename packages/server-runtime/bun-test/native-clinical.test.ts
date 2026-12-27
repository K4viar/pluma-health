import { afterEach, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyDelta,
  exportDelta,
  inspectDelta,
  createVault,
  openVault,
  publishSnapshot,
  restoreSnapshot,
} from "@pluma/vault-store";
import type { Vault } from "@pluma/vault-store";
import { preparePatientRegistration } from "@pluma/clinical-facts/patient";
import { prepareTranscriptFinal, prepareTranscriptReview } from "@pluma/clinical-facts/record";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { getClinicalRecord } from "@pluma/projections/record";
import { prescriptionAmendmentPatient } from "../src/services/encounter-ai";
import { NativeClinicalRepository } from "../src/services/native-clinical";
import { ClinicalContext } from "../src/native-clinical/context";
import type { NativeActor } from "@pluma/contracts/native-patient";
import {
  AudioStreamId,
  EncounterId,
  PatientId,
  TranscriptTurnId,
} from "@pluma/contracts/primitives/ids";
import { TranscriptionEngine, transcriptionEngineLayer } from "@pluma/ai-pipeline";
import { listEncounterTranscriptTurns } from "@pluma/projections/longitudinal";
import { Effect, Stream } from "effect";
import { recognizeNemotronFrames } from "../src/services/nemotron-transcription";
import { resolveAudioUncertainty } from "../src/services/encounter-audio-review";
import { RecordingTranscripts } from "../src/services/recording-transcripts";
import {
  createInitialLocalAdmin,
  readLocalAuthState,
  signInWithPassword,
  syncVaultMetaIntoSystemState,
} from "../src/auth/local-auth";
import type { PrepareDocumentReview } from "@pluma/contracts/clinical/document-review";
import {
  readAudioReviewTelemetry,
  refreshAudioReviewTelemetry,
} from "../src/services/audio-review-telemetry";

const directories: string[] = [];
const handles: Vault[] = [];
const actor: NativeActor = {
  id: "synthetic-clinician",
  name: "Médica Sintética",
  role: "clinician",
};
const secret = "SYNTHETIC_NATIVE_CLINICAL_RECOVERY";

afterEach(() => {
  for (const vault of handles.splice(0)) vault.close();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "pluma-native-clinical-"));
  directories.push(directory);
  const vault = await createVault(join(directory, "clinic.plumavault"), secret);
  handles.push(vault);
  const registered = vault.append(
    preparePatientRegistration(actor, {
      requestId: crypto.randomUUID(),
      demographics: {
        fullName: "SYNTHETIC_CLINICAL_PATIENT_çã",
        documentId: "93541134780",
        dateOfBirth: "1990-02-01",
        sexGender: "not_disclosed",
      },
    }),
    nativeVaultReducer,
  );
  const perform = <A>(work: (repository: NativeClinicalRepository) => A, user = actor): A =>
    vault.transaction(() => work(new NativeClinicalRepository(new ClinicalContext(vault, user))));
  return { directory, vault, perform, patientId: registered.scopeId };
}

test("encounter and manual prescription contexts preserve renal cutoffs and read only relevant chart projections", async () => {
  const { vault, patientId } = await fixture();
  const password = "SYNTHETIC_DOCUMENT_REVIEW_PASSWORD_73a1";
  const admin = await createInitialLocalAdmin(vault, {
    name: "Profissional sintético para revisão",
    email: "clinical-review@example.invalid",
    password,
  });
  const signed = await signInWithPassword(vault, { userId: admin.id, password });
  const authenticated: NativeActor = {
    id: signed.user.id,
    name: signed.user.name,
    role: signed.user.role,
  };
  const perform = <A>(work: (repo: NativeClinicalRepository) => A): A =>
    vault.transaction(() =>
      work(
        new NativeClinicalRepository(
          new ClinicalContext(vault, authenticated),
          undefined,
          signed.sessionId,
        ),
      ),
    );
  perform((repo) => {
    const encounter = repo.encounters.start({ patientId });
    const lab = (analyte: string, value: number, unit: string, measuredAt: string) => {
      const key = crypto.randomUUID();
      repo.context.save(
        "labResult",
        key,
        {
          id: key,
          patientId,
          consultationId: null,
          analyte,
          value,
          unit,
          measuredAt,
        },
        null,
        { reason: "Resultado sintético" },
      );
    };
    lab("egfr", 22, "mL/min/1,73 m²", "2020-01-01T12:00:00Z");
    lab("egfr", 95, "mL/min/1,73 m²", "2099-01-01T12:00:00Z");
    for (const [category, label] of [
      ["allergy", "Alergia sintética"],
      ["medication", "Medicamento sintético"],
      ["problem", "Hemodiálise"],
    ] as const)
      repo.structured.createSafety({ patientId, category, label });
    const reads = spyOn(vault, "readProjections");
    try {
      expect(prescriptionAmendmentPatient(repo, encounter.id)).toMatchObject({
        egfrMlMin173m2: 22,
        kidneyReplacementTherapy: true,
        activeMedications: [{ name: "Medicamento sintético" }],
        activeAllergies: [{ substance: "Alergia sintética" }],
      });
      const lookups = reads.mock.calls
        .filter(([ns]) => ns === "clinical-record-patient/v1")
        .map(([, token]) => token);
      expect(lookups.filter((key) => key === "patientSafety:" + patientId)).toHaveLength(1);
      expect(lookups).not.toContain("acceptedScore:" + patientId);
    } finally {
      reads.mockRestore();
    }
    const preview = () =>
      repo.documents.previewPrescription({
        patientId,
        consultationId: encounter.id,
        medications: [
          {
            medicationName: "metformina",
            dosage: "simulada",
            route: "oral",
            frequency: "simulada",
            duration: "simulada",
            quantity: "1",
          },
        ],
      });
    const input = (medicationName: string): PrepareDocumentReview => ({
      target: { operation: "create" },
      editorScope: {
        kind: "active",
        patientId,
        consultationId: encounter.id,
        expectedEncounterUpdatedAt: encounter.updatedAt,
        expectedDraftRevision: null,
      },
      mode: "clinical_record",
      content: {
        kind: "prescription",
        purpose: { kind: "prescription" },
        medications: [
          {
            medicationName,
            dosage: "simulada",
            route: "oral",
            frequency: "simulada",
            duration: "simulada",
            quantity: "1",
            instructions: "",
          },
        ],
        notes: "",
        outsideEncounterReason: null,
      },
    });
    const unauthenticated = new NativeClinicalRepository(new ClinicalContext(vault, authenticated));
    expect(() => unauthenticated.documentReviews.prepare(input("metformina"))).toThrow(
      "Autenticação",
    );
    expect(preview()).toMatchObject({
      blocked: true,
      alerts: expect.arrayContaining([
        expect.objectContaining({ code: "metformin_egfr", severity: "blocking" }),
      ]),
    });
    expect(repo.documentReviews.prepare(input("metformina"))).toMatchObject({
      status: "blocked",
      reviewId: null,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "metformin_egfr", severity: "blocking" }),
      ]),
    });
    lab("creatinine", 1.4, "mg/dL", "2020-01-02T12:00:00Z");
    expect(preview()).toMatchObject({
      blocked: true,
      alerts: expect.arrayContaining([
        expect.objectContaining({ code: "renal_data_missing", severity: "blocking" }),
      ]),
    });
    expect(repo.documentReviews.prepare(input("metformina"))).toMatchObject({
      status: "blocked",
      reviewId: null,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "renal_data_missing", severity: "blocking" }),
      ]),
    });
    expect(repo.documents.prescriptions(patientId)).toHaveLength(0);
    const ordinaryInput = input("paracetamol");
    const ordinaryContent = ordinaryInput.content;
    if (ordinaryContent.kind !== "prescription") throw new Error("Unexpected document kind.");
    expect(() =>
      repo.documents.createPrescription({
        patientId,
        consultationId: encounter.id,
        medications: ordinaryContent.medications,
      }),
    ).toThrow("Revise e confirme");
    const review = repo.documentReviews.prepare(ordinaryInput);
    expect(review.status).toBe("reviewable");
    if (review.status !== "reviewable") throw new Error("Synthetic ordinary review blocked.");
    const warningMessages = [
      ...new Set(
        review.issues.filter((issue) => issue.severity === "warning").map((issue) => issue.message),
      ),
    ];
    const command = {
      kind: "prescription",
      reviewId: review.reviewId,
      requestId: crypto.randomUUID(),
      approved: true,
      ...(warningMessages.length
        ? {
            warningOverride: {
              acknowledged: true,
              reviewedWarnings: warningMessages,
              reason: "Revisão clínica sintética documentada",
            },
          }
        : {}),
    };
    const issued = repo.documentReviews.confirm(command);
    expect(issued.kind).toBe("prescription");
    if (issued.kind !== "prescription") throw new Error("Unexpected document kind.");
    expect(issued.entity.issue).toMatchObject({
      mode: "clinical_record",
      reviewedByUserId: authenticated.id,
      regimeAssessment: { kind: "single", regime: "ordinary" },
    });
    expect(repo.documentReviews.confirm(command)).toEqual(issued);
    expect(repo.documents.prescriptions(patientId)).toHaveLength(1);
    expect(getClinicalRecord(vault, "prescription", issued.entity.id)?.revision.version).toBe(1);
  });
}, 15000);

function appointment(patientId: string | null) {
  return {
    requestId: crypto.randomUUID(),
    patientId,
    patientName: "SYNTHETIC_CLINICAL_PATIENT_çã",
    startsAt: "2026-11-01T12:00:00.000Z",
    reason: "Avaliação sintética",
  };
}

test("a stalled refinement drain saves each known greedy final once and rejects sidecar review decisions", async () => {
  const { vault, perform, patientId } = await fixture();
  const encounterId = perform((repo) => repo.encounters.start({ patientId })).id;
  const final = {
    kind: "final",
    speakerId: "2",
    segmentId: "2-1",
    revision: 2,
    text: "Fala original",
    startedAtMs: 0,
    endedAtMs: 250,
  };
  const refined = {
    ...final,
    kind: "refined",
    revision: 3,
    text: "Fala refinada",
    uncertainties: [
      {
        id: "u_2-1_0",
        kind: "low_confidence",
        surfaceText: "refinada",
        alternatives: [],
        wordConfidence: 0.5,
        triggerReasons: ["low_confidence_collapse"],
        startMs: 0,
        endMs: 250,
      },
    ],
  };
  const sidecar = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req, server) {
      return req.headers.get("Authorization") === "Bearer synthetic" && server.upgrade(req)
        ? undefined
        : new Response(null, { status: 401 });
    },
    websocket: {
      open(socket) {
        socket.send(JSON.stringify({ kind: "ready" }));
      },
      message(socket, frame) {
        if (typeof frame !== "string") return;
        expect(JSON.parse(frame)).toEqual({ type: "finish", notifyDrain: true });
        socket.send(JSON.stringify(final));
        socket.send(JSON.stringify({ ...final, segmentId: "2-2", text: "Segunda fala" }));
        socket.send(
          JSON.stringify({
            ...refined,
            segmentId: "2-2",
            uncertainties: refined.uncertainties.map((item) => ({
              ...item,
              status: "resolved_by_note",
              chosenText: "Indevido",
            })),
          }),
        );
        socket.send(JSON.stringify({ kind: "draining" }));
        socket.send(JSON.stringify(refined));
        socket.send(JSON.stringify(refined));
      },
    },
  });
  try {
    const layer = transcriptionEngineLayer({
      recognize: ({ frames }) => recognizeNemotronFrames(sidecar.port!, "synthetic", frames),
    });
    const streamId = AudioStreamId.make(crypto.randomUUID());
    const transcripts = new RecordingTranscripts({
      streamId,
      encounterId: EncounterId.make(encounterId),
      patientId: PatientId.make(patientId),
    });
    const received = await Effect.runPromise(
      Effect.gen(function* () {
        const engine = yield* TranscriptionEngine;
        return yield* engine
          .transcribe({
            streamId,
            encounterId: EncounterId.make(encounterId),
            patientId: PatientId.make(patientId),
            frames: Stream.succeed(
              readFileSync(
                join(import.meta.dir, "../../../apps/local-ai/portable/speech-test.pcm"),
              ).subarray(0, 8000),
            ),
          })
          .pipe(
            Stream.map((event) => {
              if (event.kind === "interim") return event;
              const accepted = perform(({ context }) => transcripts.accept(context, event, true));
              if (accepted?.kind === "final") {
                expect(listEncounterTranscriptTurns(vault, patientId, encounterId)).toContainEqual(
                  expect.objectContaining({ turnId: accepted.turnId, text: accepted.text }),
                );
              }
              return accepted;
            }),
            Stream.runCollect,
          );
      }).pipe(Effect.provide(layer), Effect.timeout("6 seconds")),
    );
    expect(received.map((event) => event?.kind)).toEqual(["final", "final", "refined"]);
    expect(received[0]).toMatchObject({ text: "Fala original" });
    expect(
      listEncounterTranscriptTurns(vault, patientId, encounterId).map(({ text }) => text),
    ).toEqual(["Fala refinada", "Segunda fala"]);
    perform(({ context }) => transcripts.finish(context));
    const turns = listEncounterTranscriptTurns(vault, patientId, encounterId);
    expect(turns.map(({ text }) => text)).toEqual(["Fala refinada", "Segunda fala"]);
    expect(received[0]).toMatchObject({ turnId: turns[0]!.turnId });
    expect(turns[0]!.uncertainties?.[0]?.id).not.toBe("u_2-1_0");
    expect(turns[1]!.uncertainties).toBeUndefined();
    const latest = received.find((e) => e?.kind === "refined");
    if (!latest || latest.kind !== "refined") throw Error("Falta revisão acústica.");
    expect(
      perform(({ context }) =>
        transcripts.accept(
          context,
          { ...latest, patientId: PatientId.make(crypto.randomUUID()) },
          true,
        ),
      ),
    ).toBeNull();
    expect(
      perform(({ context }) => transcripts.forDiarization(context)).map((t) => t.text),
    ).toEqual(["Fala refinada", "Segunda fala"]);
    const factTypes: string[] = [];
    vault.visitFacts(({ content }) => {
      if (content.type.startsWith("Transcript")) factTypes.push(content.type);
    });
    expect(factTypes.toSorted()).toEqual([
      "TranscriptFinal.v1",
      "TranscriptFinal.v1",
      "TranscriptRefined.v1",
    ]);
    vault.verify();
    expect(readAudioReviewTelemetry(vault, encounterId)).toMatchObject({
      funnel1Count: 1,
      resolvedByNoteCount: 0,
    });
    const point = turns[0]!.uncertainties![0]!;
    const reviewed = perform((repo) =>
      resolveAudioUncertainty(repo, encounterId, point.id, {
        status: "edited_manual",
        chosenText: "revisada",
        reviewTimeMs: 150,
      }),
    );
    expect(reviewed.status).toBe("edited_manual");
    expect(
      perform(({ context }) =>
        transcripts.accept(
          context,
          { ...latest, revision: latest.revision + 1, text: "Alteração atrasada" },
          true,
        ),
      ),
    ).toBeNull();
    // The job cannot read or commit its original target after human review changed the head.
    expect(
      perform(({ context }) => transcripts.forDiarization(context)).map((t) => t.text),
    ).toEqual(["Segunda fala"]);
    expect(
      listEncounterTranscriptTurns(vault, patientId, encounterId)[0]?.uncertainties?.[0]
        ?.chosenText,
    ).toBe("revisada");
  } finally {
    await sidecar.stop(true);
  }
}, 15000);

test("peer disagreement excludes the common transcript ancestor from acoustic rereads and late writes", async () => {
  const { vault, perform, patientId, directory } = await fixture();
  const scope = {
    streamId: AudioStreamId.make(crypto.randomUUID()),
    patientId: PatientId.make(patientId),
    encounterId: EncounterId.make(perform((repo) => repo.encounters.start({ patientId })).id),
  };
  const session = new RecordingTranscripts(scope);
  const greedy = {
    ...scope,
    kind: "final",
    turnId: TranscriptTurnId.make(crypto.randomUUID()),
    sequence: 0,
    segment: { id: "s1", speakerId: "v1", revision: 1 },
    speaker: "unknown",
    startedAtMs: 0,
    endedAtMs: 250,
    recordedAt: new Date().toISOString(),
    diarizationReconciled: false,
    text: "Nega febre.",
  } as const;
  const saved = perform(({ context }) => session.accept(context, greedy, true));
  if (!saved || saved.kind !== "final") throw Error("Falta o turno final.");
  const snapshot = await publishSnapshot(vault, directory, directory);
  const peerPath = join(directory, "peer.plumavault");
  await restoreSnapshot(snapshot.path, secret, peerPath, snapshot);
  const peer = await openVault(peerPath, secret);
  handles.push(peer);
  peer.beginSnapshotImport();
  peer.finishSnapshotImport();
  for (const [branch, speaker] of [
    [vault, "clinician"],
    [peer, "companion"],
  ] as const) {
    const previous = getClinicalRecord(branch, "transcriptFinal", saved.turnId)!;
    branch.append(
      prepareTranscriptFinal(
        actor,
        { ...previous.entity, speaker, diarizationReconciled: true },
        crypto.randomUUID(),
        previous,
      ),
      nativeVaultReducer,
    );
  }
  const path = exportDelta(peer, { directory }).path;
  await applyDelta(
    vault,
    path,
    { projection: nativeVaultReducer },
    {
      ...inspectDelta(vault, path, { projection: nativeVaultReducer }),
      confirmation: "APLICAR",
      safetyDirectory: directory,
    },
  );
  const ancestor = getClinicalRecord(vault, "transcriptFinal", saved.turnId)!;
  expect(vault.readStreamConflict(ancestor.streamId)?.commonAncestor.contentHash).toBe(
    ancestor.revision.head,
  );
  expect(perform(({ context }) => session.forDiarization(context))).toEqual([]);
  expect(
    perform(({ context }) =>
      session.accept(
        context,
        {
          ...greedy,
          kind: "refined",
          segmentId: "s1",
          speakerId: "v1",
          revision: 2,
          segment: { ...greedy.segment, revision: 2 },
          text: "Nova interpretação",
          uncertainties: [],
        },
        true,
      ),
    ),
  ).toBeNull();
  expect(vault.readStreamConflict(ancestor.streamId)?.alternatives).toHaveLength(2);
}, 20000);

test("encounter audio review counters survive replay and restart without rewriting authentication", async () => {
  const { directory, vault, perform, patientId } = await fixture();
  const encounterId = perform((repo) => repo.encounters.start({ patientId })).id;
  const turnId = crypto.randomUUID();
  const words = ["alta", "leve", "hoje"];
  const recordedAt = new Date().toISOString();
  vault.append(
    prepareTranscriptFinal(
      actor,
      {
        factType: "transcript_final",
        turnId,
        patientId,
        encounterId,
        streamId: crypto.randomUUID(),
        sequence: 0,
        speaker: "unknown",
        segment: { id: "1-1", speakerId: "1", revision: 2 },
        text: words.join(" "),
        startedAtMs: 0,
        endedAtMs: 1000,
        recordedAt,
        diarizationReconciled: false,
        uncertainties: words.map((surfaceText, index) => ({
          id: `u_1-1_${index}`,
          kind: "low_confidence",
          surfaceText,
          alternatives: [],
          wordConfidence: 0.8,
          triggerReasons: ["low_confidence_collapse"],
          startMs: 200 * index,
          endMs: 200 * (index + 1),
        })),
      },
      crypto.randomUUID(),
    ),
    nativeVaultReducer,
  );
  const baselineAuth = readLocalAuthState(vault);
  vault.replaceSystemState(baselineAuth.revision, {
    ...baselineAuth.state,
    audioReviewTelemetry: { [encounterId]: { funnel1Count: 91 } },
  });
  const authSnapshot = vault.readSystemState();
  expect(vault.readAudioReviewTelemetry(encounterId)).toBeNull();
  expect(readAudioReviewTelemetry(vault, encounterId).funnel1Count).toBe(3);
  expect(vault.readSystemState()).toEqual(authSnapshot);
  const original = getClinicalRecord(vault, "transcriptFinal", turnId);
  if (!original) throw new Error("Turno ausente");
  vault.append(
    prepareTranscriptReview(
      actor,
      original,
      [
        {
          id: "u_1-1_0",
          promoted: true,
          status: "confirmed_original",
          chosenText: "alta",
          resolvedAt: recordedAt,
          reviewTimeMs: 3000,
        },
        {
          id: "u_1-1_1",
          promoted: true,
          status: "edited_manual",
          chosenText: "grave",
          resolvedAt: recordedAt,
          reviewTimeMs: 1000,
        },
        { id: "u_1-1_2", status: "resolved_by_note", chosenText: "hoje", resolvedAt: recordedAt },
      ],
      crypto.randomUUID(),
    ),
    nativeVaultReducer,
  );
  const expected = {
    funnel1Count: 3,
    funnel2PromotedCount: 2,
    resolvedByNoteCount: 1,
    confirmedOriginalCount: 1,
    replacedCount: 0,
    editedCount: 1,
    dismissedCount: 0,
    avgReviewTimeMs: 2000,
  };
  const checkpoint = vault.verify().checkpoint;
  const delta = vault.packDelta().publicationId;
  expect(readAudioReviewTelemetry(vault, encounterId)).toEqual(expected);
  expect(vault.readAudioReviewTelemetry(encounterId)).toEqual(expected);
  using db = new Database(vault.path, { readonly: true });
  const rows = () => db.query("SELECT token,record FROM local_credentials ORDER BY token").all();
  const firstRow = rows();
  expect(firstRow).toHaveLength(1);
  expect(refreshAudioReviewTelemetry(vault, patientId, encounterId)).toEqual(expected);
  expect(rows()).toEqual(firstRow);
  expect(vault.verify().checkpoint).toEqual(checkpoint);
  expect(vault.packDelta().publicationId).toBe(delta);
  expect(vault.readSystemState()).toEqual(authSnapshot);
  syncVaultMetaIntoSystemState(vault, { inactivityTimeoutMinutes: 15 });
  expect(vault.readSystemState().value).not.toHaveProperty("audioReviewTelemetry");
  const updated = perform((repo) =>
    repo.encounters.update(encounterId, {
      expectedUpdatedAt: repo.encounters.get(encounterId).updatedAt,
      reasonForEncounter: "Revisão",
      assessment: "Avaliada",
      plan: "Retorno",
    }),
  );
  perform((repo) =>
    repo.encounters.complete(encounterId, { expectedUpdatedAt: updated.updatedAt }),
  );
  const second = perform((repo) => repo.encounters.start({ patientId }));
  expect(second.id).not.toBe(encounterId);
  const nextTurn = {
    ...original.entity,
    encounterId: second.id,
    turnId: crypto.randomUUID(),
    streamId: crypto.randomUUID(),
    uncertainties: original.entity.uncertainties!.slice(0, 1),
  };
  const append = () =>
    vault.append(prepareTranscriptFinal(actor, nextTurn, crypto.randomUUID()), nativeVaultReducer);
  expect(() =>
    vault.transaction(() => {
      append();
      expect(refreshAudioReviewTelemetry(vault, patientId, second.id).funnel1Count).toBe(1);
      throw new Error("rollback");
    }),
  ).toThrow("rollback");
  expect(rows()).toEqual(firstRow);
  expect(getClinicalRecord(vault, "transcriptFinal", nextTurn.turnId)).toBeNull();
  append();
  expect(readAudioReviewTelemetry(vault, second.id).funnel1Count).toBe(1);
  expect(rows()).toHaveLength(2);
  expect(rows()).toContainEqual(firstRow[0]);
  vault.rebuildProjections(nativeVaultReducer);
  vault.close();
  const reopened = await openVault(join(directory, "clinic.plumavault"), secret);
  handles.push(reopened);
  expect(reopened.readAudioReviewTelemetry(encounterId)).toEqual(expected);
  expect(readAudioReviewTelemetry(reopened, encounterId)).toEqual(expected);
  expect(readAudioReviewTelemetry(reopened, second.id).funnel1Count).toBe(1);
  const snapshot = await publishSnapshot(reopened, directory, directory);
  const restoredPath = join(directory, "restored.plumavault");
  await restoreSnapshot(snapshot.path, secret, restoredPath, snapshot);
  const restored = await openVault(restoredPath, secret);
  handles.push(restored);
  expect(restored.readAudioReviewTelemetry(encounterId)).toEqual(expected);
  restored.beginSnapshotImport();
  restored.finishSnapshotImport();
  expect(restored.readAudioReviewTelemetry(encounterId)).toBeNull();
  expect(readAudioReviewTelemetry(restored, encounterId)).toEqual(expected);
  for (const file of readdirSync(directory, { withFileTypes: true })) {
    if (!file.isFile()) continue;
    const bytes = readFileSync(join(directory, file.name));
    for (const sentinel of [words.join(" "), "funnel2PromotedCount"]) {
      expect(bytes.includes(Buffer.from(sentinel))).toBe(false);
    }
  }
}, 15000);

test("native agenda, encounters, actor-scoped drafts and history rebuild enforce retries and conflicts", async () => {
  const { vault, perform, patientId } = await fixture();
  const input = appointment(patientId);
  const first = perform((r) => r.agenda.create(input));
  expect(perform((r) => r.agenda.create(input))).toEqual(first);
  expect(() => perform((r) => r.agenda.create({ ...input, reason: "changed" }))).toThrow();
  expect(() =>
    perform((r) => r.agenda.create(input), { ...actor, id: "different-clinician" }),
  ).toThrow();
  expect(() => perform((r) => r.agenda.update(first.id, { status: "in_progress" }))).toThrow();
  const encounter = perform((r) => r.encounters.start({ patientId, appointmentId: first.id }));
  expect(perform((r) => r.encounters.start({ patientId, appointmentId: first.id }))).toEqual(
    encounter,
  );
  expect(perform((r) => r.agenda.list({})).appointments[0]?.status).toBe("in_progress");
  expect(() =>
    perform((r) => r.encounters.complete(encounter.id, { expectedUpdatedAt: encounter.updatedAt })),
  ).toThrow("avaliação");
  const updated = perform((r) =>
    r.encounters.update(encounter.id, {
      expectedUpdatedAt: encounter.updatedAt,
      assessment: "Avaliação sintética",
      plan: "Conduta sintética",
    }),
  );
  expect(() =>
    perform((r) =>
      r.encounters.update(encounter.id, { expectedUpdatedAt: encounter.updatedAt, title: "stale" }),
    ),
  ).toThrow();
  const completed = perform((r) =>
    r.encounters.complete(encounter.id, { expectedUpdatedAt: updated.updatedAt }),
  );
  expect(completed.status).toBe("completed");
  expect(perform((r) => r.agenda.list({})).appointments[0]?.status).toBe("completed");
  const before = getClinicalRecord(vault, "consultation", encounter.id);
  vault.rebuildProjections(nativeVaultReducer);
  expect(getClinicalRecord(vault, "consultation", encounter.id)).toEqual(before);
  expect(before?.revision.version).toBe(3);
  const reopened = perform((r) =>
    r.encounters.reopen(encounter.id, {
      expectedUpdatedAt: completed.updatedAt,
      reason: "Correção clínica sintética",
    }),
  );
  expect(reopened.status).toBe("in_progress");
  expect(reopened.completedAt).toBe(null);
  expect(updated.updatedAt).not.toBe(encounter.updatedAt);

  const draftedEncounter = perform((r) => r.encounters.start({ patientId }));
  const data = {
    expectedRevision: null,
    title: "SYNTHETIC_DRAFT",
    consultationDate: "2026-11-01",
    reasonForEncounter: "Motivo",
    assessment: "Avaliação",
    plan: "Conduta",
    richTextContentJson: { type: "doc", content: [] },
  };
  const draft = perform((r) => r.encounters.saveDraft(draftedEncounter.id, data));
  expect(perform((r) => r.encounters.draftRecord(draftedEncounter.id))?.revision.factId).toBe(
    draft.revision,
  );
  expect(() => perform((r) => r.encounters.saveDraft(draftedEncounter.id, data))).toThrow();
  expect(
    perform((r) => r.encounters.getDraft(draftedEncounter.id), {
      ...actor,
      id: "other-clinician",
    }),
  ).toBe(null);
  perform((r) =>
    r.encounters.saveFormDraft(draftedEncounter.id, "vitals", {
      expectedRevision: null,
      payload: { notes: "SYNTHETIC_FORM_DRAFT" },
    }),
  );
  perform((r) =>
    r.structured.createVitals({
      patientId,
      consultationId: draftedEncounter.id,
      weightKg: 80,
      heightCm: 200,
    }),
  );
  expect(perform((r) => r.encounters.getFormDraft(draftedEncounter.id, "vitals"))?.payload).toEqual(
    { notes: "SYNTHETIC_FORM_DRAFT" },
  );
  const updatedDrafted = perform((r) =>
    r.encounters.update(draftedEncounter.id, {
      expectedUpdatedAt: draftedEncounter.updatedAt,
      expectedDraftRevision: draft.revision,
      reasonForEncounter: "Motivo",
      assessment: "Avaliação",
      plan: "Conduta",
    }),
  );
  expect(perform((r) => r.encounters.getDraft(draftedEncounter.id))).toBe(null);
  expect(perform((r) => r.structured.vitals(patientId))[0]?.bmi).toBe(20);
  perform((r) =>
    r.encounters.complete(updatedDrafted.id, { expectedUpdatedAt: updatedDrafted.updatedAt }),
  );
  expect(() => perform((r) => r.encounters.saveDraft(draftedEncounter.id, data))).toThrow();
}, 15000);

test("native clinical writes enforce linkage, viewer denial, audit reasons, rollback and never leak plaintext", async () => {
  const { directory, vault, perform, patientId } = await fixture();
  const before = vault.verify();
  expect(() =>
    perform((r) => r.agenda.create(appointment(patientId)), { ...actor, role: "viewer" }),
  ).toThrow();
  expect(vault.verify()).toEqual(before);
  expect(() =>
    perform((r) => {
      r.agenda.create(appointment(patientId));
      throw new Error("synthetic rollback");
    }),
  ).toThrow();
  expect(vault.verify()).toEqual(before);
  const foreign = crypto.randomUUID();
  expect(() =>
    perform((r) => r.structured.createVitals({ patientId, consultationId: foreign })),
  ).toThrow();
  const entry = perform((r) =>
    r.structured.createSafety({ patientId, category: "allergy", label: "SYNTHETIC_ALLERGY" }),
  );
  expect(() =>
    perform((r) =>
      r.structured.updateSafety(entry.id, {
        expectedUpdatedAt: entry.updatedAt,
        requestId: crypto.randomUUID(),
        status: "resolved",
      }),
    ),
  ).toThrow();
  const resolved = perform((r) =>
    r.structured.updateSafety(entry.id, {
      expectedUpdatedAt: entry.updatedAt,
      requestId: crypto.randomUUID(),
      status: "resolved",
      statusChangeReason: "Revisão clínica sintética",
    }),
  );
  expect(resolved.resolvedAt).not.toBe(null);
  expect(getClinicalRecord(vault, "patientSafety", entry.id)?.reason).toBe(
    "Revisão clínica sintética",
  );

  perform((r) => r.agenda.create(appointment(patientId)));
  perform((r) =>
    r.structured.saveSummary(patientId, {
      expectedUpdatedAt: r.structured.summary(patientId).updatedAt,
      importantNotes: "SYNTHETIC_SUMMARY_SECRET_çã",
    }),
  );
  perform((r) =>
    r.structured.createSafety({ patientId, category: "alert", label: "SYNTHETIC_SAFETY_SECRET" }),
  );
  for (const name of readdirSync(directory)) {
    const bytes = readFileSync(join(directory, name));
    for (const text of [
      secret,
      "SYNTHETIC_SUMMARY_SECRET_çã",
      "SYNTHETIC_SAFETY_SECRET",
      "SYNTHETIC_CLINICAL_PATIENT_çã",
      "AppointmentScheduled.v1",
    ]) {
      expect(bytes.includes(Buffer.from(text))).toBe(false);
      expect(bytes.includes(Buffer.from(text, "utf16le"))).toBe(false);
    }
  }
}, 15000);

test("concurrent safety edits replay only identical actor and intent and never resurrect an obsolete review", async () => {
  const { perform, patientId } = await fixture();
  // Persist the legacy summary shape: no review or narrative metadata existed in old vaults.
  perform((r) =>
    r.context.save(
      "clinicalSummary",
      patientId,
      {
        patientId,
        activeProblems: "",
        allergies: "Nega alergias.",
        currentMedications: "",
        relevantHistory: "",
        importantNotes: "",
        updatedAt: "2025-01-01T12:00:00.000Z",
      },
      {},
      { reason: "Fixture legado" },
    ),
  );
  const legacy = perform((r) => r.structured.safetyChart(patientId));
  expect(legacy.entries).toEqual([]);
  expect(legacy.reviews).toMatchObject([
    { category: "allergy", state: "needs_review", hasActive: false, lastReview: null },
    { category: "medication", state: "unknown", lastReview: null },
  ]);
  const old = perform((r) =>
    r.structured.createSafety({
      patientId,
      category: "allergy",
      label: "Teste",
      details: "Original",
    }),
  );
  const update = {
    expectedUpdatedAt: old.updatedAt,
    requestId: crypto.randomUUID(),
    details: "Confirmação sintética",
  };
  const first = perform((r) => r.structured.updateSafety(old.id, update));
  expect(perform((r) => r.structured.updateSafety(old.id, update))).toEqual(first);
  expect(() =>
    perform((r) => r.structured.updateSafety(old.id, update), { ...actor, id: "peer" }),
  ).toThrow("idempotência");
  expect(() =>
    perform((r) => r.structured.updateSafety(old.id, { ...update, details: "Outra intenção" })),
  ).toThrow("idempotência");
  expect(() =>
    perform((r) =>
      r.structured.updateSafety(old.id, {
        ...update,
        requestId: crypto.randomUUID(),
        details: "Edição concorrente",
      }),
    ),
  ).toThrow("outra sessão");
  expect(perform((r) => r.history("patientSafetyEntry", old.id))).toHaveLength(2);
  const review = (category: "allergy" | "medication") =>
    perform((r) =>
      r.structured.safetyChart(patientId).reviews.find((v) => v.category === category),
    );
  const snapshot = review("medication");
  if (!snapshot) throw Error("Missing medication state");
  const command = {
    requestId: crypto.randomUUID(),
    category: "medication",
    expectedRevision: snapshot.revision,
    disposition: "none_known",
  };
  const saved = perform((r) => r.structured.reviewSafety(patientId, command));
  expect(saved.safetyReviews?.medication).toMatchObject({
    reviewedBy: actor.id,
    revision: snapshot.revision,
    disposition: "none_known",
  });
  expect(perform((r) => r.structured.reviewSafety(patientId, command))).toEqual(saved);
  expect(() =>
    perform((r) => r.structured.reviewSafety(patientId, command), { ...actor, id: "peer" }),
  ).toThrow("idempotência");
  const moved = perform((r) =>
    r.structured.updateSafety(old.id, {
      requestId: crypto.randomUUID(),
      expectedUpdatedAt: first.updatedAt,
      category: "medication",
    }),
  );
  perform((r) =>
    r.structured.updateSafety(old.id, {
      requestId: crypto.randomUUID(),
      expectedUpdatedAt: moved.updatedAt,
      category: "allergy",
    }),
  );
  expect(review("medication")).toMatchObject({ state: "needs_review", hasActive: false });
  expect(() =>
    perform((r) =>
      r.structured.reviewSafety(patientId, { ...command, requestId: crypto.randomUUID() }),
    ),
  ).toThrow("outra sessão");
  expect(perform((r) => r.structured.reviewSafety(patientId, command))).toEqual(saved);
  expect(review("medication")?.state).toBe("needs_review");
});
