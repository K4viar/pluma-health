import { isDeepStrictEqual } from "node:util";
import { requireUnconflicted } from "../native-clinical/care-plan";
import { requireEncounterAi } from "../native-clinical/encounters";
import {
  AiPipelineError,
  reconcileDiarization,
  TranscriptionEngine,
  transcriptionEngineLayer,
} from "@pluma/ai-pipeline";
import { prepareTranscriptFinal } from "@pluma/clinical-facts/record";
import type { DeviceTranscriptTurn } from "@pluma/contracts/ai/device-execution";
import type { SttProvider, ClinicianAiSettings } from "@pluma/contracts/ai/provider-config";
import type { LiveAudioOptions } from "./encounter-transcription";
import type { NativeActor } from "@pluma/contracts/native-patient";
import type { AudioStreamId } from "@pluma/contracts/primitives/ids";
import {
  audioFinalizationTimeoutMs,
  type AudioStreamConfig,
} from "@pluma/contracts/realtime/audio-stream";
import { AudioStreamManager, type AudioFrame } from "@pluma/realtime-sync";
import { nativeVaultReducer } from "@pluma/projections/system-audit";
import { AppError } from "@pluma/shared/errors";
import {
  Context,
  Effect,
  Fiber,
  Layer,
  Option,
  PubSub,
  Queue,
  Schedule,
  Semaphore,
  Stream,
} from "effect";
import { encodeArchivedAudio } from "./audio-archive";
import { existsSync } from "node:fs";
import { hasVaultSession } from "../auth/local-auth";
import { aiSettings, AiSettingsService, localEndpoint } from "./ai-settings";
import { encounterContext, EncounterAiService } from "./encounter-ai";
import type { EncounterScope } from "./encounter-collaboration";
import { EncounterEvents } from "./encounter-events";
import { stableId, vaultAccessId } from "./encounter-identity";
import { diarizeLocalAudio, pcmWave } from "./local-transcription";
import {
  ClinicalRequestSession,
  NativeClinicalService,
  type NativeClinicalRepository,
} from "./native-clinical";
import { JobQueueFullError, NativeJobsService } from "./native-jobs";
import { VaultLifecycleService } from "./vault-lifecycle";
import {
  hasNemotronInstallation,
  nemotronInstallationFor,
  nemotronVramMib,
} from "./nemotron-transcription";
import { GpuScheduler } from "./gpu-scheduler";
import { makeDeviceTranscriptInbox } from "./device-transcript-inbox";
import { RecordingTranscripts } from "./recording-transcripts";
import { releaseConfiguredStrata } from "./strata-gpu-handoff";

const whisperMaxPcmBytes = 15 * 60 * 32000;
const nemotronMaxPcmBytes = 120 * 60 * 32000;
async function* zeroingAsyncChunks(source: AsyncIterable<Uint8Array>): AsyncIterable<Uint8Array> {
  for await (const chunk of source) {
    try {
      yield chunk;
    } finally {
      chunk.fill(0);
    }
  }
}

function* zeroingChunks(source: Iterable<Uint8Array>): Iterable<Uint8Array> {
  for (const chunk of source) {
    try {
      yield chunk;
    } finally {
      chunk.fill(0);
    }
  }
}
interface RecordingAccess {
  readonly connectionEpoch: number;
  readonly actor: NativeActor;
  readonly scope: EncounterScope;
  readonly sessionId: string;
  readonly captureExpiresAt?: number;
}

interface Recording {
  connectionEpoch: number;
  readonly access: RecordingAccess;
  readonly provider: SttProvider;
  readonly dispatch: <A>(work: (repo: NativeClinicalRepository) => A) => Effect.Effect<A, unknown>;
  readonly config: AudioStreamConfig;
  readonly transcripts: RecordingTranscripts;
  readonly capture: {
    readonly changed: Queue.Queue<void>;
    nextSequence: number;
    finished: boolean;
  };
  readonly fiber: Fiber.Fiber<void, unknown>;
  readonly deviceTurns?: Effect.Success<typeof makeDeviceTranscriptInbox>;
  bytes: number;
  readonly attestedAt: string;
  expiresAt: number;
  phase: "recording" | "stopping";
}
export function makeEncounterAudioLayer(options: LiveAudioOptions = {}) {
  return Layer.effect(EncounterAudioService, makeEncounterAudio(options));
}

const selectStt = (
  options: LiveAudioOptions,
  config: AudioStreamConfig,
  clinician: ClinicianAiSettings,
): SttProvider | undefined =>
  config.execution === "device" || options.resolveNemotronInstallation?.()
    ? { kind: "nemotron" }
    : clinician.stt;

const makeEncounterAudio = (options: LiveAudioOptions) =>
  Effect.gen(function* () {
    const audio = yield* AudioStreamManager;
    const engine = yield* TranscriptionEngine;
    const clinical = yield* NativeClinicalService;
    const jobs = yield* NativeJobsService;
    const ai = yield* EncounterAiService;
    const settings = yield* AiSettingsService;
    const scheduler = yield* Effect.serviceOption(GpuScheduler);
    const events = yield* EncounterEvents;
    const vaults = yield* VaultLifecycleService;
    const lifetime = yield* Effect.scope;
    const gate = yield* Semaphore.make(1);
    const recordings = new Map<AudioStreamId, Recording>();
    const clear = (streamId: AudioStreamId, recording: Recording) =>
      Effect.gen(function* () {
        if (recordings.get(streamId) !== recording) return;
        recordings.delete(streamId);
        yield* Fiber.interrupt(recording.fiber);
        recording.deviceTurns?.discard();
        yield* Queue.shutdown(recording.capture.changed);
        yield* audio.discardStream(streamId);
      });
    const purge = vaults.withVault((vault) =>
      Effect.try({
        try: () => vault.purgeExpiredBlobs(),
        catch: (error) => error,
      }),
    );
    const authorize = <A>(
      { actor, scope, sessionId }: RecordingAccess,
      work: (repo: NativeClinicalRepository, choiceAt: string | null) => A,
    ) =>
      clinical.perform(actor, (repo) => {
        const { encounter, patient } = encounterContext(repo, scope.encounterId, true);
        requireUnconflicted(
          repo.context,
          repo.context.require("consultation", scope.encounterId).streamId,
        );
        requireUnconflicted(repo.context, patient.id);
        const choiceAt = requireEncounterAi(encounter, scope.aiChoiceAt);
        if (
          patient.id !== scope.patientId ||
          vaultAccessId(repo.context.vault) !== scope.vaultId ||
          !hasVaultSession(repo.context.vault, sessionId, actor.id)
        )
          throw new AppError("Sessão de áudio encerrada.", 401);
        return work(repo, choiceAt);
      });
    const owned = (id: AudioStreamId, access: RecordingAccess, resuming = false) =>
      Effect.try({
        try: () => {
          const recording = recordings.get(id);
          if (
            !recording ||
            (resuming
              ? access.connectionEpoch < recording.connectionEpoch
              : access.connectionEpoch !== recording.connectionEpoch) ||
            recording.access.actor.id !== access.actor.id ||
            recording.access.scope.vaultId !== access.scope.vaultId ||
            recording.access.scope.encounterId !== access.scope.encounterId ||
            recording.access.sessionId !== access.sessionId ||
            recording.access.captureExpiresAt !== access.captureExpiresAt ||
            (access.captureExpiresAt ?? Infinity) <= Date.now()
          )
            throw new AppError("Fluxo de áudio indisponível.", 404);
          return recording;
        },
        catch: (error) => error,
      });
    const refresh = (recording: Recording) => {
      recording.expiresAt = Date.now() + Math.max(30, recording.config.ttlSeconds) * 1000;
    };
    function finalize(
      id: AudioStreamId,
      recording: Recording,
      queueFollowups: boolean,
      deviceIncomplete?: true,
    ) {
      const { actor, scope } = recording.access;
      const flush = Effect.gen(function* () {
        const { vault, choiceAt } = yield* authorize(recording.access, (repo, grantAt) => ({
          vault: repo.context.vault,
          choiceAt: grantAt,
        }));
        if (!recording.bytes) return { streamId: id };
        const persistArchive = (encoded: Awaited<ReturnType<typeof encodeArchivedAudio>>) => {
          const request = recording.config.archive!;
          return authorize(recording.access, ({ context }) => {
            context.writePermission("patientDocument");
            const consent = context.require("patientDocument", request.consentDocumentId).entity;
            if (
              consent.patientId !== scope.patientId ||
              consent.consultationId !== scope.encounterId ||
              consent.documentType !== "recording_consent"
            )
              throw new AppError("Autorização de gravação inválida.", 400);
            const archiveId = stableId("archived-audio", id);
            const now = context.now();
            const blob = context.vault.writeBlob(scope.patientId, archiveId, [encoded.bytes]);
            if (blob.digest !== encoded.archiveSha256)
              throw new AppError("Integridade de áudio inválida.", 500);
            const evidence = {
              ...request,
              policyVersion: 1 as const,
              attestedAt: recording.attestedAt,
              streamId: id,
              pcmBytes: encoded.pcmBytes,
              pcmSha256: encoded.pcmSha256,
              archiveSha256: encoded.archiveSha256,
            };
            context.save(
              "patientDocument",
              archiveId,
              {
                id: archiveId,
                patientId: scope.patientId,
                consultationId: scope.encounterId,
                documentType: "consultation_audio",
                title: "Gravação autorizada do atendimento",
                fileName: archiveId + "." + encoded.extension,
                mimeType: encoded.mimeType,
                sizeBytes: encoded.bytes.length,
                contentBase64: "",
                resultText: "",
                notes:
                  "Registro complementar. A autorização foi atestada pelo profissional; a assinatura do PDF não foi validada automaticamente.",
                audioArchive: evidence,
                archiveGovernance: { retention: request.retention, legalHold: null },
                createdByUserId: actor.id,
                createdAt: now,
                updatedAt: now,
              },
              evidence,
              { reason: "Arquivo clínico de áudio autorizado" },
            );
          }).pipe(Effect.ensuring(Effect.sync(() => encoded.bytes.fill(0))));
        };
        const streamed = audio.withStagedAudioSync
          ? yield* audio.withStagedAudioSync(id, (syncChunks) =>
              authorize(recording.access, ({ context }) =>
                context.vault.writeBlob(scope.patientId, id, zeroingChunks(syncChunks), {
                  retentionPolicy: "ephemeral_audio",
                  ttlSeconds: recording.config.ttlSeconds,
                }),
              ),
            )
          : Option.none();
        if (Option.isSome(streamed)) {
          const request = recording.config.archive;
          if (request) {
            const encoded = yield* audio
              .withStagedAudio(id, (data, signal) =>
                encodeArchivedAudio(zeroingAsyncChunks(data), request.format, signal, {
                  totalPcmBytes: recording.bytes,
                }),
              )
              .pipe(
                Effect.mapError(
                  () => new AppError("Falha ao codificar o áudio para arquivo clínico.", 500),
                ),
              );
            yield* persistArchive(encoded);
          }
        } else {
          const chunks = yield* audio.withStagedAudio(id, (data) => Array.fromAsync(data));
          yield* Effect.gen(function* () {
            yield* authorize(recording.access, ({ context }) =>
              context.vault.writeBlob(scope.patientId, id, chunks, {
                retentionPolicy: "ephemeral_audio",
                ttlSeconds: recording.config.ttlSeconds,
              }),
            );
            const request = recording.config.archive;
            if (request) {
              const encoded = yield* Effect.tryPromise({
                try: (signal) =>
                  encodeArchivedAudio(chunks, request.format, signal, {
                    totalPcmBytes: recording.bytes,
                  }),
                catch: () => new AppError("Falha ao codificar o áudio para arquivo clínico.", 500),
              });
              yield* persistArchive(encoded);
            }
          }).pipe(Effect.ensuring(Effect.sync(() => chunks.forEach((chunk) => chunk.fill(0)))));
        }
        recording.capture.finished = true;
        recording.deviceTurns?.finish();
        yield* Queue.offer(recording.capture.changed, undefined);
        const result = yield* Fiber.await(recording.fiber).pipe(
          Effect.timeoutOption(
            recording.provider.kind === "nemotron" ? audioFinalizationTimeoutMs : 60_000,
          ),
        );
        if (
          deviceIncomplete ||
          recording.deviceTurns?.incomplete ||
          result._tag === "None" ||
          result.value._tag === "Failure"
        ) {
          // Expiry has no waiting audio.stop client. Tell the authorized clinical
          // workspace that the sealed audio has an incomplete transcript; do not queue inference.
          yield* authorize(recording.access, () => undefined);
          yield* ai.reportProposalGeneration(
            vault,
            actor,
            scope,
            id,
            recording.access.sessionId,
            choiceAt,
            "transcription_failed",
          );
          return {
            streamId: id,
            warning:
              "Áudio salvo, mas a transcrição não foi concluída. Confira Configurações → Recursos locais.",
          };
        }
        const warnings: string[] = [];
        const onQueueFull = (message: string) => (error: unknown) =>
          error instanceof JobQueueFullError
            ? Effect.sync(() => {
                warnings.push(message);
              })
            : Effect.fail(error);
        if (queueFollowups && recording.transcripts.hasFinals) {
          const provider = recording.provider;
          if (provider.kind === "local")
            yield* jobs
              .enqueue(actor, "encounter.diarization", stableId("diarization", id), { id }, () =>
                Effect.gen(function* () {
                  const material = yield* recording.dispatch(({ context }) => {
                    const finalTurns = recording.transcripts.forDiarization(context);
                    if (finalTurns.length === 0) return null;
                    const blob = context.vault.blobInfo(id);
                    if (
                      blob.retentionPolicy !== "ephemeral_audio" ||
                      Date.parse(blob.expiresAt) <= Date.now()
                    )
                      throw new AppError("Áudio expirado.", 404);
                    const pcm = context.vault.readBlob(id, whisperMaxPcmBytes);
                    try {
                      return { wave: pcmWave([pcm], pcm.byteLength), turns: finalTurns };
                    } finally {
                      pcm.fill(0);
                    }
                  });
                  if (!material) return { type: "diarization" as const };
                  const { wave, turns } = material;
                  const reconciled = yield* reconcileDiarization(turns, async (_, signal) => {
                    const current = await Effect.runPromise(
                      recording.dispatch(({ context }) =>
                        turns.every((turn) =>
                          recording.transcripts.ownedRecord(context, turn.turnId),
                        ),
                      ),
                      { signal },
                    );
                    if (!current) return null;
                    const speakers = await (options.diarize ?? diarizeLocalAudio)(
                      provider,
                      wave,
                      turns.map(({ kind: ignored, ...turn }) => ({
                        ...turn,
                        factType: "transcript_final",
                      })),
                      signal,
                    );
                    return (
                      speakers && new Map(speakers.map(({ turnId, speaker }) => [turnId, speaker]))
                    );
                  }).pipe(Effect.ensuring(Effect.sync(() => wave.fill(0))));
                  if (!reconciled) return { type: "diarization" as const };
                  yield* recording.dispatch(({ context }) => {
                    for (const { kind: _, ...turn } of reconciled) {
                      const previous = recording.transcripts.ownedRecord(context, turn.turnId);
                      if (previous && !previous.entity.diarizationReconciled)
                        context.vault.append(
                          prepareTranscriptFinal(
                            context.actor,
                            { ...turn, factType: "transcript_final" },
                            stableId("reconciled", turn.turnId),
                            previous,
                          ),
                          nativeVaultReducer,
                        );
                    }
                  });
                  return { type: "diarization" as const };
                }),
              )
              .pipe(Effect.catch(onQueueFull("Identifique os falantes manualmente.")));
          const roles = yield* authorize(recording.access, ({ context }) =>
            settings.proposalRoles(aiSettings(context)),
          );
          if (roles.scribe || roles.score || roles.rx) {
            yield* ai.reportProposalGeneration(
              vault,
              actor,
              scope,
              id,
              recording.access.sessionId,
              choiceAt,
              "generating",
            );
            yield* jobs
              .enqueue(actor, "encounter.proposals", stableId("proposals", id), { id }, () =>
                Effect.gen(function* () {
                  yield* recording.dispatch(() => undefined);
                  const {
                    result: proposals,
                    failure,
                    scoreRouting,
                  } = yield* ai
                    .proposeEncounterBundle(actor, scope.encounterId, roles, choiceAt)
                    .pipe(
                      Effect.provideService(ClinicalRequestSession, recording.access.sessionId),
                    );
                  yield* authorize(recording.access, () => undefined);
                  yield* ai.reportProposalGeneration(
                    vault,
                    actor,
                    scope,
                    id,
                    recording.access.sessionId,
                    choiceAt,
                    failure
                      ? proposals.length
                        ? "partial"
                        : "failed"
                      : proposals.length
                        ? "ready"
                        : "empty",
                    proposals,
                  );
                  if (failure) return yield* Effect.fail(failure.failure);
                  return { type: "proposals" as const, scoreRouting };
                }).pipe(
                  Effect.tapError(() =>
                    ai.failProposalGeneration(
                      vault,
                      actor,
                      scope,
                      id,
                      recording.access.sessionId,
                      choiceAt,
                    ),
                  ),
                ),
              )
              .pipe(
                Effect.tapError(() =>
                  ai.failProposalGeneration(
                    vault,
                    actor,
                    scope,
                    id,
                    recording.access.sessionId,
                    choiceAt,
                  ),
                ),
                Effect.catch(onQueueFull("Tente gerar as propostas pelo atendimento.")),
              );
          } else
            yield* ai.reportProposalGeneration(
              vault,
              actor,
              scope,
              id,
              recording.access.sessionId,
              choiceAt,
              "unconfigured",
            );
        } else if (queueFollowups)
          yield* ai.reportProposalGeneration(
            vault,
            actor,
            scope,
            id,
            recording.access.sessionId,
            choiceAt,
            "no_transcript",
          );
        return {
          streamId: id,
          ...(warnings.length && {
            warning: `Transcrição salva. A fila de tarefas está cheia. ${warnings.join(" ")}`,
          }),
        };
      });
      return Effect.ensuring(flush, gate.withPermits(1)(clear(id, recording)).pipe(Effect.ignore));
    }

    const expiry = gate.withPermits(1)(
      Effect.gen(function* () {
        const now = Date.now();
        for (const [id, recording] of recordings) {
          if (recording.phase !== "recording") continue;
          if ((recording.access.captureExpiresAt ?? Infinity) <= now) {
            recording.phase = "stopping";
            yield* finalize(id, recording, false).pipe(Effect.ignore, Effect.forkScoped);
          } else if (
            recording.expiresAt <= now ||
            (yield* Effect.result(authorize(recording.access, () => undefined)))._tag === "Failure"
          ) {
            yield* clear(id, recording).pipe(Effect.ignore);
          }
        }
      }),
    );
    yield* expiry.pipe(Effect.repeat(Schedule.spaced("1 second")), Effect.forkScoped);
    yield* purge.pipe(Effect.ignore, Effect.repeat(Schedule.spaced("1 minute")), Effect.forkScoped);
    return {
      start: (initial: RecordingAccess, streamId: AudioStreamId, config: AudioStreamConfig) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const { scope, captureExpiresAt } = initial;
            if (config.execution === "device" && captureExpiresAt !== undefined)
              return yield* Effect.fail(
                new AppError("Execução de dispositivo exige sessão clínica completa.", 403),
              );
            if (recordings.size >= 10 || recordings.has(streamId) || config.ttlSeconds > 86400)
              return yield* Effect.fail(
                new AppError("Não foi possível iniciar a captura de áudio.", 409),
              );
            const { provider, aiConfig, choiceAt, settingsHead } = yield* authorize(
              initial,
              ({ context }, grantAt) => {
                if ((captureExpiresAt ?? Infinity) <= Date.now())
                  throw new AppError("Sessão de áudio encerrada.", 401);
                if (context.find("transcriptFinal", stableId("transcript", streamId, "0")))
                  throw new AppError("Identificador de áudio já utilizado.", 409);
                if (config.archive) {
                  context.writePermission("patientDocument");
                  if (
                    config.archive.retention.mode === "review" &&
                    config.archive.retention.reviewDate <= new Date().toISOString().slice(0, 10)
                  )
                    throw new AppError("A data de revisão da guarda deve ser futura.", 400);
                  const consent = context.require(
                    "patientDocument",
                    config.archive.consentDocumentId,
                  ).entity;
                  if (
                    consent.patientId !== scope.patientId ||
                    consent.consultationId !== scope.encounterId ||
                    consent.documentType !== "recording_consent"
                  )
                    throw new AppError("Vincule a autorização assinada deste atendimento.", 400);
                  if (context.find("patientDocument", stableId("archived-audio", streamId)))
                    throw new AppError("Identificador de áudio já utilizado.", 409);
                }
                const savedSettings = aiSettings(context);
                const clinicianConfig = options.managedAiSettings?.(savedSettings) ?? savedSettings;
                const stt = selectStt(options, config, clinicianConfig);
                if (!stt) throw new AppError("Configure a transcrição local.", 409);
                if (
                  config.execution !== "device" &&
                  stt.kind === "nemotron" &&
                  (!options.sidecarPath ||
                    !existsSync(options.sidecarPath) ||
                    !hasNemotronInstallation(nemotronInstallationFor(options)))
                )
                  throw new AppError("Instale o motor Nemotron no servidor da clínica.", 409);
                return {
                  provider: stt,
                  aiConfig: clinicianConfig,
                  choiceAt: grantAt,
                  settingsHead:
                    context.find("aiSettings", stableId("ai-settings", initial.actor.id))?.revision
                      .head ?? null,
                };
              },
            );
            const access = { ...initial, scope: { ...scope, aiChoiceAt: choiceAt } };
            // New inference is distinct from sealing already accepted audio. A queued
            // retry or buffered frame cannot use a superseded session, choice or route.
            const expired = () => (access.captureExpiresAt ?? Infinity) <= Date.now();
            let handedToRecognizer = false;
            const withSpeechAuthority = <T>(
              step: "dispatch" | "settle",
              work: (repo: NativeClinicalRepository) => T,
            ) =>
              authorize(access, (repo) => {
                const { context } = repo;
                // Expiry closes the microphone, not the clinician's chart. Only an output
                // from previously admitted input may settle; withdrawals of the clinical
                // grant, changes of route, logout and vault changes are never exempt.
                if (expired() && (step === "dispatch" || !handedToRecognizer))
                  throw new AppError("A autorização de captura expirou.", 401);
                if (config.execution === "device") return work(repo);
                const personal = aiSettings(context);
                const clinician = options.managedAiSettings?.(personal) ?? personal;
                if (
                  (context.find("aiSettings", stableId("ai-settings", access.actor.id))?.revision
                    .head ?? null) !== settingsHead ||
                  !isDeepStrictEqual(selectStt(options, config, clinician), provider)
                )
                  throw new AppError("A rota de transcrição mudou. Inicie uma nova gravação.", 409);
                return work(repo);
              });
            const dispatch = <T>(work: (repo: NativeClinicalRepository) => T) =>
              withSpeechAuthority("dispatch", work);
            const verifyDispatch = dispatch(() => undefined);
            const verifySettle = withSpeechAuthority("settle", () => undefined);
            const beforeSend = (signal: AbortSignal) =>
              Effect.runPromise(verifyDispatch, { signal });
            const beforeFinish = (signal: AbortSignal) =>
              Effect.runPromise(verifySettle, { signal });
            const changed = yield* Queue.sliding<void>(1);
            const capture = { changed, nextSequence: 0, finished: false };
            const nextFrame = (
              sequence: number,
            ): Effect.Effect<readonly [Uint8Array, number] | undefined, AiPipelineError> =>
              Effect.suspend(() => {
                if (sequence < capture.nextSequence) {
                  return verifyDispatch.pipe(
                    Effect.andThen(audio.readStagedFrame(streamId, sequence)),
                    Effect.flatMap((frame) => {
                      if (expired()) {
                        frame.fill(0);
                        return Effect.fail(
                          new AiPipelineError({ message: "A autorização de captura expirou." }),
                        );
                      }
                      handedToRecognizer = true;
                      return Effect.succeed([frame, sequence + 1] as const);
                    }),
                    Effect.mapError(
                      () => new AiPipelineError({ message: "Falha ao ler o áudio temporário." }),
                    ),
                  );
                }
                if (capture.finished) return Effect.succeed(undefined);
                return Queue.take(changed).pipe(Effect.andThen(nextFrame(sequence)));
              });
            const pcm = Stream.unfold(0, nextFrame);
            const transcripts = new RecordingTranscripts({
              streamId,
              encounterId: scope.encounterId,
              patientId: scope.patientId,
            });
            const deviceTurns =
              config.execution === "device" ? yield* makeDeviceTranscriptInbox : undefined;
            // The same transcript engine assigns clinical IDs and validates revisions.
            const source = deviceTurns
              ? Stream.unwrap(
                  Effect.gen(function* () {
                    const deviceEngine = yield* TranscriptionEngine;
                    return deviceEngine.transcribe({
                      ...scope,
                      streamId,
                      frames: Stream.empty,
                      localProvider: provider,
                    });
                  }).pipe(
                    Effect.provide(
                      transcriptionEngineLayer({
                        recognize: () => deviceTurns.stream,
                      }),
                    ),
                  ),
                )
              : engine.transcribe({
                  ...scope,
                  streamId,
                  frames: pcm,
                  localProvider: provider,
                  beforeSend,
                  beforeFinish,
                });
            const work = Stream.runForEach(source, (event) =>
              Effect.gen(function* () {
                if (event.kind === "interim") {
                  yield* audio.validateInterim(event);
                  yield* withSpeechAuthority("settle", () => undefined);
                  if (expired() || !transcripts.interim(event)) return;
                }
                const payload =
                  event.kind === "interim"
                    ? event
                    : yield* withSpeechAuthority("settle", ({ context }) =>
                        transcripts.accept(
                          context,
                          deviceTurns ? { ...event, recognition: "device" as const } : event,
                          provider.kind === "nemotron",
                        ),
                      );
                if (payload)
                  yield* PubSub.publish(events, {
                    vaultId: scope.vaultId,
                    grant: { choiceAt, issuerId: access.actor.id, sessionId: access.sessionId },
                    message: { version: 1, type: "transcript", payload },
                  });
              }),
            );
            let transcribe = verifyDispatch.pipe(Effect.andThen(work));
            if (!deviceTurns && provider.kind === "nemotron") {
              transcribe = transcribe.pipe(
                Effect.retry({ times: 1, while: (error) => error instanceof AiPipelineError }),
              );
            }
            if (provider.kind === "nemotron") {
              transcribe = transcribe.pipe(
                Effect.onExit(() =>
                  authorize(access, ({ context }) => transcripts.finish(context)),
                ),
              );
            }
            if (!deviceTurns && provider.kind === "nemotron" && scheduler._tag === "Some") {
              transcribe = scheduler.value.withLease("nemotron", transcribe, (timeoutMs) =>
                releaseConfiguredStrata(aiConfig, localEndpoint, nemotronVramMib, timeoutMs),
              );
            }
            return yield* Effect.gen(function* () {
              const ack = yield* audio.startStream({
                ...scope,
                streamId,
                config: { ...config, ttlSeconds: Math.max(30, config.ttlSeconds) },
              });
              const fiber = yield* transcribe.pipe(Effect.interruptible, Effect.forkIn(lifetime));
              const recording: Recording = {
                connectionEpoch: access.connectionEpoch,
                dispatch,
                access,
                provider,
                config,
                transcripts,
                capture,
                fiber,
                ...(deviceTurns && { deviceTurns }),
                bytes: 0,
                attestedAt: new Date().toISOString(),
                expiresAt: 0,
                phase: "recording",
              };
              refresh(recording);
              recordings.set(streamId, recording);
              return ack;
            }).pipe(Effect.uninterruptible);
          }),
        ),
      append: (
        access: RecordingAccess,
        frame: AudioFrame,
        turns?: readonly (typeof DeviceTranscriptTurn.Type)[],
      ) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const recording = yield* owned(frame.streamId, access);
            yield* authorize(recording.access, () => undefined).pipe(
              Effect.tapError(() => clear(frame.streamId, recording).pipe(Effect.ignore)),
            );
            const nemotron = recording.provider.kind === "nemotron";
            if (Boolean(recording.deviceTurns) !== (turns !== undefined))
              return yield* Effect.fail(new AppError("Modo de transcrição incompatível.", 409));
            if (recording.deviceTurns && recording.fiber.pollUnsafe())
              return yield* Effect.fail(new AppError("Transcrição de dispositivo encerrada.", 409));
            if (turns) {
              const duration = (recording.bytes + frame.pcm.byteLength) / 32;
              if (
                turns.some(
                  (turn) =>
                    (turn.kind === "interim" ? turn.updatedAtMs : turn.endedAtMs) >
                      duration + 500 ||
                    (turn.kind !== "refined" && turn.speaker !== "unknown"),
                )
              )
                return yield* Effect.fail(new AppError("Evento de dispositivo inválido.", 400));
            }
            if (
              recording.phase !== "recording" ||
              recording.bytes + frame.pcm.byteLength >
                (nemotron ? nemotronMaxPcmBytes : whisperMaxPcmBytes)
            )
              return yield* Effect.fail(new AppError("Limite da captura de áudio atingido.", 409));
            const ack = yield* audio.appendFrame(frame);
            recording.capture.nextSequence = ack.lastAckedSequence + 1;
            yield* Queue.offer(recording.capture.changed, undefined);
            recording.bytes += frame.pcm.byteLength;
            if (turns) recording.deviceTurns?.offer(turns);
            refresh(recording);
            return ack;
          }).pipe(Effect.uninterruptible),
        ),
      resume: (access: RecordingAccess, id: AudioStreamId, sequence: number) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const recording = yield* owned(id, access, true);
            yield* authorize(recording.access, () => undefined).pipe(
              Effect.tapError(() => clear(id, recording).pipe(Effect.ignore)),
            );
            if (recording.phase !== "recording")
              return yield* Effect.fail(new AppError("Fluxo já finalizado.", 409));
            const ack = yield* audio.resumeStream(id, sequence);
            // Fence delayed frames, aborts and handshakes from the old socket before replying.
            recording.connectionEpoch = access.connectionEpoch;
            return ack;
          }),
        ),
      abortDevice: (access: RecordingAccess, id: AudioStreamId) =>
        gate.withPermits(1)(
          Effect.gen(function* () {
            const recording = yield* owned(id, access);
            if (!recording.deviceTurns)
              return yield* Effect.fail(new AppError("Modo de transcrição incompatível.", 409));
            yield* clear(id, recording);
            return undefined;
          }),
        ),
      stop: (
        access: RecordingAccess,
        id: AudioStreamId,
        turns?: readonly (typeof DeviceTranscriptTurn.Type)[],
        deviceIncomplete?: true,
      ) =>
        Effect.gen(function* () {
          const recording = yield* gate.withPermits(1)(
            Effect.gen(function* () {
              const recordingLocal = yield* owned(id, access);
              yield* authorize(recordingLocal.access, () => undefined).pipe(
                Effect.tapError(() => clear(id, recordingLocal).pipe(Effect.ignore)),
              );
              if (recordingLocal.phase !== "recording")
                return yield* Effect.fail(new AppError("A captura já está sendo finalizada.", 409));
              if (
                Boolean(recordingLocal.deviceTurns) !== (turns !== undefined) ||
                (deviceIncomplete && !recordingLocal.deviceTurns)
              )
                return yield* Effect.fail(
                  new AppError("Finalização de dispositivo inválida.", 409),
                );
              if (recordingLocal.deviceTurns && turns) {
                if (
                  turns.some(
                    (turn) =>
                      (turn.kind === "interim" ? turn.updatedAtMs : turn.endedAtMs) >
                        recordingLocal.bytes / 32 + 500 ||
                      (turn.kind !== "refined" && turn.speaker !== "unknown"),
                  )
                )
                  return yield* Effect.fail(new AppError("Evento de dispositivo inválido.", 400));
                recordingLocal.deviceTurns.offer(turns);
              }
              recordingLocal.phase = "stopping";
              return recordingLocal;
            }),
          );
          return yield* finalize(id, recording, true, deviceIncomplete);
        }),
      purgeExpiredBlobs: purge,
      activeCount: Effect.sync(() => recordings.size),
      clear: gate.withPermits(1)(
        Effect.gen(function* () {
          for (const [id, recording] of recordings) yield* clear(id, recording).pipe(Effect.ignore);
        }),
      ),
    };
  });
export class EncounterAudioService extends Context.Service<
  EncounterAudioService,
  Effect.Success<ReturnType<typeof makeEncounterAudio>>
>()("@pluma/EncounterAudioService") {}
