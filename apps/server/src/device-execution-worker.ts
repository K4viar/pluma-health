import { existsSync } from "node:fs";
import { join } from "node:path";
import { Context, Effect, Layer, ManagedRuntime, Schema, Stream } from "effect";
import {
  DeviceExecutionRequest,
  DeviceResourceCommand,
  DeviceModelResource,
  DeviceTranscriptionRequest,
  DeviceExecutionReply,
  deviceExecutionMaxInput,
  deviceExecutionMaxOutput,
} from "@medsuite/contracts/ai/device-execution";
import { ocrMaxBytes } from "@medsuite/contracts/ai/ocr";
import {
  localTextRedactor,
  type DeidentifierDetector,
  type DecisionModel,
  type LocalTranscriptionBackend,
} from "@medsuite/ai-pipeline";
import { GpuScheduler, makeGpuSchedulerLayer } from "@medsuite/server-runtime/gpu-scheduler";
import { NativeOcr, makeOcrLayer } from "@medsuite/server-runtime/ocr";
import {
  defaultLocalAiDirectory,
  findPythonBinary,
  findLlamaServerBinary,
  makeD1DecisionBackend,
  makeOpenMedPiiBackend,
  type LocalAiRuntimeOptions,
} from "@medsuite/server-runtime/local-ai-backends";

import {
  makeNemotronBackend,
  hasNemotronInstallation,
  type NemotronInstallation,
} from "@medsuite/server-runtime/nemotron-transcription";
import { makeDeviceTranscription } from "./device-transcription";

export interface DeviceWorkerOptions extends LocalAiRuntimeOptions {
  readonly nemotronSidecar?: string;
  readonly resolveNemotronInstallation?: () => NemotronInstallation | undefined;
}
class DeviceSpeech extends Context.Service<
  DeviceSpeech,
  { backend: LocalTranscriptionBackend | undefined }
>()("PlumaDeviceSpeech") {}

export function deviceCapabilities(options: DeviceWorkerOptions) {
  const dir = options.localAiDirectory ?? defaultLocalAiDirectory();
  const ocr = options.resolveOcr
    ? options.resolveOcr()
    : {
        python:
          options.ocrPython ??
          join(
            dir,
            "ocr-venv",
            ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]),
          ),
        sidecar: join(dir, "ocr_sidecar.py"),
        model: join(dir, "models", "ocr-por"),
        cwd: dir,
      };
  const pii = options.managedResources
    ? options.managedResources.resolveOpenMed()
    : (options.openMedInstallation ?? {
        python: findPythonBinary(dir),
        sidecar: join(dir, "pii_sidecar.py"),
        model: join(dir, "models", "openmed-pii-pt"),
      });
  return {
    resources: Boolean(options.managedResources),
    decision: Boolean(
      options.managedResources
        ? options.managedResources.resolveDecision()
        : findLlamaServerBinary(dir, options.llamaServerBinary) &&
            existsSync(join(dir, "models", "d1-2b", "d1-2B-Q8_0.gguf")),
    ),
    transcription: Boolean(
      options.nemotronSidecar &&
      existsSync(options.nemotronSidecar) &&
      hasNemotronInstallation(options.resolveNemotronInstallation?.()),
    ),
    ocr: Boolean(
      ocr && [ocr.python, ocr.sidecar, join(ocr.model, "por.traineddata")].every(existsSync),
    ),
    deidentification: Boolean(
      pii?.python &&
      [pii.python, pii.sidecar, join(pii.model, "model.safetensors")].every(existsSync),
    ),
  };
}

export function makeDeviceExecutor(options: DeviceWorkerOptions) {
  const gpu = makeGpuSchedulerLayer({ defaultIdleUnloadMs: 60_000 });
  let onSpeechReady: (() => void) | undefined;
  const speech = Layer.effect(
    DeviceSpeech,
    Effect.gen(function* () {
      const scheduler = yield* GpuScheduler;
      const backend = options.nemotronSidecar
        ? yield* makeNemotronBackend(
            () => options.resolveNemotronInstallation?.(),
            options.nemotronSidecar,
            scheduler,
            undefined,
            undefined,
            options.observeProcess,
            { idleUnloadMs: 60_000, strictCompletion: true, onConnected: () => onSpeechReady?.() },
          )
        : undefined;
      return { backend };
    }),
  );
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(makeOcrLayer(options), speech).pipe(Layer.provideMerge(gpu)),
  );
  const transcription = makeDeviceTranscription(async (input, emit, signal, ready) => {
    onSpeechReady = ready;
    try {
      await runtime.runPromise(
        Effect.gen(function* () {
          const { backend } = yield* DeviceSpeech;
          const scheduler = yield* GpuScheduler;
          if (!backend) throw new Error("Nemotron unavailable");
          yield* scheduler.withLease(
            "nemotron",
            Stream.runForEach(backend.recognize(input), (turn) => Effect.sync(() => emit(turn))),
          );
        }),
        { signal },
      );
    } finally {
      onSpeechReady = undefined;
    }
  });
  let detector: DeidentifierDetector | undefined;
  let decision: DecisionModel | undefined;
  const resources = options.managedResources;
  const resourceStatus = () =>
    resources?.manager.status().resources.flatMap((item) =>
      Schema.is(DeviceModelResource)(item.id)
        ? [
            {
              id: item.id,
              installed: item.installed,
              enabled: item.enabled,
              verified: item.verification?.ready === true,
              updateAvailable: item.update !== null,
              downloadBytes: item.downloadBytes,
              requiredFreeBytes: item.requiredFreeBytes,
              job: item.job
                ? {
                    phase: item.job.phase,
                    completedBytes: item.job.completedBytes,
                    totalBytes: item.job.totalBytes,
                  }
                : null,
            },
          ]
        : [],
    ) ?? [];

  let running = false;
  return {
    async execute(raw: unknown, signal: AbortSignal): Promise<DeviceExecutionReply> {
      const decoded = Schema.decodeUnknownResult(DeviceExecutionRequest, {
        onExcessProperty: "error",
      })(raw);
      if (decoded._tag !== "Success") return { ok: false, code: "invalid" };
      const request = decoded.success;
      const capabilities = deviceCapabilities(options);
      if (signal.aborted) return { ok: false, code: "cancelled" };
      if (running) return { ok: false, code: "busy" };
      if (request.kind === "capabilities")
        return { ok: true, result: { kind: "capabilities", capabilities } };
      if (Schema.is(DeviceTranscriptionRequest)(request)) {
        if (
          request.kind === "transcription_start" &&
          resourceStatus().some((item) => item.job && item.job.phase !== "failed")
        )
          return { ok: false, code: "busy" };
        if (request.kind === "transcription_start" && !capabilities.transcription)
          return { ok: false, code: "unavailable" };
        running = true;
        try {
          return await transcription.execute(request, signal);
        } catch {
          return { ok: false, code: signal.aborted ? "cancelled" : "unavailable" };
        } finally {
          running = false;
        }
      }
      if (transcription.active) return { ok: false, code: "busy" };
      if (Schema.is(DeviceResourceCommand)(request)) {
        if (!resources) return { ok: false, code: "unavailable" };
        running = true;
        try {
          if (request.kind !== "resources") {
            const command =
              request.kind === "resource_enable"
                ? { kind: "enable" as const, id: request.id, enabled: request.enabled }
                : request.action === "cancel"
                  ? { kind: "cancel" as const, id: request.id }
                  : { kind: "operation" as const, id: request.id, action: request.action };
            await resources.manager.command(
              command,
              (id, files, abort) =>
                runtime.runPromise(resources.probe(id, files, abort), { signal: abort }),
              (id) => runtime.runPromise(resources.deactivate(id)),
            );
          }
          return { ok: true, result: { kind: request.kind, resources: resourceStatus() } };
        } catch {
          return { ok: false, code: "unavailable" };
        } finally {
          running = false;
        }
      }
      if (resourceStatus().some((item) => item.job && item.job.phase !== "failed"))
        return { ok: false, code: "busy" };

      if (
        (request.kind === "ocr" && !capabilities.ocr) ||
        ((request.kind === "deidentify" || request.kind === "detect_pii") &&
          !capabilities.deidentification) ||
        (request.kind === "decide" && !capabilities.decision)
      )
        return { ok: false, code: "unavailable" };
      running = true;
      try {
        if (request.kind === "ocr") {
          const bytes = Buffer.from(request.input.contentBase64, "base64");
          try {
            if (
              !bytes.length ||
              bytes.length > ocrMaxBytes ||
              bytes.toString("base64") !== request.input.contentBase64
            )
              return { ok: false, code: "invalid" };
            const report = await runtime.runPromise(
              Effect.flatMap(NativeOcr, (ocr) => ocr.extract(bytes, request.input.mediaType)),
              { signal },
            );
            return { ok: true, result: { kind: "ocr", report } };
          } finally {
            bytes.fill(0);
          }
        }
        if (request.kind === "decide") {
          if (!decision) {
            decision = await runtime.runPromise(
              Effect.flatMap(GpuScheduler, (scheduler) =>
                makeD1DecisionBackend(
                  {
                    ...options,
                    ...(resources && {
                      resolveDecisionInstallation: () => resources.resolveDecision(),
                    }),
                  },
                  scheduler,
                ),
              ),
              { signal },
            );
          }
          if (!decision) return { ok: false, code: "unavailable" };
          const answers = await runtime.runPromise(
            decision.decide(request.state, request.questions),
            { signal },
          );
          const reply = Schema.decodeUnknownSync(DeviceExecutionReply, {
            onExcessProperty: "error",
          })({ ok: true, result: { kind: "decide", answers } });
          if (
            !reply.ok ||
            reply.result.kind !== "decide" ||
            Object.keys(answers).length !== Object.keys(request.questions).length ||
            Object.entries(request.questions).some(([key, q]) => {
              const answer = answers[key];
              return (
                !Object.hasOwn(answers, key) ||
                answer?.type !== q.type ||
                (q.type === "choice" &&
                  answer.type === "choice" &&
                  !Object.hasOwn(q.criteria, answer.choice))
              );
            })
          )
            return { ok: false, code: "invalid" };
          return reply;
        }
        detector ??= await runtime.runPromise(
          Effect.flatMap(GpuScheduler, (scheduler) => makeOpenMedPiiBackend(options, scheduler)),
          { signal },
        );
        if (!detector) return { ok: false, code: "unavailable" };
        if (request.kind === "detect_pii") {
          const entities = await detector(request.texts, request.context, signal);
          if (entities.some((entity) => !request.texts.some((text) => text.includes(entity.text))))
            return { ok: false, code: "invalid" };
          return Schema.decodeUnknownSync(DeviceExecutionReply, { onExcessProperty: "error" })({
            ok: true,
            result: { kind: request.kind, entities },
          });
        }
        const redact = await localTextRedactor(request.texts, detector, request.context, signal);
        return {
          ok: true,
          result: {
            kind: "deidentify",
            texts: [redact(request.texts[0]), ...request.texts.slice(1).map(redact)],
          },
        };
      } catch {
        return { ok: false, code: signal.aborted ? "cancelled" : "unavailable" };
      } finally {
        running = false;
      }
    },
    close: async () => {
      await transcription.close();
      await resources?.stop();
      await runtime.dispose();
    },
  };
}

export async function executeDeviceRequest(
  raw: unknown,
  options: DeviceWorkerOptions,
  signal: AbortSignal,
): Promise<DeviceExecutionReply> {
  const worker = makeDeviceExecutor(options);
  try {
    return await worker.execute(raw, signal);
  } finally {
    await worker.close();
  }
}

// One bounded NDJSON frame at a time. Keep model residency only within this
// authorized process; EOF, signals or protocol violations dispose the runtime.
export async function runDeviceExecutionWorker(options: DeviceWorkerOptions) {
  const reader = Bun.stdin.stream().getReader();
  const controller = new AbortController();
  const worker = makeDeviceExecutor(options);
  const abort = () => {
    controller.abort();
    void reader.cancel().catch(() => {});
  };
  process.once("SIGTERM", abort);
  process.once("SIGINT", abort);
  let chunks: Uint8Array[] = [];
  let size = 0;
  let active: Promise<void> | undefined;
  const send = (reply: DeviceExecutionReply) => {
    if (controller.signal.aborted) return;
    const encoded = JSON.stringify(Schema.encodeSync(DeviceExecutionReply)(reply));
    if (Buffer.byteLength(encoded) > deviceExecutionMaxOutput) throw new Error("invalid");
    process.stdout.write(encoded + "\n");
  };
  try {
    while (!controller.signal.aborted) {
      // eslint-disable-next-line no-await-in-loop -- The private pipe is read sequentially with bounded frames.
      const next = await reader.read();
      if (next.done) break;
      const end = next.value.indexOf(10);
      size += next.value.length;
      if (active || size > deviceExecutionMaxInput || (end >= 0 && end !== next.value.length - 1))
        throw new Error("invalid");
      chunks.push(end < 0 ? next.value : next.value.subarray(0, end));
      if (end < 0) continue;
      const raw: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      chunks = [];
      size = 0;
      active = worker
        .execute(raw, controller.signal)
        .then((reply) => {
          active = undefined;
          send(reply);
          return undefined;
        })
        .catch(abort);
    }
  } catch {
    /* Stop on malformed framing; never log clinical input. */
  } finally {
    abort();
    await active;
    await worker.close();
    process.removeListener("SIGTERM", abort);
    process.removeListener("SIGINT", abort);
  }
}
