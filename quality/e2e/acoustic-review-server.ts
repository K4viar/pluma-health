import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { Effect } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { NativePatientOutputSchema } from "@pluma/contracts/native-patient";
import { prepareTranscriptFinal } from "../../packages/clinical-facts/src/record";
import { nativeVaultReducer } from "../../packages/projections/src/system-audit";
import { readVaultSession } from "../../packages/server-runtime/src/auth/local-auth";
import { VaultLifecycleService } from "../../packages/server-runtime/src/services/vault-lifecycle";
import { startNativeApplication } from "../../apps/server/src/server";
import { PlumaApiClient } from "../../tooling/ai-e2e/client";

const { values } = parseArgs({
  options: {
    vault: { type: "string" },
    port: { type: "string" },
    "web-origin": { type: "string" },
    "no-open": { type: "boolean" },
  },
});
if (!values.vault || !values["web-origin"]) throw new Error("Missing disposable fixture location");
const app = await startNativeApplication({
  vaultPath: values.vault,
  port: Number(values.port),
  webOrigin: values["web-origin"],
});
const shutdown = () => void app.shutdown();
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
try {
  const client = new PlumaApiClient(app.url);
  const { credentials } = await client.bootstrapDisposableVault({ aiSettings: {} });
  const { patient } = await client.decodeCall("/api/patients", NativePatientOutputSchema, "POST", {
    requestId: crypto.randomUUID(),
    demographics: {
      fullName: "Paciente Revisão de Áudio",
      documentId: "52998224725",
      dateOfBirth: "1956-01-01",
      sexGender: "female",
    },
  });
  const { consultation } = await client.decodeCall(
    "/api/consultations/start",
    consultationOutputSchema,
    "POST",
    { aiPreference: "informed", patientId: patient.id },
  );
  await client.call("/api/consultations/" + consultation.id, "PATCH", {
    expectedUpdatedAt: consultation.updatedAt,
    reasonForEncounter:
      "Pneumonia. CURB-65. Nega confusão. PAS 120; PAD 70; idade 70; ureia 5 mmol/L.",
  });
  const streamId = crypto.randomUUID();
  await app.runtime.runPromise(
    Effect.flatMap(VaultLifecycleService, (lifecycle) =>
      lifecycle.withVault((vault) =>
        Effect.sync(() => {
          const { id, name, role } = readVaultSession(
            vault,
            new Headers({ Cookie: client.sessionCookie }),
          )!.user;
          // This archived four-second slice exercises clip bounds and transport, not speech recognition.
          const pcm = readFileSync(
            new URL("../../apps/local-ai/portable/speech-test.pcm", import.meta.url),
          ).subarray(0, 128000);
          vault.writeBlob(patient.id, streamId, [pcm], {
            retentionPolicy: "ephemeral_audio",
            expiresAt: new Date(Date.now() + 3600000).toISOString(),
          });
          const turns = [
            {
              id: "u-polar",
              text: "Fico em segura para sair sozinha.",
              surface: "em segura",
              alternative: "insegura",
              start: 0,
              end: 1300,
              from: 320,
              to: 880,
            },
            {
              id: "u-fr",
              text: "FR 32 irpm.",
              surface: "32",
              alternative: "22",
              start: 1300,
              end: 2500,
              from: 1520,
              to: 1840,
            },
            {
              id: "u-allergy",
              text: "Relata alergia a amoxicilina.",
              surface: "amoxicilina",
              alternative: "amitriptilina",
              start: 2500,
              end: 4000,
              from: 3000,
              to: 3600,
            },
          ];
          for (const [sequence, turn] of turns.entries()) {
            const offset = turn.text.indexOf(turn.surface);
            vault.append(
              prepareTranscriptFinal(
                { id, name, role },
                {
                  factType: "transcript_final",
                  turnId: crypto.randomUUID(),
                  streamId,
                  patientId: patient.id,
                  encounterId: consultation.id,
                  sequence,
                  text: turn.text,
                  speaker: "unknown",
                  startedAtMs: turn.start,
                  endedAtMs: turn.end,
                  recordedAt: new Date().toISOString(),
                  audioBlobId: streamId,
                  diarizationReconciled: false,
                  segment: { id: "1-" + sequence, speakerId: "1", revision: 2 },
                  uncertainties: [
                    {
                      id: turn.id,
                      kind: "substitution",
                      surfaceText: turn.surface,
                      alternatives: [
                        { text: turn.alternative, supportCount: 1, beamSize: 4, deltaScore: 0.07 },
                      ],
                      startChar: offset,
                      endChar: offset + turn.surface.length,
                      wordConfidence: 0.81,
                      triggerReasons: ["tight_beam_tie"],
                      startMs: turn.from,
                      endMs: turn.to,
                    },
                  ],
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }
        }),
      ),
    ),
  );
  writeFileSync(
    join(dirname(values.vault), "acoustic-fixture.json"),
    JSON.stringify({ credentials, encounterId: consultation.id, patientId: patient.id }),
    { mode: 0o600, flag: "wx" },
  );
  process.stdout.write(
    JSON.stringify({
      type: "native-server.ready",
      origin: app.url,
      port: app.port,
      scope: "native-clinical",
      runtime: Bun.version,
    }) + "\n",
  );
} catch (error) {
  await app.shutdown();
  throw error;
}
