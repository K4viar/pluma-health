import { withModelLease, type DecisionModel, type InjectedModel } from "@pluma/ai-pipeline";
import type { LocalResourceId } from "@pluma/contracts/ai/local-resources";
import type { ClinicianAiSettings, LocalProvider } from "@pluma/contracts/ai/provider-config";
import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { Effect, Schema, Stream } from "effect";
import { AppError } from "@pluma/shared/errors";
import { GpuScheduler } from "../gpu-scheduler";
import { NativeOcr } from "../ocr-backend";
import { nemotronVramMib, testNemotronInstallation } from "../nemotron-transcription";
import { probeTorchVram, reserveEphemeralPort } from "../local-ai-backends";
import { LocalResources } from "./manager";
import { PortableProcesses } from "./processes";
import { runProgram } from "./artifacts";
import type { ResourceFiles, ResourceHost } from "./installation";

export type { ResourceHost } from "./installation";

export interface ResourceSidecarHost extends ResourceHost {
  ocrSample: string;
  speechSample: string;
}

export class ManagedResources {
  readonly manager: LocalResources;
  private readonly processes: PortableProcesses;

  static async create(host: ResourceSidecarHost) {
    return new ManagedResources(host, await reserveEphemeralPort());
  }

  private constructor(
    private readonly host: ResourceSidecarHost,
    strataPort: number,
  ) {
    this.manager = new LocalResources(host);
    this.processes = new PortableProcesses(host, strataPort);
  }

  overlay(config: ClinicianAiSettings): ClinicianAiSettings {
    const assistant = this.manager.installation("assistant") && this.processes.strataProvider();
    const hasScores = Boolean(this.manager.installation("scores"));
    return {
      ...config,
      ...(assistant && { scribe: assistant, score_extractor: assistant }),
      ...(assistant && !hasScores && { rx_selector: assistant }),
      ...(hasScores && { score_router: { kind: "d1_2b" }, rx_selector: { kind: "d1_2b" } }),
      ...(this.manager.installation("transcription") && { stt: { kind: "nemotron" } }),
    };
  }

  isManagedAssistant(provider: LocalProvider): boolean {
    const configured = this.processes.strataProvider();
    return (
      provider.baseUrl === configured.baseUrl &&
      provider.model === configured.model &&
      provider.apiKey === configured.apiKey
    );
  }

  connectModel(provider: LocalProvider, model: InjectedModel): InjectedModel {
    if (!this.isManagedAssistant(provider)) return model;
    return withModelLease(model, async (signal, work) => {
      const assistant = this.manager.installation("assistant");
      if (!assistant) throw new AppError("Ative o Inkling em Recursos locais.", 409);
      await this.processes.ensureStrata(assistant, signal);
      return work();
    });
  }

  decisionModel(external?: DecisionModel) {
    return this.processes.decisionModel(() => this.manager.installation("scores"), external);
  }

  private ocr(files: ResourceFiles) {
    return {
      python: files.python,
      model: files.model,
      sidecar: this.host.ocrSidecar,
      cwd: files.runtime,
    };
  }

  resolveOcr() {
    const files = this.manager.installation("ocr");
    return files && this.ocr(files);
  }

  resolveOpenMed() {
    const files = this.manager.installation("deidentification");
    return (
      files && {
        python: files.python,
        model: files.model,
        sidecar: this.host.piiSidecar,
        cwd: files.runtime,
      }
    );
  }

  resolveDecision() {
    const files = this.manager.installation("scores");
    if (!files) return undefined;
    const installation = {
      binary:
        process.platform === "win32"
          ? join(files.runtime, "llama-server.exe")
          : join(files.runtime, "llama-" + files.runtime.split(/[\\/]/u).at(-1), "llama-server"),
      model: join(files.model, "d1-2B-Q8_0.gguf"),
      cwd: files.runtime,
    };
    return existsSync(installation.binary) && existsSync(installation.model)
      ? installation
      : undefined;
  }

  resolveNemotron() {
    const files = this.manager.installation("transcription");
    return files && { python: files.python, models: files.model };
  }

  probe(id: LocalResourceId, files: ResourceFiles, signal: AbortSignal) {
    const test = this.testResource(id, files, signal);
    if (id !== "assistant" && id !== "transcription") return test;
    return Effect.gen(function* () {
      const scheduler = yield* GpuScheduler;
      yield* scheduler.register({
        id: "resource_test",
        exclusive: true,
        vramMib: id === "transcription" ? nemotronVramMib : 9600,
        ...(id === "transcription" && {
          resolveVramMib: () => probeTorchVram(files.python, nemotronVramMib, true),
        }),
        idleUnloadMs: 0,
        load: () => Effect.void,
        unload: () => Effect.void,
      });
      return yield* scheduler
        .withLease("resource_test", test)
        .pipe(Effect.ensuring(scheduler.unregister("resource_test")));
    });
  }

  private testResource(id: LocalResourceId, files: ResourceFiles, signal: AbortSignal) {
    switch (id) {
      case "assistant":
        return Effect.tryPromise({
          try: async () => {
            await this.processes.testStrata(files, signal);
            return "O Inkling respondeu pelo servidor local do Assistente.";
          },
          catch: (error) => error,
        }).pipe(Effect.ensuring(Effect.promise(() => this.processes.stopStrata())));
      case "deidentification":
        return Effect.tryPromise({
          try: async () => {
            const output = await runProgram(
              [
                files.python,
                "-I",
                "-u",
                this.host.piiSidecar,
                "--model",
                files.model,
                "--self-test",
              ],
              {
                cwd: files.runtime,
                signal,
                env: {
                  ...process.env,
                  CUDA_VISIBLE_DEVICES: "",
                  PLUMA_PII_DEVICE: "cpu",
                  HF_HUB_OFFLINE: "1",
                  TRANSFORMERS_OFFLINE: "1",
                },
              },
            );
            return (
              "OpenMed PII identificou dados fictícios localmente. " + output.trim().slice(-160)
            );
          },
          catch: (error) => error,
        });
      case "scores":
        return Effect.tryPromise({
          try: async () => {
            const answers = await this.processes.withDecisionModel(files, signal, (model) =>
              Effect.runPromise(
                model.decide("A amostra fictícia é azul.", {
                  sample: { type: "noul", instructions: "A amostra é azul?" },
                }),
                { signal },
              ),
            );
            if (answers.sample?.type !== "noul" || answers.sample.noul < 0.5)
              throw new Error("O d1-2B não classificou a amostra de teste.");
            return "O d1-2B respondeu pela mesma rota usada para selecionar escores.";
          },
          catch: (error) => error,
        });
      case "ocr":
        return Effect.gen({ self: this }, function* () {
          const backend = yield* NativeOcr;
          const bytes = new Uint8Array(
            yield* Effect.promise(() => Bun.file(this.host.ocrSample).arrayBuffer()),
          );
          const result = yield* backend
            .extract(bytes, "image/png", this.ocr(files))
            .pipe(Effect.ensuring(backend.stop().pipe(Effect.ignore)));
          if (!result.pages.some((page) => /laudo.*teste/iu.test(page.text)))
            return yield* Effect.fail(
              new Error("A leitura do laudo sintético divergiu da referência."),
            );
          return "O OCR leu o texto do laudo sintético.";
        });
      case "transcription":
        return Effect.gen({ self: this }, function* () {
          const bytes = new Uint8Array(
            yield* Effect.promise(() => Bun.file(this.host.speechSample).arrayBuffer()),
          );
          const frames = Array.from({ length: Math.ceil(bytes.length / 8000) }, (_, index) =>
            bytes.subarray(index * 8000, (index + 1) * 8000),
          );
          const ready = yield* testNemotronInstallation(
            { python: files.python, models: files.model },
            this.host.nemotronSidecar,
            {
              streamId: Schema.decodeUnknownSync(AudioStreamId)(crypto.randomUUID()),
              patientId: Schema.decodeUnknownSync(PatientId)(crypto.randomUUID()),
              encounterId: Schema.decodeUnknownSync(EncounterId)(crypto.randomUUID()),
              frames: Stream.fromIterable(frames),
            },
          );
          return (
            "O Nemotron emitiu transcrição final para o áudio sintético." +
            (ready?.device
              ? " Dispositivo: " +
                ready.device.toUpperCase() +
                (ready.dtype ? " · " + ready.dtype : "")
              : "")
          );
        });
    }
    throw new Error("Recurso local desconhecido.");
  }

  deactivate(id: LocalResourceId): Effect.Effect<void, AppError, NativeOcr | GpuScheduler> {
    if (id === "assistant")
      return Effect.gen({ self: this }, function* () {
        const scheduler = yield* GpuScheduler;
        if (!(yield* scheduler.evict("heavy_llm")))
          return yield* Effect.fail(new AppError("Aguarde a geração de texto terminar.", 409));
        return yield* Effect.promise(() => this.processes.stopStrata());
      });
    if (id === "ocr") return Effect.flatMap(NativeOcr, (ocr) => ocr.stop());
    if (id === "deidentification")
      return Effect.gen(function* () {
        const scheduler = yield* GpuScheduler;
        if (!(yield* scheduler.evict("openmed_pii")))
          return yield* Effect.fail(
            new AppError("Aguarde a desidentificação em andamento terminar.", 409),
          );
        return undefined;
      });
    if (id === "transcription")
      return Effect.gen(function* () {
        const scheduler = yield* GpuScheduler;
        if (!(yield* scheduler.evict("nemotron")))
          return yield* Effect.fail(
            new AppError("Aguarde a transcrição em andamento terminar.", 409),
          );
        return undefined;
      });
    if (id === "scores")
      return Effect.gen(function* () {
        const scheduler = yield* GpuScheduler;
        if (!(yield* scheduler.evict("d1_2b")))
          return yield* Effect.fail(new AppError("Aguarde a decisão local terminar.", 409));
        return undefined;
      });
    return Effect.void;
  }

  async stop() {
    await this.manager.stop();
    await this.processes.close();
  }
}
