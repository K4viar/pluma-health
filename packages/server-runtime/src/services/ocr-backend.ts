import { OcrExtractionResult, type OcrMediaType } from "@pluma/contracts/ai/ocr";
import { AppError } from "@pluma/shared/errors";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { GpuScheduler } from "./gpu-scheduler";
import {
  defaultLocalAiDirectory,
  stopChild,
  type LocalAiRuntimeOptions,
} from "./local-ai-backends";

export interface OcrInstallation {
  readonly python: string;
  readonly sidecar: string;
  readonly model: string;
  readonly cwd: string;
}

export class NativeOcr extends Context.Service<
  NativeOcr,
  {
    readonly extract: (
      bytes: Uint8Array<ArrayBuffer>,
      mediaType: typeof OcrMediaType.Type,
      installation?: OcrInstallation,
      beforeSend?: () => Promise<void>,
    ) => Effect.Effect<typeof OcrExtractionResult.Type, AppError>;
    readonly stop: () => Effect.Effect<void, AppError>;
  }
>()("@pluma/server-runtime/NativeOcr") {}

const readyPort = Schema.decodeUnknownResult(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("ocr.ready"),
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    }),
  ),
);
const decode = Schema.decodeUnknownSync(OcrExtractionResult, { onExcessProperty: "error" });
const unavailable = () =>
  new AppError("OCR local indisponível. Verifique a instalação no computador da clínica.", 503);

export function makeOcrLayer(options: LocalAiRuntimeOptions) {
  return Layer.effect(
    NativeOcr,
    Effect.gen(function* () {
      const scheduler = yield* GpuScheduler;
      const requests = yield* Semaphore.make(1);
      const dir = options.localAiDirectory ?? defaultLocalAiDirectory();
      const python =
        options.ocrPython ??
        join(
          dir,
          "ocr-venv",
          ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]),
        );
      const sidecar = join(dir, "ocr_sidecar.py");
      const model = join(dir, "models", "ocr-por");
      let active:
        | {
            installation: OcrInstallation;
            child: Bun.Subprocess<"pipe", "pipe", "ignore">;
            token: string;
            port: number;
          }
        | undefined;

      const unload = () =>
        Effect.gen(function* () {
          const child = active?.child;
          active = undefined;
          yield* stopChild(child, true);
        });

      const load = (installation: OcrInstallation) =>
        Effect.gen(function* () {
          if (
            active?.child.exitCode === null &&
            active.installation.python === installation.python &&
            active.installation.model === installation.model
          )
            return;
          yield* unload();
          if (
            ![
              installation.python,
              installation.sidecar,
              join(installation.model, "por.traineddata"),
            ].every(existsSync)
          )
            yield* Effect.fail(unavailable());
          const token = crypto.randomUUID();
          const child = yield* Effect.try({
            try: () =>
              Bun.spawn(
                [
                  installation.python,
                  "-I",
                  "-B",
                  "-u",
                  installation.sidecar,
                  "--model",
                  installation.model,
                ],
                {
                  cwd: installation.cwd,
                  stdin: "pipe",
                  stdout: "pipe",
                  stderr: "ignore",
                  windowsHide: true,
                  env: {
                    PATH: process.env.PATH,
                    SYSTEMROOT: process.env.SYSTEMROOT,
                    PLUMA_LOCAL_AI_TOKEN: token,
                  },
                },
              ),
            catch: unavailable,
          });
          options.observeProcess?.("ocr", child);
          const ready = Promise.withResolvers<number>();
          void (async () => {
            let pending = "";
            for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
              const lines = (pending + chunk).split("\n");
              pending = lines.pop()?.slice(-1024) ?? "";
              for (const line of lines) {
                const event = readyPort(line);
                if (event._tag === "Success") ready.resolve(event.success.port);
              }
            }
            ready.reject(unavailable());
          })().catch(() => ready.reject(unavailable()));
          const port = yield* Effect.tryPromise({
            try: () => ready.promise,
            catch: unavailable,
          }).pipe(
            Effect.timeout("5 seconds"),
            Effect.onError(() => stopChild(child, true)),
          );
          active = { child, token, port, installation };
        });

      yield* scheduler.register({
        id: "ocr",
        vramMib: 0,
        ...(options.idleUnloadMs === undefined ? {} : { idleUnloadMs: options.idleUnloadMs }),
        unload,
        load: () => Effect.void,
      });
      return {
        stop: () =>
          Effect.gen(function* () {
            const stopped = yield* requests.withPermitsIfAvailable(1)(unload());
            if (stopped._tag === "None")
              yield* Effect.fail(new AppError("Aguarde a leitura do laudo terminar.", 409));
          }),
        extract: (bytes, mediaType, override, beforeSend) =>
          Effect.gen(function* () {
            const selected =
              override ??
              (options.resolveOcr ? options.resolveOcr() : { python, sidecar, model, cwd: dir });
            if (!selected) return yield* Effect.fail(unavailable());
            const result = yield* requests.withPermitsIfAvailable(1)(
              scheduler
                .withLease(
                  "ocr",
                  Effect.gen(function* () {
                    yield* load(selected);
                    return yield* Effect.tryPromise({
                      try: async (signal) => {
                        if (!active || active.child.exitCode !== null) throw unavailable();
                        await beforeSend?.();
                        signal.throwIfAborted();
                        const response = await fetch(`http://127.0.0.1:${active.port}/v1/ocr`, {
                          method: "POST",
                          proxy: false,
                          headers: {
                            "Content-Type": mediaType,
                            Authorization: `Bearer ${active.token}`,
                          },
                          body: bytes,
                          signal: AbortSignal.any([signal, AbortSignal.timeout(125_000)]),
                          redirect: "error",
                        });
                        if (!response.ok) {
                          await response.body?.cancel();
                          throw new AppError(
                            "Não foi possível ler este arquivo no OCR local. Verifique o formato, o tamanho e o limite de 10 páginas.",
                          );
                        }
                        const report = decode(await response.json());
                        if (report.pages.every(({ text }) => !text.trim()))
                          throw new AppError(
                            "O OCR local não encontrou texto legível neste arquivo.",
                          );
                        return report;
                      },
                      catch: (error) => (error instanceof AppError ? error : unavailable()),
                    });
                  }),
                )
                .pipe(
                  Effect.mapError((error) => (error instanceof AppError ? error : unavailable())),
                ),
            );
            if (result._tag === "None") {
              return yield* Effect.fail(
                new AppError("O OCR local está ocupado. Tente novamente.", 429),
              );
            }
            return result.value;
          }),
      };
    }),
  );
}
