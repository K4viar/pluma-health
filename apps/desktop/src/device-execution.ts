import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import { Schema } from "effect";
import {
  DeviceExecutionJob,
  DeviceTranscriptionRequest,
  DeviceResourceCommand,
  DeviceExecutionReply,
  deviceExecutionMaxInput,
  deviceExecutionMaxOutput,
  type DeviceCapabilities,
  type DeviceExecutionRequest,
} from "@pluma/contracts/ai/device-execution";
import { resolveServerLaunchSpec, type DesktopServerManagerOptions } from "./server-manager";

const channels = ["status", "enable", "disable", "execute", "cancel"] as const;
const prefix = "pluma:device-execution:";
const unavailable: DeviceExecutionReply = { ok: false, code: "unavailable" };
const empty: DeviceCapabilities = {
  ocr: false,
  deidentification: false,
  transcription: false,
  decision: false,
  resources: false,
};

function executionSenderAllowed(
  senderId: number,
  windowId: number,
  mainFrame: boolean,
  url: string,
  origin: string,
) {
  try {
    return (
      senderId === windowId &&
      mainFrame &&
      new URL(url).protocol === "https:" &&
      new URL(url).origin === origin
    );
  } catch {
    return false;
  }
}

type WorkerOptions = Pick<
  DesktopServerManagerOptions,
  "packaged" | "resourcesPath" | "repoRoot" | "bunExecutable"
> & { userData: string; localAiDirectory?: string; nemotronDirectory?: string };
function workerLaunch(options: WorkerOptions) {
  const spec = resolveServerLaunchSpec(options);
  // Reuse only the trusted executable/entrypoint. Never forward clinical server arguments.
  const args = [
    ...(options.packaged ? [] : ["--no-env-file", ...spec.args.slice(0, 1)]),
    "--device-execution-worker",
    ...(options.localAiDirectory ? ["--local-ai-directory", options.localAiDirectory] : []),
    ...(options.nemotronDirectory ? ["--nemotron-directory", options.nemotronDirectory] : []),
  ];
  const env: NodeJS.ProcessEnv = {};
  const keys = [
    "PATH",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "SystemRoot",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LOCALAPPDATA",
    "APPDATA",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "LANG",
    "LC_ALL",
  ];
  if (!options.packaged) keys.push("PLUMA_DEV_UV", "PLUMA_DEV_DATA_DIR", "PLUMA_DEV_VC_RUNTIME");
  for (const key of keys) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.PLUMA_DESKTOP_USER_DATA = options.userData;
  return { ...spec, args, env };
}

// The private child is scoped to a single authorization. Never retry a job
// automatically, including after malformed output or process failure.
function makeDeviceWorker(options: WorkerOptions, idleMs = 120_000) {
  type Child = ChildProcessByStdio<Writable, Readable, null>;
  let child: Child | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let stopping: Promise<void> | undefined;
  let pending:
    { request: DeviceExecutionRequest; finish: (reply: DeviceExecutionReply) => void } | undefined;
  let chunks: Buffer[] = [];
  let size = 0;

  function stop() {
    clearTimeout(idle);
    if (stopping) return stopping;
    const current = child;
    if (!current) return Promise.resolve();
    stopping = new Promise<void>((resolve) => {
      const force = setTimeout(() => current.kill("SIGKILL"), 15_000);
      force.unref();
      current.once("close", () => {
        clearTimeout(force);
        stopping = undefined;
        resolve();
      });
      current.stdin.end();
    });
    return stopping;
  }

  function start() {
    const spec = workerLaunch(options);
    const current = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    child = current;
    current.stdin.on("error", () => void stop());
    current.stdout.on("data", (chunk: Buffer) => {
      if (child !== current || stopping) return;
      const end = chunk.indexOf(10);
      size += chunk.length;
      if (
        !pending ||
        size > deviceExecutionMaxOutput + 1 ||
        (end >= 0 && end !== chunk.length - 1)
      ) {
        void stop();
        return;
      }
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end < 0) return;
      try {
        const reply = Schema.decodeUnknownSync(DeviceExecutionReply, { onExcessProperty: "error" })(
          JSON.parse(Buffer.concat(chunks).toString("utf8")),
        );
        if (reply.ok && reply.result.kind !== pending.request.kind) throw new Error("mismatch");
        const finished = pending;
        pending = undefined;
        chunks = [];
        size = 0;
        idle = setTimeout(() => void stop(), idleMs);
        idle.unref();
        finished.finish(reply);
      } catch {
        void stop();
      }
    });
    current.once("error", () => void stop());
    current.once("close", () => {
      if (child !== current) return;
      clearTimeout(idle);
      child = undefined;
      chunks = [];
      size = 0;
      const finished = pending;
      pending = undefined;
      finished?.finish(unavailable);
    });
    return current;
  }

  function execute(
    request: DeviceExecutionRequest,
    signal: AbortSignal,
  ): Promise<DeviceExecutionReply> {
    if (signal.aborted) return Promise.resolve({ ok: false, code: "cancelled" });
    if (pending || stopping) return Promise.resolve({ ok: false, code: "busy" });
    const input = JSON.stringify(request) + "\n";
    if (Buffer.byteLength(input) > deviceExecutionMaxInput)
      return Promise.resolve({ ok: false, code: "invalid" });
    clearTimeout(idle);
    let current;
    try {
      current = child ?? start();
    } catch {
      return Promise.resolve(unavailable);
    }
    return new Promise((resolve) => {
      let cancelled = false;
      const abort = () => {
        cancelled = true;
        void stop();
      };
      const timeout = setTimeout(abort, request.kind === "transcription_start" ? 300_000 : 200_000);
      pending = {
        request,
        finish: (reply) => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", abort);
          resolve(cancelled || signal.aborted ? { ok: false, code: "cancelled" } : reply);
        },
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      else current.stdin.write(input);
    });
  }
  return { execute, stop };
}

export function registerDeviceExecution(
  window: BrowserWindow,
  origin: string,
  options: WorkerOptions,
) {
  let enabled = false,
    capabilities = empty,
    epoch = 0,
    prompting = false;
  let active:
    { id: string; controller: AbortController; promise: Promise<DeviceExecutionReply> } | undefined;
  const worker = makeDeviceWorker(options);
  let lastPrompt = 0;
  const status = () => ({ enabled, capabilities: enabled ? capabilities : empty });
  const revoke = () => {
    epoch++;
    enabled = false;
    capabilities = empty;
    active?.controller.abort();
    void worker.stop();
  };
  const authorize = (event: IpcMainInvokeEvent) =>
    !window.isDestroyed() &&
    executionSenderAllowed(
      event.sender.id,
      window.webContents.id,
      event.senderFrame === window.webContents.mainFrame,
      event.senderFrame?.url ?? "",
      origin,
    );
  const run = (id: string, request: DeviceExecutionRequest) => {
    if (active) return Promise.resolve<DeviceExecutionReply>({ ok: false, code: "busy" });
    const controller = new AbortController();
    const currentEpoch = epoch;
    const promise = worker
      .execute(request, controller.signal)
      .then((reply) =>
        currentEpoch === epoch ? reply : ({ ok: false, code: "cancelled" } as const),
      )
      .finally(() => {
        active = undefined;
      });
    active = { id, controller, promise };
    return promise;
  };
  ipcMain.handle(prefix + "status", (event) =>
    authorize(event) ? status() : { enabled: false, capabilities: empty },
  );
  ipcMain.handle(prefix + "enable", async (event) => {
    if (!authorize(event)) return { enabled: false, capabilities: empty };
    if (prompting || active || Date.now() - lastPrompt < 3000) return status();
    if (enabled) return status();
    prompting = true;
    lastPrompt = Date.now();
    const currentEpoch = epoch;
    try {
      const choice = await dialog.showMessageBox(window, {
        type: "question",
        title: "Processamento local — Pluma Health",
        message: "Permitir execução de IA local?",
        detail:
          "Origem: " +
          origin +
          "\nEsta página poderá solicitar OCR, desidentificação, transcrição e decisões usando os modelos instalados neste computador. Apenas os dados fornecidos pela página serão processados. A autorização termina ao recarregar ou fechar a janela.\n" +
          (process.platform === "darwin"
            ? "Para revogar, use Pluma Health → Desativar execução de IA local."
            : "Para revogar, pressione Ctrl+Shift+F8."),
        buttons: ["Cancelar", "Permitir nesta janela"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice.response !== 1 || epoch !== currentEpoch || !authorize(event)) return status();
      const result = await run("probe", { kind: "capabilities" });
      if (
        epoch === currentEpoch &&
        authorize(event) &&
        result.ok &&
        result.result.kind === "capabilities"
      ) {
        capabilities = result.result.capabilities;
        enabled = true;
      }
      return status();
    } finally {
      prompting = false;
    }
  });
  ipcMain.handle(prefix + "disable", (event) => {
    if (authorize(event)) revoke();
  });
  ipcMain.handle(prefix + "execute", async (event, raw: unknown) => {
    if (!authorize(event) || !enabled) return { ok: false, code: "disabled" };
    if (prompting) return { ok: false, code: "busy" };
    const decoded = Schema.decodeUnknownResult(DeviceExecutionJob, { onExcessProperty: "error" })(
      raw,
    );
    if (decoded._tag !== "Success" || decoded.success.request.kind === "capabilities")
      return { ok: false, code: "invalid" };
    const { id, request } = decoded.success;
    if (
      (request.kind === "ocr" && !capabilities.ocr) ||
      (request.kind === "deidentify" && !capabilities.deidentification) ||
      (request.kind === "decide" && !capabilities.decision) ||
      (Schema.is(DeviceResourceCommand)(request) && !capabilities.resources) ||
      (Schema.is(DeviceTranscriptionRequest)(request) && !capabilities.transcription)
    )
      return unavailable;
    if (
      Schema.is(DeviceResourceCommand)(request) &&
      request.kind !== "resources" &&
      !(request.kind === "resource_operation" && request.action === "cancel")
    ) {
      if (active) return { ok: false, code: "busy" };
      prompting = true;
      const currentEpoch = epoch;
      try {
        const action =
          request.kind === "resource_enable"
            ? request.enabled
              ? "Ativar"
              : "Desativar"
            : request.action === "install"
              ? "Instalar"
              : request.action === "update"
                ? "Atualizar"
                : "Testar";
        const choice = await dialog.showMessageBox(window, {
          type: "question",
          title: "Recursos locais — Pluma Health",
          message: action + " recurso " + request.id + "?",
          detail:
            "Origem: " +
            origin +
            "\nA operação usa apenas o catálogo de recursos do aplicativo; a instalação pode exigir vários GB e acesso à rede.",
          buttons: ["Cancelar", "Autorizar"],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (choice.response !== 1 || epoch !== currentEpoch || !enabled || !authorize(event))
          return { ok: false, code: "cancelled" };
      } finally {
        prompting = false;
      }
    }
    const reply = await run(id, request);
    if (
      reply.ok &&
      Schema.is(DeviceResourceCommand)(request) &&
      !active &&
      enabled &&
      authorize(event)
    ) {
      const update = await run("probe", { kind: "capabilities" });
      if (update.ok && update.result.kind === "capabilities")
        capabilities = update.result.capabilities;
    }
    return reply;
  });
  ipcMain.handle(prefix + "cancel", (event, id: unknown) => {
    if (authorize(event) && active?.id === id) active?.controller.abort();
  });
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) revoke();
  });
  window.webContents.on("render-process-gone", revoke);
  window.once("closed", () => {
    revoke();
    for (const channel of channels) ipcMain.removeHandler(prefix + channel);
  });
  return {
    revoke,
    stop: async () => {
      revoke();
      await active?.promise;
      await worker.stop();
    },
  };
}
