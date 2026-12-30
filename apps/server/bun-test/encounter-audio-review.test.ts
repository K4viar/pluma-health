import { expect, test } from "bun:test";
import { MockLanguageModelV4 } from "ai/test";
import { Effect, Schema } from "effect";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { AcousticUncertainty, AudioReviewTelemetry } from "@pluma/contracts/realtime/audio-stream";
import { EncounterCaptureSession } from "@pluma/contracts/realtime/encounter-api";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { createNativeHttpFixture } from "./native-http-helpers";

test("audio review returns the scoped PCM window and commits one resolution on concurrent retries", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const start = await api.send("/api/consultations/start", "POST", {
      patientId: patient.id,
      aiPreference: "informed",
    });
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
    const span = {
      kind: "substitution",
      surfaceText: "original",
      alternatives: [{ text: "alternativa", supportCount: 1, beamSize: 4, deltaScore: 0.06 }],
      wordConfidence: 0.7,
      triggerReasons: ["tight_beam_tie"],
    } as const;
    const samples = Uint8Array.from({ length: 102400 }, (_, index) => Math.floor(index / 2) % 251);
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const { id, name, role } = readVaultSession(
              vault,
              new Headers({ Cookie: api.cookie }),
            )!.user;
            for (const [sequence, expired] of [false, true].entries()) {
              const streamId = crypto.randomUUID();
              vault.writeBlob(patient.id, streamId, [samples], {
                retentionPolicy: "ephemeral_audio",
                expiresAt: new Date(Date.now() + (expired ? -60000 : 60000)).toISOString(),
              });
              vault.append(
                prepareTranscriptFinal(
                  { id, name, role },
                  {
                    factType: "transcript_final",
                    turnId: crypto.randomUUID(),
                    streamId,
                    encounterId: consultation.id,
                    patientId: patient.id,
                    sequence,
                    text: "original original",
                    speaker: "unknown",
                    segment: { id: "1-1", speakerId: "1", revision: 3 },
                    startedAtMs: 0,
                    endedAtMs: 3200,
                    diarizationReconciled: false,
                    audioBlobId: streamId,
                    recordedAt: new Date().toISOString(),
                    uncertainties: [
                      {
                        ...span,
                        id: expired ? "expired-start" : "start",
                        startMs: 100,
                        endMs: 200,
                      },
                      { ...span, id: expired ? "expired-end" : "end", startMs: 2200, endMs: 3100 },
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
    const base = `/api/encounters/${consultation.id}`;
    const checkWave = async (id: string, from: number, to: number) => {
      const response = await api.send(`${base}/uncertainties/${id}/audio`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/wav");
      expect(response.headers.get("cache-control")).toBe("no-store");
      const wave = Buffer.from(await response.arrayBuffer());
      expect(wave.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wave.toString("ascii", 8, 12)).toBe("WAVE");
      expect(wave.readUInt16LE(20)).toBe(1);
      expect(wave.readUInt16LE(22)).toBe(1);
      expect(wave.readUInt32LE(24)).toBe(16000);
      expect(wave.readUInt16LE(34)).toBe(16);
      expect(wave.readUInt32LE(40)).toBe(to - from);
      expect(wave.subarray(44).equals(samples.subarray(from, to))).toBe(true);
    };
    await Promise.all([checkWave("start", 0, 22400), checkWave("end", 54400, 102400)]);
    expect((await api.send(base + "/uncertainties/expired-start/audio")).status).toBe(404);
    expect((await api.send(base + "/uncertainties/missing/audio")).status).toBe(404);
    const other = await api.patient("52998224725");
    const otherStart = await api.send("/api/consultations/start", "POST", { patientId: other.id });
    const otherId = Schema.decodeUnknownSync(consultationOutputSchema)(await otherStart.json())
      .consultation.id;
    expect((await api.send(`/api/encounters/${otherId}/uncertainties/end/audio`)).status).toBe(404);
    const grant = Schema.decodeUnknownSync(EncounterCaptureSession)(
      await (await api.send(base + "/capture-session", "POST", {})).json(),
    );
    const point = base + "/uncertainties/end";
    expect(
      (await api.send(point + "/audio?captureToken=" + grant.token, "GET", undefined, "")).status,
    ).toBe(401);
    const viewer = {
      name: "Leitora Sintética",
      role: "viewer",
      email: "reviewer@example.invalid",
      password: "SYNTHETIC_VIEWER_PASSWORD_17be",
      crm: "CRM/PR 556677",
      specialty: "Clínica Geral",
    };
    expect((await api.send("/api/users", "POST", viewer)).status).toBe(201);
    const login = await api.send(
      "/api/auth/sign-in/password",
      "POST",
      { email: viewer.email, password: viewer.password },
      "",
    );
    expect(login.status).toBe(200);
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const pick = {
      status: "replaced_with_alternative",
      chosenText: "alternativa",
      reviewTimeMs: 1450,
    };
    expect((await api.send(point, "PATCH", pick, cookie)).status).toBe(403);
    expect((await api.send(point + "/audio", "GET", undefined, cookie)).status).toBe(403);
    expect((await api.send(point, "PATCH", { ...pick, chosenText: "outra" })).status).toBe(400);
    const [first, duplicate] = await Promise.all([
      api.send(point, "PATCH", pick),
      api.send(point, "PATCH", pick),
    ]);
    expect([first.status, duplicate.status]).toEqual([200, 200]);
    const resolved = Schema.decodeUnknownSync(AcousticUncertainty)(await first.json());
    expect(resolved).toMatchObject({ id: "end", ...pick, resolvedAt: expect.any(String) });
    expect(await duplicate.json()).toEqual(resolved);
    expect(
      (await api.send(point, "PATCH", { status: "confirmed_original", reviewTimeMs: 100 })).status,
    ).toBe(409);
    const telemetry = Schema.decodeUnknownSync(AudioReviewTelemetry)(
      await (await api.send(base + "/audio-review/telemetry")).json(),
    );
    expect(telemetry).toMatchObject({
      funnel1Count: 4,
      replacedCount: 1,
      confirmedOriginalCount: 0,
      avgReviewTimeMs: 1450,
    });
    const facts = await api.clinicalFacts();
    expect(facts.filter(({ content }) => content.type === "TranscriptReviewed.v1")).toHaveLength(1);
    const documented = await api.send(`/api/consultations/${consultation.id}`, "PATCH", {
      expectedUpdatedAt: consultation.updatedAt,
      reasonForEncounter: "Revisão sintética",
      assessment: "Avaliação sintética",
      plan: "Plano sintético",
    });
    const { consultation: current } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await documented.json(),
    );
    expect(
      (
        await api.send(`/api/consultations/${consultation.id}/complete`, "POST", {
          expectedUpdatedAt: current.updatedAt,
        })
      ).status,
    ).toBe(200);
    expect((await api.send(base + "/uncertainties/start", "PATCH", pick)).status).toBe(409);
  } finally {
    await api.close();
  }
}, 15000);

test("a manual correction during inference rejects the stale audio review and an idempotent retry uses the note", async () => {
  const entered = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const text = "Uso hidralazina 25 mg.";
  const scribe = new MockLanguageModelV4({
    doGenerate: async () => {
      entered.resolve();
      await finish.promise;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              sections: [
                {
                  section: "Medicamentos",
                  content: text,
                  citations: [{ turnIndex: 0, excerpt: text }],
                },
              ],
            }),
          },
        ],
        finishReason: { unified: "stop", raw: "stop" },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  const api = await createNativeHttpFixture({ models: { models: { scribe } } });
  try {
    const patient = await api.patient();
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(
      await (
        await api.send("/api/consultations/start", "POST", {
          patientId: patient.id,
          aiPreference: "informed",
        })
      ).json(),
    );
    const id = "u_1-1_0";
    const turnId = crypto.randomUUID();
    await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const {
              id: actorId,
              name,
              role,
            } = readVaultSession(vault, new Headers({ Cookie: api.cookie }))!.user;
            vault.append(
              prepareTranscriptFinal(
                { id: actorId, name, role },
                {
                  factType: "transcript_final",
                  patientId: patient.id,
                  encounterId: consultation.id,
                  turnId,
                  streamId: crypto.randomUUID(),
                  sequence: 0,
                  text,
                  speaker: "unknown",
                  startedAtMs: 0,
                  endedAtMs: 1700,
                  recordedAt: new Date().toISOString(),
                  diarizationReconciled: false,
                  segment: { id: "1-1", speakerId: "1", revision: 2 },
                  uncertainties: [
                    {
                      id,
                      kind: "substitution",
                      surfaceText: "hidralazina",
                      alternatives: [
                        { text: "hidroxizina", supportCount: 1, beamSize: 4, deltaScore: 0.06 },
                      ],
                      triggerReasons: ["tight_beam_tie"],
                      wordConfidence: 0.83,
                      startMs: 320,
                      endMs: 1200,
                    },
                  ],
                },
                crypto.randomUUID(),
              ),
              nativeVaultReducer,
            );
          }),
        ),
      ),
    );
    const path = "/api/encounters/" + consultation.id;
    const propose = () => api.send(path + "/scribe/propose", "POST", {});
    const reviewFacts = async () =>
      (await api.clinicalFacts()).filter(({ content }) => content.type === "TranscriptReviewed.v1");
    const outstanding = propose();
    await Promise.race([
      entered.promise,
      outstanding.then((response) => {
        throw new Error("Modelo não acionado: " + response.status);
      }),
    ]);
    const note = "Usa hidroxizina 25 mg.";
    try {
      expect(
        (
          await api.send("/api/consultations/" + consultation.id, "PATCH", {
            expectedUpdatedAt: consultation.updatedAt,
            assessment: note,
          })
        ).status,
      ).toBe(200);
    } finally {
      finish.resolve();
    }
    expect((await outstanding).status).toBe(409);
    expect(await reviewFacts()).toHaveLength(0);
    const fresh = await propose();
    expect(fresh.status).toBe(200);
    expect(await fresh.json()).toMatchObject({
      sections: { avaliação: note },
      resolvedByDoctorNoteIds: [id],
    });
    expect((await propose()).status).toBe(200);
    expect(await reviewFacts()).toHaveLength(1);
    expect(await (await api.send(path + "/transcripts")).json()).toMatchObject([
      {
        turnId,
        text,
        uncertainties: [{ id, status: "resolved_by_note", chosenText: "hidroxizina" }],
      },
    ]);
    expect(await (await api.send(path + "/audio-review/telemetry")).json()).toMatchObject({
      funnel1Count: 1,
      funnel2PromotedCount: 0,
      resolvedByNoteCount: 1,
    });
  } finally {
    finish.resolve();
    await api.close();
  }
}, 15000);
