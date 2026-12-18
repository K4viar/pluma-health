import {
  type LocalResourceId,
  LocalResourceVerification,
  type LocalResourceAction,
  type LocalResourceCommand,
  type LocalResourceJob,
  type LocalResourcesStatus,
} from "@pluma/contracts/ai/local-resources";
import { AppError } from "@pluma/shared/errors";
import { Schema } from "effect";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { totalmem } from "node:os";
import { catalog, resourcePackages, supportedResources, type ResourceRelease } from "./catalog";
import { importArtifact, inOrder } from "./artifacts";
import { fetchStrataModelCatalog } from "./strata-catalog";
import {
  dataDirectory,
  provisionNativeRuntime,
  downloadBytes,
  remainingDownloadBytes,
  requiredFreeBytes,
  installPaths,
  occupiedBytes,
  finishEnvironmentRepair,
  stageInstallation,
  verifyInstallation,
  type ResourceFiles,
  type ResourceHost,
} from "./installation";

const stored = Schema.Struct({
  version: Schema.String,
  enabled: Schema.Boolean,
  occupiedBytes: Schema.Number,
  verification: Schema.NullOr(LocalResourceVerification),
});
const document = Schema.Struct({
  directory: Schema.String,
  entries: Schema.Struct({
    assistant: Schema.optionalKey(stored),
    transcription: Schema.optionalKey(stored),
    ocr: Schema.optionalKey(stored),
    scores: Schema.optionalKey(stored),
    deidentification: Schema.optionalKey(stored),
  }),
});
type Entry = typeof stored.Type;

export type ResourceProbe = (
  id: LocalResourceId,
  files: ResourceFiles,
  signal: AbortSignal,
) => Promise<string>;

function releaseFor(id: LocalResourceId, version: string | undefined) {
  const { stable, previous } = catalog[id];
  return stable.version === version ? stable : previous?.version === version ? previous : undefined;
}

function message(error: unknown) {
  return error instanceof Error ? error.message.slice(0, 700) : "A operação foi interrompida.";
}

function availableDiskBytes(directory: string) {
  let path = directory;
  while (!existsSync(path)) {
    const parent = dirname(path);
    if (parent === path) return null;
    path = parent;
  }
  try {
    const disk = statfsSync(path);
    return disk.bavail * disk.bsize;
  } catch {
    return null;
  }
}

export class LocalResources {
  readonly host: ResourceHost;
  private readonly statePath: string;
  private directory: string;
  private entries: Partial<Record<LocalResourceId, Entry>> = {};
  private readonly jobs = new Map<LocalResourceId, LocalResourceJob>();
  private working: Promise<void> | undefined;
  private installingAll = false;
  private downloadSampleAt = 0;
  private diskSample: { directory: string; at: number; bytes: number | null } | undefined;
  private resourceSample = new Map<
    LocalResourceId,
    { installed: boolean; remaining: number; required: number }
  >();
  private batchIds: LocalResourceId[] = [];
  private sharedArchives: Set<string> | undefined;
  private stopAfterCurrent = false;
  private accepting = false;
  private readonly controller = new AbortController();
  private operation: AbortController | undefined;
  private vramMib: number | null = null;

  constructor(host: ResourceHost) {
    this.host = host;
    this.statePath = join(host.configDirectory, "local-resources.json");
    if (existsSync(this.statePath)) {
      const saved = Schema.decodeUnknownSync(document)(
        JSON.parse(readFileSync(this.statePath, "utf8")),
      );
      this.directory = saved.directory;
      this.entries = saved.entries;
    } else {
      this.directory = host.defaultDirectory;
    }
    const gpuHidden =
      process.env.CUDA_VISIBLE_DEVICES === "" || process.env.CUDA_VISIBLE_DEVICES === "-1";
    const smi = gpuHidden
      ? undefined
      : (Bun.which("nvidia-smi") ??
        (process.platform === "win32"
          ? join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "nvidia-smi.exe")
          : undefined));
    if (smi && existsSync(smi)) {
      const child = Bun.spawn([smi, "--query-gpu=memory.total", "--format=csv,noheader,nounits"], {
        stdout: "pipe",
        stderr: "ignore",
        windowsHide: true,
      });
      void new Response(child.stdout)
        .text()
        .then((data) => {
          const max = Math.max(0, ...data.split("\n").map((row) => Number(row.trim()) || 0));
          if (max) this.vramMib = max;
          return undefined;
        })
        .catch(() => {});
    }
  }

  private save() {
    mkdirSync(this.host.configDirectory, { recursive: true });
    const tmp = this.statePath + ".tmp";
    writeFileSync(tmp, JSON.stringify({ directory: this.directory, entries: this.entries }));
    renameSync(tmp, this.statePath);
  }

  installation(id: LocalResourceId, allowDisabled = false): ResourceFiles | undefined {
    if (!supportedResources().includes(id)) return undefined;
    const entry = this.entries[id];
    const release = releaseFor(id, entry?.version);
    if (!release || (!allowDisabled && !entry?.enabled)) return undefined;
    const paths = installPaths(this.directory, id, release);
    const present = existsSync(paths.runtime) && existsSync(paths.model);
    const pythonRequired = id === "ocr" || id === "transcription" || id === "deidentification";
    return present &&
      !existsSync(join(paths.runtime, ".venv-repair-old")) &&
      (!pythonRequired || existsSync(paths.python)) &&
      (id !== "deidentification" || existsSync(join(paths.model, "model.safetensors")))
      ? paths
      : undefined;
  }

  status(): LocalResourcesStatus {
    const ids = supportedResources();
    const now = performance.now();
    const speedExpired = now - this.downloadSampleAt > 1500;
    if (
      !this.diskSample ||
      this.diskSample.directory !== this.directory ||
      now - this.diskSample.at > 2000 ||
      !this.working
    ) {
      this.diskSample = {
        directory: this.directory,
        at: now,
        bytes: availableDiskBytes(this.directory),
      };
      this.resourceSample.clear();
    }
    return {
      directory: this.directory,
      availableDiskBytes: this.diskSample.bytes,
      supported: ids.length > 0,
      installingAll: this.installingAll,
      batchIds: this.batchIds,
      cancelling: this.stopAfterCurrent || Boolean(this.operation?.signal.aborted),
      resources: ids.map((id) => {
        const entry = this.entries[id];
        const { stable, previous } = catalog[id];
        let sample = this.resourceSample.get(id);
        if (!sample) {
          const remaining = remainingDownloadBytes(this.directory, id, stable);
          sample = {
            installed: Boolean(this.installation(id, true)),
            remaining,
            required: requiredFreeBytes(this.directory, id, stable, remaining),
          };
          this.resourceSample.set(id, sample);
        }
        const installed = sample.installed;
        const release = releaseFor(id, entry?.version) ?? stable;
        const lowRam = totalmem() < release.ramGib * 1024 ** 3;
        const lowVram = (this.vramMib ?? 0) < release.vramMib;
        const job = this.jobs.get(id) ?? null;
        return {
          id,
          installed,
          enabled: installed && Boolean(entry?.enabled),
          version: entry?.version ?? null,
          update: installed && entry?.version !== stable.version ? stable.version : null,
          rollback:
            installed && entry?.version === stable.version ? (previous?.version ?? null) : null,
          occupiedBytes: installed ? (entry?.occupiedBytes ?? 0) : 0,
          downloadBytes: downloadBytes(id, stable),
          remainingDownloadBytes: sample.remaining,
          requiredFreeBytes: sample.required,
          hardwareWarning: lowRam
            ? "RAM recomendada: " + String(release.ramGib) + " GiB."
            : lowVram
              ? id === "transcription" || id === "deidentification"
                ? "GPU NVIDIA com " +
                  String(release.vramMib) +
                  " MiB de VRAM recomendada; sem CUDA BF16, use CPU (mais lento)."
                : "GPU NVIDIA com " + String(release.vramMib) + " MiB de VRAM recomendada."
              : null,
          verification: installed ? (entry?.verification ?? null) : null,
          job: job?.bytesPerSecond != null && speedExpired ? { ...job, bytesPerSecond: null } : job,
        };
      }),
    };
  }

  strataCatalog(signal: AbortSignal) {
    return fetchStrataModelCatalog(this.vramMib, signal);
  }

  async command(
    input: LocalResourceCommand,
    probe: ResourceProbe,
    deactivate: (id: LocalResourceId) => Promise<void>,
  ) {
    if (input.kind === "cancel") {
      const phase = this.jobs.get(input.id)?.phase;
      if (!this.operation || !phase || phase === "failed" || phase === "removing")
        throw new AppError("Não há uma instalação cancelável em andamento.", 409);
      if (
        phase === "downloading" ||
        phase === "verifying" ||
        phase === "extracting" ||
        phase === "installing" ||
        phase === "preparing"
      )
        this.operation.abort(new Error("Instalação cancelada. A instalação pode ser retomada."));
      else if (this.installingAll) this.stopAfterCurrent = true;
      else throw new AppError("Aguarde o teste atual terminar.", 409);
      return this.status();
    }
    if (this.working || this.accepting)
      throw new AppError("Aguarde a operação de recursos em andamento.", 409);
    this.accepting = true;
    try {
      return await this.applyCommand(input, probe, deactivate);
    } finally {
      this.accepting = false;
    }
  }

  private async applyCommand(
    input: Exclude<LocalResourceCommand, { kind: "cancel" }>,
    probe: ResourceProbe,
    deactivate: (id: LocalResourceId) => Promise<void>,
  ) {
    if (input.kind === "directory") {
      if (Object.keys(this.entries).length)
        throw new AppError("Remova os recursos instalados antes de trocar a pasta.", 409);
      const directory = await dataDirectory(input.directory).catch((error: unknown) => {
        throw new AppError(message(error), 400);
      });
      if (directory !== this.directory) {
        this.directory = directory;
        this.entries = {};
        this.jobs.clear();
        this.save();
      }
      return this.status();
    }
    if (input.kind === "installAll") {
      const pending = this.status()
        .resources.filter(
          (item) =>
            (!item.installed || !item.verification?.ready) &&
            (input.ids ? input.ids.includes(item.id) : !item.hardwareWarning),
        )
        .toSorted((a, b) => a.downloadBytes - b.downloadBytes);
      if (pending.length) {
        this.batchIds = pending.map((item) => item.id);
        this.start(
          (signal) =>
            inOrder(pending, async ({ id, installed, version }) => {
              if (signal.aborted || this.stopAfterCurrent) return;
              const current = releaseFor(id, version ?? undefined);
              const target = installed && current ? current : catalog[id].stable;
              await this.run(
                id,
                installed ? "reinstall" : "install",
                target,
                current,
                probe,
                deactivate,
                signal,
              );
            }),
          true,
        );
      }
      return this.status();
    }
    if (input.kind === "importInkling") {
      const id = "assistant";
      if (!supportedResources().includes(id) || this.entries[id]?.enabled)
        throw new AppError("Desative o Assistente antes de importar o modelo.", 409);
      const pkg = resourcePackages.inkling;
      const model = pkg.files.find((item) => item.name.endsWith(".strata"));
      if (!model) throw new Error("Modelo ausente no catálogo.");
      this.start(async (signal) => {
        this.setJob(id, "install", "verifying");
        try {
          const root = await dataDirectory(this.directory);
          await importArtifact(root, input.file, pkg, model, signal);
          this.resourceSample.delete(id);
          this.jobs.delete(id);
          this.directory = root;
          this.save();
        } catch (error) {
          this.jobs.set(id, {
            action: "install",
            phase: "failed",
            completedBytes: 0,
            totalBytes: 0,
            bytesPerSecond: null,
            message: message(error),
          });
        }
      });
      return this.status();
    }
    const { id } = input;
    if (!supportedResources().includes(id))
      throw new AppError("Este recurso não tem um motor compatível com este sistema.", 409);
    if (input.kind === "enable") {
      const entry = this.entries[id];
      if (!entry || !this.installation(id, true) || (input.enabled && !entry.verification?.ready))
        throw new AppError("Teste o recurso antes de ativá-lo.", 409);
      this.entries[id] = { ...entry, enabled: input.enabled };
      try {
        if (!input.enabled) await deactivate(id);
      } catch (error) {
        this.entries[id] = entry;
        throw error;
      }
      this.save();
      return this.status();
    }
    const action = input.action;
    const entry = this.entries[id];
    const { stable, previous } = catalog[id];
    const current = releaseFor(id, entry?.version);
    const target =
      action === "rollback"
        ? previous
        : action === "install" || action === "update"
          ? stable
          : action === "remove"
            ? (current ?? stable)
            : current;
    if (
      !target ||
      (action === "install" && current && this.installation(id, true)) ||
      ((action === "reinstall" ||
        action === "remove" ||
        action === "rollback" ||
        action === "update") &&
        entry?.enabled) ||
      ((action === "rollback" || action === "update") &&
        (!current || current.version === target.version))
    ) {
      throw new AppError(
        "A ação requer um recurso instalado, desativado ou com outra versão disponível.",
        409,
      );
    }
    this.start((signal) => this.run(id, action, target, current, probe, deactivate, signal));
    return this.status();
  }

  private start(work: (signal: AbortSignal) => Promise<void>, installingAll = false) {
    const operation = new AbortController();
    this.operation = operation;
    this.installingAll = installingAll;
    if (!installingAll) this.batchIds = [];
    this.stopAfterCurrent = false;
    this.sharedArchives = installingAll ? new Set() : undefined;
    this.working = work(AbortSignal.any([this.controller.signal, operation.signal])).finally(
      async () => {
        await inOrder([...(this.sharedArchives ?? [])], (archive) =>
          rm(archive, { force: true }).catch(() => {}),
        );
        this.sharedArchives = undefined;
        this.installingAll = false;
        this.stopAfterCurrent = false;
        this.operation = undefined;
        this.working = undefined;
        this.diskSample = undefined;
      },
    );
  }

  private async run(
    id: LocalResourceId,
    action: LocalResourceAction,
    target: ResourceRelease,
    current: ResourceRelease | undefined,
    probe: ResourceProbe,
    deactivate: (id: LocalResourceId) => Promise<void>,
    signal: AbortSignal,
  ) {
    this.setJob(id, action, "preparing");
    try {
      await this.execute(id, action, target, current, probe, deactivate, signal);
    } catch (error) {
      this.jobs.set(id, {
        action,
        phase: "failed",
        completedBytes: 0,
        totalBytes: 0,
        bytesPerSecond: null,
        message: message(signal.aborted ? signal.reason : error),
      });
    }
  }

  async stop() {
    this.controller.abort();
    await this.working;
  }

  private setJob(
    id: LocalResourceId,
    action: LocalResourceAction,
    phase: LocalResourceJob["phase"],
    completedBytes = 0,
    totalBytes = 0,
    bytesPerSecond: number | null = null,
    detail = "",
  ) {
    if (bytesPerSecond !== null) this.downloadSampleAt = performance.now();
    this.jobs.set(id, {
      action,
      phase,
      completedBytes,
      totalBytes,
      bytesPerSecond,
      message: detail,
    });
  }

  private async remove(root: string, paths: ResourceFiles, preserved?: ResourceFiles) {
    const shared =
      paths.interpreter &&
      paths.interpreter !== paths.runtime &&
      paths.interpreter !== preserved?.interpreter &&
      !supportedResources().some((id) => {
        const { stable, previous } = catalog[id];
        return [stable, previous].some((release) => {
          if (!release) return false;
          const other = installPaths(root, id, release);
          return (
            other.runtime !== paths.runtime &&
            other.interpreter === paths.interpreter &&
            existsSync(other.runtime)
          );
        });
      })
        ? paths.interpreter
        : undefined;
    await inOrder([paths.runtime, paths.model, ...(shared ? [shared] : [])], async (path) => {
      if (path === preserved?.runtime || path === preserved?.model || !existsSync(path)) return;
      const target = await realpath(path);
      const descendant = relative(root, target);
      if (
        relative(path, target) !== "" ||
        descendant.startsWith("..") ||
        isAbsolute(descendant) ||
        !/^(runtimes|models)[\\/]/u.test(descendant)
      )
        throw new Error("A pasta do recurso está fora do diretório gerenciado.");
      await rm(target, { recursive: true, force: true });
    });
  }

  private async execute(
    id: LocalResourceId,
    action: LocalResourceAction,
    target: ResourceRelease,
    current: ResourceRelease | undefined,
    probe: ResourceProbe,
    deactivate: (id: LocalResourceId) => Promise<void>,
    signal: AbortSignal,
  ) {
    const root = await dataDirectory(this.directory);
    const prior = this.entries[id];
    const paths = installPaths(root, id, target);
    if (action === "remove") {
      this.setJob(id, action, "removing");
      await deactivate(id);
      await this.remove(root, paths);
      // Model artifacts are resource-specific. Do not discard the shared Python
      // archive or another resource's resumable downloads.
      const downloads = join(root, ".downloads");
      if (existsSync(downloads) && relative(downloads, await realpath(downloads)) === "") {
        await inOrder(resourcePackages[target.model].files, async (artifact) => {
          const partial = join(downloads, artifact.sha256 + ".part");
          await rm(partial, { force: true });
          await rm(partial + ".unpack", { recursive: true, force: true });
        });
      }
      delete this.entries[id];
      this.save();
      if (
        (id === "ocr" || id === "transcription" || id === "deidentification") &&
        !this.entries.ocr &&
        !this.entries.transcription &&
        !this.entries.deidentification &&
        !supportedResources().some((resource) => {
          const { stable, previous } = catalog[resource];
          return [stable, previous].some((release) => {
            if (!release) return false;
            const files = installPaths(root, resource, release);
            return files.interpreter && existsSync(files.runtime);
          });
        })
      ) {
        const cache = join(root, ".uv-cache");
        if (existsSync(cache) && (await realpath(cache)) === cache)
          await rm(cache, { recursive: true, force: true });
      }
      this.jobs.delete(id);
      return;
    }
    if (action === "reinstall") {
      await deactivate(id);
    }
    const verified = new Set<string>();
    const protectedPaths = new Set(
      supportedResources().flatMap((other) => {
        if (other === id || !this.entries[other]?.enabled) return [];
        const installed = this.installation(other);
        return installed?.interpreter ? [installed.interpreter] : [];
      }),
    );
    try {
      if (action !== "test")
        await stageInstallation(
          this.host,
          id,
          target,
          root,
          signal,
          (phase, bytes, total, speed, detail) =>
            this.setJob(id, action, phase, bytes, total, speed, detail),
          verified,
          this.sharedArchives,
          action === "reinstall",
          protectedPaths,
        );
      else await finishEnvironmentRepair(paths, false);
    } catch (error) {
      await finishEnvironmentRepair(paths, false);
      throw error;
    }
    let ready = false;
    let diagnostic: string;
    try {
      this.setJob(id, action, "verifying");
      await verifyInstallation(root, id, target, signal, verified);
      this.setJob(id, action, "testing");
      await provisionNativeRuntime(this.host, id, paths);
      diagnostic = await probe(id, paths, signal);
      ready = true;
    } catch (error) {
      await finishEnvironmentRepair(paths, false);
      signal.throwIfAborted();
      diagnostic = message(error);
      if (action === "update" || action === "rollback") throw error;
    }
    if (signal.aborted) {
      await finishEnvironmentRepair(paths, false);
      signal.throwIfAborted();
    }
    if (ready) await finishEnvironmentRepair(paths, true);
    this.entries[id] = {
      version: target.version,
      enabled: ready && Boolean(prior?.enabled),
      occupiedBytes: (await occupiedBytes(paths.runtime)) + (await occupiedBytes(paths.model)),
      verification: { at: new Date().toISOString(), ready, message: diagnostic },
    };
    this.directory = root;
    this.save();
    this.resourceSample.delete(id);
    if (current && current.version !== target.version)
      await this.remove(root, installPaths(root, id, current), paths);
    this.jobs.delete(id);
  }
}
