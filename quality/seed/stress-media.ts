import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { Effect, Schema } from "effect";
import { ClinicianId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import type { Consultation } from "@pluma/contracts/consultation";
import { calculateEffect } from "@pluma/medcalc-core/engine";
import { getLeanCalculatorSpec } from "@pluma/medcalc-core/lean/index";
import { createNativeLeanEngineAdapter } from "@pluma/medcalc-core/lean/native";
import { cageResultSchema } from "@pluma/medcalc-core/apps/habits-screening-prevention/cage/schema";
import {
  prepareAcceptedScoreFact,
  prepareTranscriptFinal,
} from "../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../packages/projections/src/system-audit";
import {
  listEncounterTranscriptTurns,
  listPatientAcceptedScores,
} from "../../packages/projections/src/longitudinal";
import { YjsRoomManager, YjsRoomManagerLive } from "../../packages/realtime-sync/src";
import { ClinicalContext } from "../../packages/server-runtime/src/native-clinical/context";
import { renderRichTextToHtml } from "../../packages/clinical-domain/src/payload";
import { NativeClinicalRepository } from "../../packages/server-runtime/src/services/native-clinical";
import { stableId } from "../../packages/server-runtime/src/services/encounter-identity";
import type { Vault } from "../../packages/vault-store/src";
import type { ChaoticClinicManifest } from "./contract";
import { stressReport, stressSeries } from "./stress-media-files";

const dialogues = [
  [
    "Como passou desde a última consulta?",
    "Dormi melhor e consegui caminhar pela manhã.",
    "Sentiu algum desconforto novo durante a caminhada?",
    "Não. Vim conversar sobre meus exames.",
  ],
  [
    "Trouxe o registro das medidas desta semana?",
    "Anotei as medidas em casa como combinamos.",
    "Vou conferir o relatório enviado hoje.",
    "Também trouxe os exames da semana passada.",
  ],
  [
    "Qual foi a principal mudança desde o retorno?",
    "O cansaço diminuiu durante minhas atividades.",
    "Conseguiu manter a rotina das refeições?",
    "Sim. Fiz um registro para mostrar na consulta.",
  ],
];
const slotMs = 4000;
const turnsPerDialogue = 4;
const recordingBytes = turnsPerDialogue * slotMs * 32;
const cageInput = { cutDown: true, annoyed: false, guilty: true, eyeOpener: false };
const screeningNote =
  "CAGE sintético revisado: reduzir consumo sim; irritação não; culpa sim; beber ao acordar não.";

function clinicalRepo(vault: Vault, manifest: ChaoticClinicManifest, index: number) {
  const { id, name } = manifest.accounts.clinicians[index % 2]!;
  return new NativeClinicalRepository(new ClinicalContext(vault, { id, name, role: "clinician" }));
}

function recordCapture(
  repo: NativeClinicalRepository,
  encounter: Consultation,
  index: number,
  speech: Buffer,
  ordinal: number,
) {
  const live = encounter.status === "in_progress";
  const streamId = stableId("stress-voice", encounter.id);
  const clipMs = turnsPerDialogue * slotMs;
  const started = Date.parse(encounter.startedAt);
  const end = encounter.completedAt ? Date.parse(encounter.completedAt) : Date.now();
  const availableCycles = Math.floor((end - started) / clipMs);
  const requestedCycles = live ? (index % 250 === 0 ? 64 : 3 + (index % 6)) : 1;
  const cycles = Math.min(requestedCycles, availableCycles);
  if (cycles < 1) return;
  const transcripts = turnsPerDialogue * cycles;
  const dialogueIndex = (cycle: number) => (index + ordinal + cycle) % dialogues.length;
  const start = live ? end - transcripts * slotMs : started;
  if (live) {
    repo.context.vault.writeBlob(
      encounter.patientId,
      streamId,
      Array.from({ length: cycles }, (_, cycle) => {
        const startByte = dialogueIndex(cycle) * recordingBytes;
        return speech.subarray(startByte, startByte + recordingBytes);
      }),
      {
        retentionPolicy: "ephemeral_audio",
        ttlSeconds: 86_400,
      },
    );
  }
  for (let sequence = 0; sequence < transcripts; sequence++) {
    const turnId = stableId("transcript", streamId, String(sequence));
    const record = prepareTranscriptFinal(
      repo.context.actor,
      {
        factType: "transcript_final",
        patientId: encounter.patientId,
        encounterId: encounter.id,
        streamId,
        sequence,
        turnId,
        text: dialogues[dialogueIndex(Math.floor(sequence / turnsPerDialogue))]![
          sequence % turnsPerDialogue
        ]!,
        speaker: sequence % 2 === 0 ? "clinician" : "patient",
        diarizationReconciled: false,
        startedAtMs: sequence * slotMs,
        endedAtMs: (sequence + 1) * slotMs,
        recordedAt: new Date(start + (sequence + 1) * slotMs).toISOString(),
        ...(live ? { audioBlobId: streamId } : {}),
      },
      turnId,
    );
    repo.context.vault.append(record, nativeVaultReducer);
  }
}

async function evaluatedScreening() {
  const engine = createNativeLeanEngineAdapter();
  try {
    const evaluated = await Effect.runPromise(calculateEffect("cage", cageInput, engine));
    const spec = await getLeanCalculatorSpec("cage", undefined, engine);
    if (!spec || evaluated.engineRuntime !== "lean-native") throw Error("Motor CAGE indisponível.");
    const result = Schema.decodeUnknownSync(cageResultSchema)(evaluated.value);
    return {
      calculatorId: "cage",
      calculatorName: spec.name,
      calculatorVersion: spec.clinicalVersion,
      scoreDisplay: `${result.score} ${result.unit}`,
      numericScore: result.score,
      category: result.interpretation.summary,
      severity: result.interpretation.severity,
      interpretation: result.interpretation.summary,
      engineStamp: evaluated.engineStamp,
      references: spec.references.map((citation) => ({ citation })),
    };
  } finally {
    await engine.dispose?.();
  }
}

function collaborativeSnapshot(visit: Consultation, clinicianId: string, update?: Uint8Array) {
  const encounterId = EncounterId.make(visit.id);
  const patientId = PatientId.make(visit.patientId);
  return Effect.runSync(
    Effect.gen(function* () {
      const rooms = yield* YjsRoomManager;
      yield* rooms.joinRoom(
        { roomId: encounterId, encounterId, patientId },
        {
          clinicianId: ClinicianId.make(clinicianId),
          deviceKind: "desktop",
          clientId: 1,
          send: () => {},
        },
        undefined,
        update ? { update } : { content: visit.richTextContentJson.content ?? [] },
      );
      return yield* rooms.exportSnapshot(encounterId);
    }).pipe(Effect.provide(YjsRoomManagerLive)),
  );
}

function saveCollaborativeDraft(repo: NativeClinicalRepository, visit: Consultation) {
  const snapshot = collaborativeSnapshot(visit, repo.context.actor.id);
  const richTextContentJson = snapshot.note.contentJson;
  const blobId = crypto.randomUUID();
  repo.context.vault.writeBlob(visit.patientId, blobId, [snapshot.update]);
  repo.context.save(
    "consultation",
    visit.id,
    {
      ...visit,
      richTextContentJson,
      renderedHtml: renderRichTextToHtml(richTextContentJson),
      yjsSnapshotBlobId: blobId,
      updatedAt: repo.context.now(visit.updatedAt),
    },
    { expectedUpdatedAt: visit.updatedAt, blobId },
    {
      reason: "Rascunho colaborativo sintético confirmado",
      type: "ConsultationUpdated.v1",
    },
  );
  repo.encounters.saveDraft(visit.id, {
    expectedRevision: null,
    title: visit.title,
    consultationDate: visit.consultationDate,
    assessment: visit.assessment,
    plan: visit.plan,
    reasonForEncounter: visit.reasonForEncounter,
    richTextContentJson,
  });
  repo.encounters.saveFormDraft(visit.id, "vitals", {
    expectedRevision: null,
    payload: { heartRateBpm: 78, weightKg: 72 },
  });
}

export async function prepareStressMedia() {
  const screening = await evaluatedScreening();
  const speech = gunzipSync(readFileSync(new URL("./stress-media-pt-br.pcm.gz", import.meta.url)));
  assert.equal(speech.length, dialogues.length * recordingBytes);
  return (vault: Vault, manifest: ChaoticClinicManifest, index: number) => {
    const repo = clinicalRepo(vault, manifest, index);
    const patient = manifest.patients[index]!;
    const encounters = [...patient.encounterIds.completed, ...patient.encounterIds.active];
    for (const [ordinal, id] of encounters.entries()) {
      const visit = repo.encounters.get(id);
      assert.equal(visit.patientId, patient.id);
      recordCapture(repo, visit, index, speech, ordinal);
      if (visit.status === "in_progress") saveCollaborativeDraft(repo, visit);
    }
    const id = encounters.at(-1)!;
    const common = {
      patientId: patient.id,
      consultationId: id,
      notes: "Arquivo sintético para o ensaio.",
    };
    for (const file of [
      {
        mimeType: "application/pdf",
        documentType: "report",
        fileName: "apendice.pdf",
        title: "Apêndice do acompanhamento",
        bytes: stressReport(index),
      },
      {
        mimeType: "text/csv",
        documentType: "exam_result",
        fileName: "serie.csv",
        title: "Traçado sintético seriado",
        bytes: stressSeries(index),
      },
    ]) {
      repo.documents.createArchive({
        ...common,
        title: file.title,
        fileName: file.fileName,
        mimeType: file.mimeType,
        documentType: file.documentType,
        contentBase64: file.bytes.toString("base64"),
        sizeBytes: file.bytes.length,
      });
    }
    const note = repo.encounterDocuments.createDocument(id, {
      kind: "report",
      title: "Entrevista CAGE sintética",
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: screeningNote }] }],
      },
    });
    const evidence = {
      sourceKind: "manual_note",
      sourceId: note.id,
      excerpt: screeningNote,
    } as const;
    const proposalId = crypto.randomUUID(),
      acceptedAt = repo.context.now(),
      scoreId = stableId("accepted-score", proposalId);
    repo.context.vault.append(
      prepareAcceptedScoreFact(
        repo.context.actor,
        {
          ...screening,
          factType: "accepted_score",
          patientId: patient.id,
          encounterId: id,
          proposalId,
          scoreId,
          engineStamp: { ...screening.engineStamp, computedAt: acceptedAt },
          acceptedAt,
          acceptedByClinicianId: repo.context.actor.id,
          inputs: Object.fromEntries(
            Object.entries(cageInput).map(([key, value]) => [
              key,
              value
                ? { state: "Confirmed", value, evidence }
                : { state: "ExplicitlyDenied", evidence },
            ]),
          ),
        },
        scoreId,
      ),
      nativeVaultReducer,
    );
  };
}

export function validateStressMedia(vault: Vault, manifest: ChaoticClinicManifest, index: number) {
  const repo = clinicalRepo(vault, manifest, index),
    patient = manifest.patients[index]!;
  const encounters = [...patient.encounterIds.completed, ...patient.encounterIds.active];
  const id = encounters.at(-1)!;
  const files = repo.context
    .list("patientDocument", patient.id)
    .map((r) => r.entity)
    .filter((f) => f.consultationId === id);
  for (const [name, bytes] of [
    ["apendice.pdf", stressReport(index)],
    ["serie.csv", stressSeries(index)],
  ] as const) {
    const file = files.find((f) => f.fileName === name);
    assert(file && file.patientId === patient.id && file.sizeBytes === bytes.length);
    assert.equal(vault.blobInfo(file.id).scopeId, patient.id);
    assert(vault.readBlob(file.id).equals(bytes));
  }
  for (const [ordinal, encounter] of encounters.entries()) {
    const visit = repo.encounters.get(encounter);
    if (visit.status === "in_progress") {
      const snapshot = visit.yjsSnapshotBlobId;
      assert(snapshot && vault.blobInfo(snapshot).scopeId === patient.id);
      const hydrated = collaborativeSnapshot(
        visit,
        repo.context.actor.id,
        vault.readBlob(snapshot),
      );
      assert.deepEqual(hydrated.note.contentJson, visit.richTextContentJson);
      assert(
        repo.encounters.getDraft(encounter) && repo.encounters.getFormDraft(encounter, "vitals"),
      );
    }
    const turns = listEncounterTranscriptTurns(vault, patient.id, encounter);
    if (
      visit.completedAt &&
      Date.parse(visit.completedAt) - Date.parse(visit.startedAt) < turnsPerDialogue * slotMs
    ) {
      assert.equal(turns.length, 0);
      continue;
    }
    if (
      !turns.length &&
      !visit.completedAt &&
      Date.parse(visit.updatedAt) - Date.parse(visit.startedAt) < turnsPerDialogue * slotMs
    )
      continue;
    const dialogueIndex = (index + ordinal) % dialogues.length;
    assert(turns.length >= turnsPerDialogue && turns[0]?.text === dialogues[dialogueIndex]![0]);
    if (!patient.encounterIds.active.includes(encounter)) continue;
    const audio = turns[0]?.audioBlobId;
    assert(audio);
    const info = vault.blobInfo(audio);
    assert(info.retentionPolicy === "ephemeral_audio" && info.scopeId === patient.id);
    const pcm = vault.readBlob(audio, 64 * 1024 * 1024);
    const speech = gunzipSync(
      readFileSync(new URL("./stress-media-pt-br.pcm.gz", import.meta.url)),
    );
    assert.equal(pcm.length, turns.length * slotMs * 32);
    assert(
      pcm
        .subarray(0, recordingBytes)
        .equals(
          speech.subarray(dialogueIndex * recordingBytes, (dialogueIndex + 1) * recordingBytes),
        ),
    );
  }
  const score = listPatientAcceptedScores(vault, patient.id, id).find(
    (s) => s.calculatorId === "cage",
  );
  assert(
    score?.engineStamp.engine === "medcalc-lean" &&
      score.acceptedByClinicianId === repo.context.actor.id,
  );
}
