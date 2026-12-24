import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { AudioStreamId } from "@pluma/contracts/primitives/ids";
import { EncounterCaptureSession } from "@pluma/contracts/realtime/encounter-api";
import { EncounterAudioService } from "@pluma/server-runtime/encounter-audio";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { DeviceDelegatedRequest } from "@pluma/contracts/ai/device-execution";
import { createNativeHttpFixture, openSyntheticNote } from "./native-http-helpers";

test("device recognition is persisted through the authorized clinical audio pipeline without a server model", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const start = await api.send("/api/consultations/start", "POST", {
      aiPreference: "informed",
      patientId: patient.id,
    });
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
    const session = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => readVaultSession(vault, new Headers({ Cookie: api.cookie }))!),
        ),
      ),
    );
    const { id, name, role } = session.user;
    const actor = { id, name, role };
    const scope = await api.runtime.runPromise(
      Effect.flatMap(EncounterCollaboration, (c) => c.check(actor, consultation.id, true)),
    );
    const access = { actor, scope, sessionId: session.sessionId, connectionEpoch: 1 };
    const streamId = AudioStreamId.make(crypto.randomUUID());
    const config = {
      sampleRateHz: 16000,
      channels: 1,
      encoding: "pcm_s16le",
      frameDurationMs: 250,
      ttlSeconds: 300,
      execution: "device",
    } as const;
    const run = <A, E>(
      work: (service: typeof EncounterAudioService.Service) => Effect.Effect<A, E>,
    ) => api.runtime.runPromise(Effect.flatMap(EncounterAudioService, work));
    await expect(
      run((audio) =>
        audio.start({ ...access, captureExpiresAt: Date.now() + 10000 }, streamId, config),
      ),
    ).rejects.toThrow();
    await run((audio) => audio.start(access, streamId, config));
    const frame = { streamId, sequence: 0, pcm: new Uint8Array(8000) };
    const turn = {
      kind: "final",
      speaker: "unknown",
      segment: { id: "synthetic-1", speakerId: "speaker-0", revision: 1 },
      startedAtMs: 0,
      endedAtMs: 250,
      text: "Synthetic device transcript",
    } as const;
    await expect(run((audio) => audio.append(access, frame))).rejects.toThrow();
    await expect(
      run((audio) => audio.append(access, frame, [{ ...turn, endedAtMs: 10000 }])),
    ).rejects.toThrow();
    const resumed = { ...access, connectionEpoch: 2 };
    await expect(run((audio) => audio.resume(resumed, streamId, 1))).rejects.toThrow();
    expect(await run((audio) => audio.append(access, frame, [turn]))).toEqual({
      lastAckedSequence: 0,
    });
    expect(await run((audio) => audio.resume(resumed, streamId, 0))).toEqual({
      lastAckedSequence: 0,
    });
    const second = { ...frame, sequence: 1 };
    await expect(run((audio) => audio.append(access, second, []))).rejects.toThrow();
    await expect(run((audio) => audio.resume(access, streamId, 1))).rejects.toThrow();
    await expect(run((audio) => audio.abortDevice(access, streamId))).rejects.toThrow();
    await expect(run((audio) => audio.stop(access, streamId, []))).rejects.toThrow();
    await expect(run((audio) => audio.append(resumed, frame, [turn]))).rejects.toThrow();
    await expect(
      run((audio) => audio.append(resumed, { ...frame, sequence: 2 }, [])),
    ).rejects.toThrow();
    expect(await run((audio) => audio.append(resumed, second, []))).toEqual({
      lastAckedSequence: 1,
    });
    await run((audio) => audio.stop(resumed, streamId, []));
    const response = await api.send("/api/encounters/" + consultation.id + "/transcripts");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      expect.objectContaining({
        text: turn.text,
        recognition: "device",
        streamId,
        patientId: patient.id,
        encounterId: consultation.id,
      }),
    ]);

    const capture = Schema.decodeUnknownSync(EncounterCaptureSession)(
      await (
        await api.send("/api/encounters/" + consultation.id + "/capture-session", "POST", {})
      ).json(),
    );
    expect(consultation.aiPreferenceRecordedAt).toBe(consultation.startedAt);
    expect(consultation.aiPreferenceRecordedByUserId).toBe(id);
    const originalStream = AudioStreamId.make(crypto.randomUUID());
    await run((audio) => audio.start(access, originalStream, config));
    const secondStream = AudioStreamId.make(crypto.randomUUID());
    await run((audio) => audio.start(access, secondStream, config));
    const informed = await api.send("/api/consultations/" + consultation.id, "PATCH", {
      expectedUpdatedAt: consultation.updatedAt,
      aiPreference: "informed",
    });
    expect(informed.status).toBe(200);
    const identity = () =>
      api.runtime.runPromise(
        Effect.flatMap(EncounterCollaboration, (service) =>
          service.captureIdentity(capture.token, consultation.id),
        ),
      );
    // Repeating the same preference leaves the original grant in force.
    expect((await identity()).scope.vaultId).toBe(scope.vaultId);
    const declined = await api.send("/api/consultations/" + consultation.id, "PATCH", {
      expectedUpdatedAt: Schema.decodeUnknownSync(consultationOutputSchema)(await informed.json())
        .consultation.updatedAt,
      aiPreference: "declined",
    });
    expect(declined.status).toBe(200);
    await expect(identity()).rejects.toThrow("Este atendimento está no modo sem IA.");
    await expect(run((audio) => audio.stop(access, secondStream, []))).rejects.toThrow(
      "Este atendimento está no modo sem IA.",
    );
    await expect(
      run((audio) => audio.append(access, { ...frame, streamId: secondStream }, [turn])),
    ).rejects.toThrow("Fluxo de áudio indisponível.");
    await expect(run((audio) => audio.resume(access, secondStream, 0))).rejects.toThrow();
    const renewed = await api.send("/api/consultations/" + consultation.id, "PATCH", {
      expectedUpdatedAt: Schema.decodeUnknownSync(consultationOutputSchema)(await declined.json())
        .consultation.updatedAt,
      aiPreference: "informed",
    });
    expect(renewed.ok).toBe(true);
    const staleBundle = await api.runtime.runPromise(
      Effect.flatMap(EncounterAiService, (service) =>
        service.proposeEncounterBundle(
          access.actor,
          consultation.id,
          { scribe: true, score: true, rx: true },
          consultation.aiPreferenceRecordedAt ?? null,
        ),
      ),
    );
    expect(staleBundle.result).toEqual([]);
    expect(staleBundle.failure?.failure).toMatchObject({
      message: "A escolha de uso da IA mudou. Inicie uma nova operação.",
    });
    await expect(identity()).rejects.toThrow();
    await expect(run((audio) => audio.resume(access, originalStream, 0))).rejects.toThrow();
    const fresh = AudioStreamId.make(crypto.randomUUID());
    await run((audio) => audio.start(access, fresh, config));
    await run((audio) => audio.stop(access, fresh, []));
    const newGrant = await api.send(
      "/api/encounters/" + consultation.id + "/capture-session",
      "POST",
      {},
    );
    expect(newGrant.ok).toBe(true);
    expect(Schema.decodeUnknownSync(EncounterCaptureSession)(await newGrant.json()).token).not.toBe(
      capture.token,
    );
    expect(
      await (await api.send("/api/encounters/" + consultation.id + "/transcripts")).json(),
    ).toHaveLength(1);
  } finally {
    await api.close();
  }
});

test("foreground score proposal delegates decisions to the authenticated device", async () => {
  const api = await createNativeHttpFixture();
  try {
    const patient = await api.patient();
    const start = await api.send("/api/consultations/start", "POST", {
      aiPreference: "informed",
      patientId: patient.id,
    });
    const { consultation } = Schema.decodeUnknownSync(consultationOutputSchema)(await start.json());
    const actor = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (lifecycle) =>
        lifecycle.withVault((vault) =>
          Effect.sync(() => {
            const { id, name, role } = readVaultSession(
              vault,
              new Headers({ Cookie: api.cookie }),
            )!.user;
            return { id, name, role };
          }),
        ),
      ),
    );
    const note = await openSyntheticNote(api.runtime, actor, consultation.id);
    {
      await note.append("Synthetic clinical note for score selection.");
      const id = crypto.randomUUID();
      const base = "/api/encounters/" + consultation.id;
      const taskUrl = base + "/device-delegation/" + id;
      const proposal = api.send(
        base + "/scores/propose?deviceRequest=" + id + "&deviceDecision=1",
        "POST",
        {},
      );
      let tasks = 0;
      let completed = false;
      void proposal.then(
        () => {
          completed = true;
          return undefined;
        },
        () => {
          completed = true;
          return undefined;
        },
      );
      try {
        expect((await api.send(taskUrl, "GET", undefined, "")).status).toBe(401);
        const decode = Schema.decodeUnknownSync(
          Schema.NullOr(Schema.Struct({ id: Schema.String, request: DeviceDelegatedRequest })),
        );
        for (let i = 0; i < 100; i++) {
          if (completed) break;
          // eslint-disable-next-line no-await-in-loop -- Complete each delegated task before polling for another.
          const task = decode(await (await api.send(taskUrl)).json());
          if (task) {
            expect(task.request.kind).toBe("decide");
            if (task.request.kind !== "decide") throw new Error("Unexpected request");
            tasks++;
            const answers = Object.fromEntries(
              Object.keys(task.request.questions).map((key) => [key, { type: "noul", noul: 0 }]),
            );
            // eslint-disable-next-line no-await-in-loop -- The foreground request consumes this task.
            expect(
              (
                await api.send(taskUrl, "POST", {
                  taskId: task.id,
                  result: { kind: "decide", answers },
                })
              ).status,
            ).toBe(200);
          }
          // eslint-disable-next-line no-await-in-loop -- Bound the polling delay in the integration test.
          await Bun.sleep(20);
        }
        expect(completed).toBe(true);
        expect(tasks).toBeGreaterThan(0);
        const result = await proposal;
        expect(result.status).toBe(200);
        expect(result.headers.get("x-pluma-device-delegation")).toBe("attached");
        expect(await result.json()).toEqual([]);
      } finally {
        await note.close();
      }
    }
  } finally {
    await api.close();
  }
});
