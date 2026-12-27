import { readFileSync } from "node:fs";
import { expect, spyOn, test } from "bun:test";
import { Effect, Schema, Stream } from "effect";
import { consultationOutputSchema } from "@pluma/contracts/consultation";
import { AudioStreamId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import {
  EncounterCaptureSession,
  EncounterTranscript,
} from "@pluma/contracts/realtime/encounter-api";
import { EncounterAudioService } from "@pluma/server-runtime/encounter-audio";
import { EncounterAiService } from "@pluma/server-runtime/encounter-ai";
import { EncounterCollaboration } from "@pluma/server-runtime/encounter-collaboration";
import { readVaultSession } from "@pluma/server-runtime/native-auth";
import { NativeJobsService } from "@pluma/server-runtime/native-jobs";
import { VaultLifecycleService } from "@pluma/server-runtime/vault";
import { DeviceDelegatedRequest } from "@pluma/contracts/ai/device-execution";
import { createNativeHttpFixture, openSyntheticNote } from "./native-http-helpers";

async function deviceFixture(api: Awaited<ReturnType<typeof createNativeHttpFixture>>) {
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
  const frame = {
    streamId,
    sequence: 0,
    pcm: readFileSync(new URL("../../local-ai/portable/speech-test.pcm", import.meta.url)).subarray(
      0,
      8000,
    ),
  };
  const turn = {
    kind: "final",
    speaker: "unknown",
    segment: { id: "synthetic-1", speakerId: "speaker-0", revision: 1 },
    startedAtMs: 0,
    endedAtMs: 250,
    text: "Synthetic device transcript",
  } as const;
  return {
    patient,
    consultation,
    session,
    id,
    actor,
    scope,
    access,
    streamId,
    config,
    run,
    frame,
    turn,
  };
}

test("incomplete device transcription drains the accepted prefix, warns, and keeps it in the scoped chart", async () => {
  const api = await createNativeHttpFixture();
  try {
    const { patient, consultation, access, config, frame, turn, run } = await deviceFixture(api);
    const partialId = AudioStreamId.make(crypto.randomUUID());
    await run((audio) => audio.start(access, partialId, config));
    await run((audio) => audio.append(access, { ...frame, streamId: partialId }, []));
    const prefix = { ...turn, text: "Minha mãe nega febre." };
    const partial = await run((audio) => audio.stop(access, partialId, [prefix], true));
    expect(partial.warning).toContain("transcrição não foi concluída");
    const history = await (
      await api.send("/api/encounters/" + consultation.id + "/transcripts")
    ).json();
    expect(history).toHaveLength(1);
    expect(history).toContainEqual(
      expect.objectContaining({
        streamId: partialId,
        text: prefix.text,
        speaker: "unknown",
        patientId: patient.id,
        encounterId: consultation.id,
      }),
    );
  } finally {
    await api.close();
  }
}, 15000);

test("hub text pressure drains the accepted prefix in order and warns, without a device failure flag", async () => {
  const api = await createNativeHttpFixture();
  try {
    const { patient, consultation, access, config, frame, turn, streamId, run } =
      await deviceFixture(api);
    await run((audio) => audio.start(access, streamId, config));
    await run((audio) => audio.append(access, frame, []));
    // Metadata stays within the 256 KiB transport envelope and each turn's 8,000 code-unit bound.
    const turns = Array.from({ length: 18 }, (_, i) => ({
      ...turn,
      segment: { ...turn.segment, id: `synthetic-${i}` },
      text: `${i}: ${"não ".repeat(1930)}`,
    }));
    // The last uninterrupted final crosses this recording's byte budget.
    turns.push({
      ...turn,
      segment: { ...turn.segment, id: "synthetic-last" },
      text: "última ".repeat(1130),
    });
    const packed = new TextEncoder();
    expect(packed.encode(JSON.stringify(turns.slice(0, -1))).length).toBeLessThan(180_000);
    expect(packed.encode(JSON.stringify(turns)).length).toBeGreaterThan(180_000);
    const stopped = await run((audio) => audio.stop(access, streamId, turns));
    expect(stopped.warning).toContain("transcrição não foi concluída");
    const rows = await (
      await api.send("/api/encounters/" + consultation.id + "/transcripts")
    ).json();
    const values = Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          streamId: Schema.String,
          patientId: Schema.String,
          sequence: Schema.Number,
          text: Schema.String,
        }),
      ),
    )(rows);
    expect(values.map((row) => [row.sequence, row.text])).toEqual(
      turns.slice(0, -1).map((row, i) => [i, row.text]),
    );
    expect(values.every((row) => row.streamId === streamId && row.patientId === patient.id)).toBe(
      true,
    );
  } finally {
    await api.close();
  }
}, 20000);

test("device recognition is persisted through the authorized clinical audio pipeline without a server model", async () => {
  const api = await createNativeHttpFixture();
  try {
    const { patient, consultation, id, scope, access, streamId, config, run, frame, turn } =
      await deviceFixture(api);
    await expect(
      run((audio) =>
        audio.start({ ...access, captureExpiresAt: Date.now() + 10000 }, streamId, config),
      ),
    ).rejects.toThrow();
    await run((audio) => audio.start(access, streamId, config));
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

test("buffered Whisper retry sends the approved fixture only under the original clinical and capture grant", async () => {
  let stage:
    | {
        entered: ReturnType<typeof Promise.withResolvers<void>>;
        release: ReturnType<typeof Promise.withResolvers<void>>;
      }
    | undefined;
  const received: string[] = [];
  // Compare against the already versioned speech-test fixture. No generated recording or provider.
  const sample = readFileSync(
    new URL("../../local-ai/portable/speech-test.pcm", import.meta.url),
  ).subarray(0, 8000);
  const receiver = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const media = (await request.formData()).get("file");
      if (
        !(media instanceof Blob) ||
        !Buffer.from(await media.arrayBuffer())
          .subarray(44)
          .equals(sample)
      )
        return new Response(null, { status: 400 });
      received.push(path);
      if (path === "/v1/inference") {
        if (stage) {
          stage.entered.resolve();
          await stage.release.promise;
        }
        return new Response(null, { status: 404 });
      }
      if (path !== "/v1/audio/transcriptions") return new Response(null, { status: 400 });
      return Response.json({ text: "Resultado fictício do receptor local." });
    },
  });
  const api = await createNativeHttpFixture({ audio: { diarize: async () => null } });
  try {
    const { access, config, frame, consultation, run } = await deviceFixture(api);
    const { execution: _, ...onHost } = config;
    const setStt = () =>
      api.send("/api/settings/ai", "PUT", {
        stt: { kind: "local", baseUrl: receiver.url.origin + "/v1", model: "fixture" },
      });
    expect((await setStt()).ok).toBe(true);
    const record = async (captureExpiresAt?: number) => {
      const current = captureExpiresAt ? { ...access, captureExpiresAt } : access;
      const streamId = AudioStreamId.make(crypto.randomUUID());
      await run((audio) => audio.start(current, streamId, onHost));
      await run((audio) => audio.append(current, { ...frame, streamId }));
      return { stop: () => run((audio) => audio.stop(current, streamId)), streamId };
    };
    const allowed = await record();
    expect((await allowed.stop()).warning).toBeUndefined();
    expect(received).toEqual(["/v1/inference", "/v1/audio/transcriptions"]);
    const turns = () => api.send("/api/encounters/" + consultation.id + "/transcripts");
    const persisted = Schema.decodeUnknownSync(
      Schema.Array(Schema.Struct({ streamId: Schema.String, text: Schema.String })),
    );
    expect(persisted(await (await turns()).json())).toEqual([
      { streamId: allowed.streamId, text: "Resultado fictício do receptor local." },
    ]);

    const retry = async (revoke: () => Promise<void>, expires?: number) => {
      const previous = received.length;
      const capture = await record(expires);
      const gate = {
        entered: Promise.withResolvers<void>(),
        release: Promise.withResolvers<void>(),
      };
      stage = gate;
      const stopped = capture.stop().then(
        (result) => Boolean(result.warning),
        () => true,
      );
      await gate.entered.promise;
      try {
        await revoke();
      } finally {
        gate.release.resolve();
        stage = undefined;
      }
      const incomplete = await stopped;
      expect(received.slice(previous)).toEqual(["/v1/inference"]);
      expect(incomplete).toBe(true);
      expect(persisted(await (await turns()).json())).toEqual([
        { streamId: allowed.streamId, text: "Resultado fictício do receptor local." },
      ]);
    };
    await retry(async () => {
      expect((await api.send("/api/settings/ai", "PUT", {})).ok).toBe(true);
      expect((await setStt()).ok).toBe(true);
    });
    {
      const expires = Date.now() + 60_000;
      using clock = spyOn(Date, "now");
      await retry(async () => {
        clock.mockReturnValue(expires + 1);
      }, expires);
    }
    await retry(async () => {
      expect(
        (
          await api.send("/api/consultations/" + consultation.id, "PATCH", {
            expectedUpdatedAt: consultation.updatedAt,
            aiPreference: "declined",
          })
        ).ok,
      ).toBe(true);
    });
  } finally {
    stage?.release.resolve();
    await api.close();
    await receiver.stop(true);
  }
}, 30000);

test("queued diarization never opens the audio blob or calls its receiver if a clinician reviewed every target", async () => {
  const firstReceiver = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const observed: { ids: string[]; audioMatches: boolean }[] = [];
  const pcm = readFileSync(
    new URL("../../local-ai/portable/speech-test.pcm", import.meta.url),
  ).subarray(0, 8000);
  const text = "Nega febre.";
  const api = await createNativeHttpFixture({
    audio: {
      transcription: () => ({
        recognize: ({ frames }) =>
          Stream.concat(
            Stream.drain(frames),
            Stream.succeed({
              kind: "final" as const,
              speaker: "unknown" as const,
              text,
              startedAtMs: 0,
              endedAtMs: 250,
            }),
          ),
      }),
      diarize: async (_provider, wave, turns) => {
        observed.push({
          ids: turns.map((turn) => turn.turnId),
          audioMatches: pcm.equals(wave.subarray(44)),
        });
        if (observed.length === 1) {
          firstReceiver.resolve();
          await release.promise;
        }
        return turns.map((turn) => ({
          turnId: TranscriptTurnId.make(turn.turnId),
          speaker: "patient" as const,
        }));
      },
    },
  });
  try {
    const { access, actor, config, consultation, frame, run } = await deviceFixture(api);
    expect(
      (
        await api.send("/api/settings/ai", "PUT", {
          stt: { kind: "local", baseUrl: "http://127.0.0.1:8080", model: "fixture" },
        })
      ).ok,
    ).toBe(true);
    const { execution: _, ...host } = config;
    const record = async () => {
      const id = AudioStreamId.make(crypto.randomUUID());
      await run((audio) => audio.start(access, id, host));
      await run((audio) => audio.append(access, { ...frame, streamId: id }));
      expect((await run((audio) => audio.stop(access, id))).warning).toBeUndefined();
      return id;
    };
    const output = await api.runtime.runPromise(
      Effect.flatMap(VaultLifecycleService, (svc) =>
        svc.withVault((vault) =>
          Effect.sync(() => ({
            info: spyOn(vault, "blobInfo"),
            read: spyOn(vault, "readBlob"),
          })),
        ),
      ),
    );
    using info = output.info;
    using read = output.read;
    const route = "/api/encounters/" + consultation.id + "/transcripts";
    const history = async () =>
      Schema.decodeUnknownSync(Schema.Array(EncounterTranscript))(
        await (await api.send(route)).json(),
      );
    const allowed = await record();
    await firstReceiver.promise;
    // Only one worker drains the real job queue. Its first valid request keeps the second
    // job pending until the clinician's update has a newer durable head.
    const reviewed = await record();
    const before = await history();
    const initial = before.find((turn) => turn.streamId === allowed)!;
    const superseded = before.find((turn) => turn.streamId === reviewed)!;
    expect(
      (await api.send(route + "/" + superseded.turnId, "PATCH", { speaker: "companion" })).ok,
    ).toBe(true);
    release.resolve();
    await api.runtime.runPromise(
      Effect.gen(function* () {
        const jobs = yield* NativeJobsService;
        const diarizations = (yield* jobs.list(actor)).filter(
          (job) => job.type === "encounter.diarization",
        );
        expect(diarizations).toHaveLength(2);
        for (const job of diarizations)
          expect((yield* jobs.await(actor, job.id)).status).toBe("succeeded");
      }),
    );
    expect(info.mock.calls.map(([id]) => id)).toContain(allowed);
    expect(read.mock.calls.map(([id]) => id)).toContain(allowed);
    expect(info.mock.calls.map(([id]) => id)).not.toContain(reviewed);
    expect(read.mock.calls.map(([id]) => id)).not.toContain(reviewed);
    expect(observed).toEqual([{ ids: [initial.turnId], audioMatches: true }]);
    const after = await history();
    expect(after).toHaveLength(2);
    expect(after).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          turnId: initial.turnId,
          streamId: allowed,
          text,
          speaker: "patient",
          diarizationReconciled: true,
        }),
        expect.objectContaining({
          turnId: superseded.turnId,
          streamId: reviewed,
          text,
          speaker: "companion",
          diarizationReconciled: true,
        }),
      ]),
    );
  } finally {
    release.resolve();
    await api.close();
  }
}, 20000);
