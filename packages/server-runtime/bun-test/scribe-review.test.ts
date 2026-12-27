import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { ScribeDecisionList } from "@pluma/contracts/ai/scribe-decision";
import type { NativeActor } from "@pluma/contracts/native-patient";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { makeNativeRuntime } from "../src/native-runtime";
import { EncounterAiService } from "../src/services/encounter-ai";
import { EncounterCollaboration } from "../src/services/encounter-collaboration";
import { NativeClinicalService } from "../src/services/native-clinical";
import { NativePatientService } from "../src/services/native-patient";
import { VaultLifecycleService } from "../src/services/vault-lifecycle";

const phrase = "Tosse seca.";
const scribeMock = () =>
  new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [
        {
          type: "text",
          text: JSON.stringify({
            sections: [
              {
                section: "História",
                content: phrase,
                citations: [{ turnIndex: 0, excerpt: phrase }],
              },
            ],
          }),
        },
      ],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 5, text: 5, reasoning: undefined },
      },
      warnings: [],
    }),
  });

test("decideScribe returns empty insertions when accepted text is already inside an existing paragraph, and commitYjsSnapshot withholds untrusted receipt attribution", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pluma-scribe-taint-"));
  const runtime = makeNativeRuntime(join(directory, "clinic.plumavault"), {
    models: { models: { scribe: scribeMock() } },
  });
  const clinician: NativeActor = { id: "clinician-1", name: "Dra. Um", role: "clinician" };
  try {
    await runtime.runPromise(
      Effect.gen(function* () {
        const vault = yield* VaultLifecycleService;
        const patients = yield* NativePatientService;
        const clinical = yield* NativeClinicalService;
        const collab = yield* EncounterCollaboration;
        const ai = yield* EncounterAiService;
        yield* vault.create("SYNTHETIC_SCRIBE_TAINT_RECOVERY");
        const patient = yield* patients.register(clinician, {
          requestId: crypto.randomUUID(),
          demographics: {
            fullName: "Paciente Sintético",
            dateOfBirth: "1980-01-01",
            sexGender: "female",
            documentId: "52998224725",
          },
        });
        const encounter = yield* clinical.perform(clinician, (repo) => {
          const started = repo.encounters.start({
            patientId: patient.id,
            aiPreference: "informed",
          });
          return repo.encounters.update(started.id, {
            expectedUpdatedAt: started.updatedAt,
            reasonForEncounter: "Nota prévia. Tosse seca.",
          });
        });
        yield* vault.withVault((v) =>
          Effect.sync(() => {
            v.append(
              prepareTranscriptFinal(
                { id: clinician.id, name: clinician.name, role: clinician.role },
                {
                  factType: "transcript_final",
                  patientId: patient.id,
                  encounterId: encounter.id,
                  turnId: crypto.randomUUID(),
                  streamId: crypto.randomUUID(),
                  sequence: 0,
                  speaker: "patient",
                  text: phrase,
                  startedAtMs: 0,
                  endedAtMs: 1200,
                  diarizationReconciled: false,
                  recordedAt: new Date().toISOString(),
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }),
        );

        const scope = yield* collab.check(clinician, encounter.id, true);
        const room = yield* collab.joinRoom(clinician, scope, {
          clientId: 101,
          deviceKind: "desktop",
          send: () => {},
        });
        try {
          // Existing manual note already contains "Tosse seca." inside "Nota prévia. Tosse seca.".
          const draft = yield* ai.proposeScribe(clinician, encounter.id);
          const supported = draft.grounding?.claims.find((c) => c.status === "supported");
          if (!supported) {
            expect(draft.grounding?.claims.some((c) => c.status === "documented")).toBe(true);
            return;
          }
          const decision = yield* ai.decideScribe(clinician, encounter.id, {
            requestId: crypto.randomUUID(),
            proposalId: draft.proposalId,
            decisions: [{ claimId: supported.id, action: "accept" }],
          });
          expect(decision.receipt.status).toBe("draft_only");
          expect(decision.insertions).toEqual([]);

          const commit = yield* collab.commitYjsSnapshot(
            clinician,
            encounter.id,
            encounter.updatedAt,
            [decision.receipt.id],
          );
          expect(commit.recordedScribeReceiptIds).toEqual([]);
          const reviews = Schema.decodeUnknownSync(ScribeDecisionList)(
            yield* ai.scribeReceipts(clinician, encounter.id),
          );
          expect(reviews.receipts).toMatchObject([
            { id: decision.receipt.id, status: "draft_only" },
          ]);
          const exported = yield* clinical.perform(clinician, (repo) =>
            repo.chart(patient.id, "Verificação sintética de autoria."),
          );
          expect(exported.recordedScribeUses).toEqual([]);
        } finally {
          yield* room.disconnect();
        }
      }),
    );
  } finally {
    await runtime.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}, 25_000);
