import {
  AiPipelineError,
  createLlamaSystemOneDecisionModel,
  type DecisionModel,
} from "@medsuite/ai-pipeline";
import { Effect, Schema } from "effect";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { stopChild } from "../local-ai-backends";
import { runProgram } from "./artifacts";
import type { ResourceFiles, ResourceHost } from "./installation";
import { inklingProfile } from "./inkling-profile";
import { SharedStartup } from "./shared-startup";

const bind = "127.0.0.1";
const strataPort = 16483;
const inkling = "inkling-2-mini-sq-10";
const chat = Schema.decodeUnknownSync(
  Schema.Struct({
    choices: Schema.Array(Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })),
  }),
);

async function reservePort(port: number) {
  return new Promise<number>((resolve, reject) => {
    const listener = createServer();
    listener.once("error", reject);
    listener.listen(port, bind, () => {
      const address = listener.address();
      listener.close();
      if (address && typeof address !== "string") resolve(address.port);
      else reject(new Error("Não foi possível reservar uma porta local."));
    });
  });
}

interface Worker {
  child: Bun.Subprocess<"pipe", "ignore", "ignore" | "pipe">;
  base: string;
  key: string;
  secret: string;
}

async function awaitHealth(
  worker: Worker,
  signal: AbortSignal,
  deadline: number,
  readyFile?: string,
): Promise<void> {
  signal.throwIfAborted();
  if (worker.child.exitCode !== null) {
    const code = worker.child.exitCode >>> 0;
    if (code === 0xc0000135 || code === 0xc0000139)
      throw new Error(
        "O motor local não carregou uma biblioteca nativa (0x" +
          code.toString(16) +
          "). Reinstale o aplicativo atualizado e teste novamente.",
      );
    throw new Error("O motor local encerrou com código " + worker.child.exitCode + ".");
  }
  if (Date.now() >= deadline)
    throw new Error("O motor local não iniciou no prazo. Confira os requisitos de hardware.");
  if (!readyFile || existsSync(readyFile)) {
    const response = await fetch(worker.base + "/health", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
      headers: { Authorization: "Bearer " + worker.secret },
      redirect: "error",
      proxy: false,
    }).catch(() => undefined);
    await response?.body?.cancel();
    if (response?.ok) return;
  }
  await Bun.sleep(150);
  return awaitHealth(worker, signal, deadline, readyFile);
}

export class PortableProcesses {
  private strata: SharedStartup<Worker> | undefined;
  private stoppingStrata: Promise<void> | undefined;
  private readonly secret = crypto.randomUUID();
  private readonly owner = new AbortController();
  private strataKey: string | undefined;

  constructor(private readonly host: ResourceHost) {}

  strataProvider() {
    return {
      kind: "local" as const,
      baseUrl: `http://${bind}:${strataPort}/v1`,
      model: inkling,
      apiKey: this.secret,
    };
  }

  async stopStrata() {
    if (this.stoppingStrata) {
      await this.stoppingStrata;
      return;
    }
    const startup = this.strata;
    this.strata = undefined;
    this.strataKey = undefined;
    startup?.controller.abort();
    const stop = (async () => {
      const worker = await startup?.result.catch(() => undefined);
      if (!worker || worker.child.exitCode !== null) return;
      const response = await fetch(worker.base + "/unload?wait=1", {
        method: "POST",
        headers: { Authorization: "Bearer " + worker.secret },
        proxy: false,
        signal: AbortSignal.timeout(3_000),
      }).catch(() => undefined);
      try {
        await response?.body?.cancel();
      } finally {
        await Effect.runPromise(stopChild(worker.child, true));
      }
    })();
    this.stoppingStrata = stop;
    try {
      await stop;
    } finally {
      if (this.stoppingStrata === stop) this.stoppingStrata = undefined;
    }
  }

  async close() {
    this.owner.abort();
    await this.stopStrata();
  }

  async ensureStrata(files: ResourceFiles, request?: AbortSignal): Promise<Worker> {
    const signal = request ? AbortSignal.any([request, this.owner.signal]) : this.owner.signal;
    while (true) {
      signal.throwIfAborted();
      if (this.stoppingStrata) {
        // eslint-disable-next-line no-await-in-loop -- Recheck ownership after each worker lifecycle transition.
        await this.stoppingStrata;
        continue;
      }
      const current = this.strata;
      if (current && this.strataKey === files.runtime) {
        // eslint-disable-next-line no-await-in-loop -- Recheck ownership after each worker lifecycle transition.
        const worker = await current.wait(signal);
        signal.throwIfAborted();
        if (this.strata !== current) throw new Error("O motor local foi interrompido.");
        if (worker.child.exitCode === null) return worker;
        // eslint-disable-next-line no-await-in-loop -- Recheck ownership after each worker lifecycle transition.
        if (this.strata === current) await this.stopStrata();
        continue;
      }
      if (current) {
        // eslint-disable-next-line no-await-in-loop -- Recheck ownership after each worker lifecycle transition.
        await this.stopStrata();
        continue;
      }
      this.strataKey = files.runtime;
      const started = new SharedStartup((startupSignal) => this.launchStrata(files, startupSignal));
      this.strata = started;
      void started.result.catch(() => {
        if (this.strata === started) {
          this.strata = undefined;
          this.strataKey = undefined;
        }
      });
      // eslint-disable-next-line no-await-in-loop -- Recheck ownership after each worker lifecycle transition.
      const worker = await started.wait(signal);
      signal.throwIfAborted();
      if (this.strata !== started) throw new Error("O motor local foi interrompido.");
      if (worker.child.exitCode === null) return worker;
    }
  }

  private async launchStrata(files: ResourceFiles, signal: AbortSignal) {
    signal.throwIfAborted();
    const runtimeProfile = inklingProfile(process.env);
    const port = await reservePort(strataPort);
    const configDir = join(this.host.configDirectory, "strata");
    const privateData = join(files.runtime, "data");
    await Promise.all([
      mkdir(configDir, { recursive: true }),
      mkdir(privateData, { recursive: true }),
    ]);
    const engine = join(files.runtime, "engine");
    const control = join(files.runtime, "control");
    const python = join(control, "python", "python.exe");
    const model = join(files.model, "Inkling-2-Mini-SQ-10.strata");
    const tokenizer = join(privateData, "tokenizer");
    if (
      !["vocab.json", "merges.txt", "chat_template.jinja"].every((name) =>
        existsSync(join(tokenizer, name)),
      )
    ) {
      await runProgram(
        [
          python,
          "-E",
          "-s",
          "-B",
          join(control, "tools", "inkling_tokenizer.py"),
          "--hf-json",
          join(files.model, "tokenizer.json"),
          "--template",
          join(files.model, "chat_template.jinja"),
          "--out",
          tokenizer,
        ],
        { cwd: control, signal },
      );
    }
    const profile = join(configDir, "inkling.json");
    const readyFile = join(privateData, "ready-" + crypto.randomUUID().slice(0, 8) + ".json");
    await writeFile(
      profile,
      JSON.stringify({
        exe: join(engine, "strata-inkling.exe"),
        cwd: engine,
        lib_dirs: [engine],
        tokenizer,
        log: join(configDir, "engine.log"),
        host: bind,
        port,
        api_key: this.secret,
        gpu: "0",
        model_name: inkling,
        arch: "inkling2_loop",
        parallel: runtimeProfile.parallel,
        max_queue: runtimeProfile.maxQueue,
        queue_timeout: runtimeProfile.queueTimeout,
        lazy_load: false,
        open_browser: false,
        reasoning_effort: "none",
        args: [
          "--native",
          model,
          "--max-context",
          String(runtimeProfile.maxContext),
          "--kv",
          "fp8",
          "--draft",
          "off",
        ],
      }),
      { mode: 0o600 },
    );
    signal.throwIfAborted();
    const child = Bun.spawn(
      [
        python,
        "-E",
        "-s",
        "-B",
        join(control, "strata.py"),
        "serve",
        "--profile",
        profile,
        "--host",
        bind,
        "--port",
        String(port),
        "--offline",
        "--ready-file",
        readyFile,
      ],
      {
        cwd: privateData,
        stdin: "pipe",
        stdout: "ignore",
        stderr: "pipe",
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT,
          USERPROFILE: process.env.USERPROFILE,
          HOMEDRIVE: process.env.HOMEDRIVE,
          HOMEPATH: process.env.HOMEPATH,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          APPDATA: process.env.APPDATA,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          STRATA_HOME: privateData,
          STRATA_INSTALL_DIR: files.runtime,
          STRATA_PROFILE_DIR: configDir,
          STRATA_RUNTIME_DIR: privateData,
          STRATA_STATE_DIR: privateData,
          STRATA_SETTINGS_FILE: join(configDir, "settings.json"),
          STRATA_COMPONENTS_DIR: files.runtime,
          STRATA_MODELS_DIR: files.model,
          STRATA_NO_ACQUIRE: "1",
        },
      },
    );
    this.host.observeProcess?.("strata", child);
    void Bun.write(join(configDir, "terminal-error.log"), child.stderr).catch(() => {});
    const worker = {
      child,
      key: files.runtime,
      base: `http://${bind}:${port}`,
      secret: this.secret,
    };
    try {
      await awaitHealth(worker, signal, Date.now() + 120_000, readyFile);
      return worker;
    } catch (error) {
      await Effect.runPromise(stopChild(child, true));
      throw error;
    }
  }

  async testStrata(files: ResourceFiles, signal: AbortSignal) {
    const worker = await this.ensureStrata(files, signal);
    const response = await fetch(worker.base + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + worker.secret },
      body: JSON.stringify({
        model: inkling,
        max_tokens: 16,
        temperature: 0,
        messages: [{ role: "user", content: "Responda com um cumprimento em português." }],
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(45_000)]),
      proxy: false,
      redirect: "error",
    });
    if (!response.ok || !chat(await response.json()).choices[0]?.message.content.trim())
      throw new Error("O Inkling não respondeu ao teste de geração de texto.");
  }

  decisionModel(
    installation: () => ResourceFiles | undefined,
    external?: DecisionModel,
  ): DecisionModel {
    return {
      decide: (state, questions) => {
        const files = installation();
        if (!files)
          return (
            external?.decide(state, questions) ??
            Effect.fail(new AiPipelineError({ message: "Ative o d1-2B em Recursos locais." }))
          );
        return Effect.tryPromise({
          try: (signal) =>
            this.withDecisionModel(files, signal, (model) =>
              Effect.runPromise(model.decide(state, questions), { signal }),
            ),
          catch: () =>
            new AiPipelineError({ message: "O d1-2B não concluiu a seleção de escores." }),
        });
      },
    };
  }

  async withDecisionModel<T>(
    files: ResourceFiles,
    signal: AbortSignal,
    apply: (model: DecisionModel) => Promise<T>,
  ) {
    const port = await reservePort(0);
    const secret = crypto.randomUUID();
    const child = Bun.spawn(
      [
        process.platform === "win32"
          ? join(files.runtime, "llama-server.exe")
          : join(files.runtime, "llama-" + files.runtime.split(/[\\/]/u).at(-1), "llama-server"),
        "-m",
        join(files.model, "d1-2B-Q8_0.gguf"),
        "--device",
        "none",
        "-ngl",
        "0",
        "-c",
        "4096",
        "-b",
        "4096",
        "-ub",
        "4096",
        "--parallel",
        "1",
        "--host",
        bind,
        "--port",
        String(port),
      ],
      {
        cwd: files.runtime,
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
        env: {
          PATH: process.env.PATH,
          SYSTEMROOT: process.env.SYSTEMROOT,
          LLAMA_API_KEY: secret,
          HOME: process.env.HOME,
        },
        windowsHide: true,
      },
    );
    this.host.observeProcess?.("d1_2b", child);
    const base = `http://${bind}:${port}`;
    try {
      await awaitHealth({ child, base, key: files.runtime, secret }, signal, Date.now() + 45_000);
      return await apply(
        createLlamaSystemOneDecisionModel(base, {
          headers: { Authorization: "Bearer " + secret },
        }),
      );
    } finally {
      await Effect.runPromise(stopChild(child, true));
    }
  }
}
