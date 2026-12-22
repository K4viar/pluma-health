import type { ObserveLocalProcess } from "../local-ai-backends";
import { existsSync, statSync, type Dirent } from "node:fs";
import { copyFile, mkdir, readdir, realpath, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { LocalResourceId } from "@pluma/contracts/ai/local-resources";
import { catalog, resourcePackages, type ResourceRelease } from "./catalog";
import {
  inOrder,
  installPackage,
  managedDirectory,
  verifyArchive,
  runProgram,
  sha256,
} from "./artifacts";

export interface ResourceFiles {
  root: string;
  runtime: string;
  model: string;
  python: string;
  interpreter?: string;
}

export interface ResourceHost {
  observeProcess?: ObserveLocalProcess;
  configDirectory: string;
  defaultDirectory: string;
  uv: string;
  project: string;
  ocrSidecar: string;
  piiSidecar: string;
  vcRuntime: string;
  nemotronSidecar: string;
  systemTar: string;
}

function runtimeSuffix(id: LocalResourceId) {
  return id === "ocr" ? "-ocr" : id === "deidentification" ? "-pii" : "";
}

function pythonResource(id: LocalResourceId) {
  return id === "ocr" || id === "transcription" || id === "deidentification";
}

// Virtual environments contain absolute interpreter paths. Build at the final
// path and retain the old environment until the functional probe succeeds.
export async function finishEnvironmentRepair(files: ResourceFiles, commit: boolean) {
  if (!files.interpreter) return;
  const environment = join(files.runtime, ".venv");
  const previous = join(files.runtime, ".venv-repair-old");
  if (!existsSync(previous)) return;
  await managedDirectory(files.root, files.runtime);
  if (commit) {
    await rm(previous, { recursive: true, force: true });
  } else {
    await rm(environment, { recursive: true, force: true });
    await rename(previous, environment);
  }
}

function interpreterPath(root: string, release: ResourceRelease) {
  return join(root, resourcePackages[release.runtime].path + "-shared");
}

const vcRuntimeNames = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"] as const;

function checkNativePrerequisites(host: ResourceHost) {
  if (!vcRuntimeNames.every((name) => existsSync(join(host.vcRuntime, name))))
    throw new Error(
      "O pacote do Pluma Health não contém o runtime Microsoft Visual C++ x64. Reinstale o aplicativo com o instalador atualizado.",
    );
}

export async function provisionNativeRuntime(
  host: ResourceHost,
  id: LocalResourceId,
  files: ResourceFiles,
) {
  checkNativePrerequisites(host);
  const targets =
    id === "scores"
      ? [files.runtime]
      : id === "assistant"
        ? [join(files.runtime, "engine"), join(files.runtime, "control", "python")]
        : [
            join(files.interpreter ?? files.runtime, "python"),
            dirname(files.python),
            join(files.runtime, ".venv", "Lib", "site-packages", "torch", "lib"),
          ];
  await inOrder(targets.filter(existsSync), async (target) => {
    await inOrder(await readdir(host.vcRuntime), async (name) => {
      if (
        /^(?:msvcp140|vcruntime140|concrt140|vccorlib140)[a-z0-9_]*\.dll$/iu.test(name) &&
        !existsSync(join(target, name))
      )
        await copyFile(join(host.vcRuntime, name), join(target, name));
    });
  });
}

export function installPaths(
  root: string,
  id: LocalResourceId,
  release: ResourceRelease,
): ResourceFiles {
  const runtime = join(root, resourcePackages[release.runtime].path + runtimeSuffix(id));
  return {
    root,
    runtime,
    model: join(root, resourcePackages[release.model].path),
    ...(pythonResource(id) && {
      interpreter: existsSync(join(runtime, ".pluma-sha256.json"))
        ? runtime
        : interpreterPath(root, release),
    }),
    python: join(runtime, ".venv", "Scripts", "python.exe"),
  };
}

const isSynced =
  /(?:^|[\\/])(?:OneDrive[^\\/]*|Dropbox|iCloudDrive|Mobile Documents|CloudStorage|Google Drive|My Drive)(?:[\\/]|$)/iu;
const rejectDirectory = () =>
  new Error(
    "Escolha uma pasta local fora do OneDrive e de outros serviços de sincronização (até 110 caracteres no Windows).",
  );

export async function dataDirectory(path: string) {
  if (
    !isAbsolute(path) ||
    (process.platform === "win32" && (!/^[a-z]:[\\/]/iu.test(path) || path.length > 110)) ||
    isSynced.test(path)
  )
    throw rejectDirectory();
  const candidate = resolve(path);
  if (dirname(candidate) === candidate) throw rejectDirectory();
  let ancestor = candidate;
  while (!existsSync(ancestor)) ancestor = dirname(ancestor);
  const resolved = resolve(await realpath(ancestor), relative(ancestor, candidate));
  const synced = [
    process.env.OneDrive,
    process.env.OneDriveCommercial,
    process.env.OneDriveConsumer,
  ];
  if (
    (process.platform === "win32" && (!/^[a-z]:[\\/]/iu.test(resolved) || resolved.length > 110)) ||
    isSynced.test(resolved) ||
    synced.some(
      (dir) => dir && (resolved.toLowerCase() + "\\").startsWith(resolve(dir).toLowerCase() + "\\"),
    )
  )
    throw rejectDirectory();
  await mkdir(resolved, { recursive: true });
  return resolved;
}

async function verifyPackage(
  root: string,
  path: string,
  files: (typeof resourcePackages)[keyof typeof resourcePackages]["files"],
  signal: AbortSignal,
  verified: ReadonlySet<string>,
) {
  const directory = join(root, path);
  await inOrder(files, async (file) => {
    signal.throwIfAborted();
    if (!file.unpack) {
      const destination = join(directory, file.name);
      if (!verified.has(destination) && (await sha256(destination, signal)) !== file.sha256)
        throw new Error("A integridade de " + file.name + " mudou. Reinstale o recurso.");
      return;
    }
    const unpacked = join(directory, file.unpack);
    if (!verified.has(unpacked)) await verifyArchive(unpacked, file, signal);
  });
}

// The uv cache keeps downloaded wheels so repairs can run offline, but it
// had no ceiling: stale entries from previous versions accumulated forever.
// Above this size, ask uv itself to prune unused entries (never delete cache
// files by hand); entries still referenced by an environment are retained.
const uvCachePruneThresholdBytes = 6 * 1024 * 1024 * 1024;

export async function pruneUvCacheIfOversized(
  uv: string,
  root: string,
  signal: AbortSignal,
  thresholdBytes = uvCachePruneThresholdBytes,
): Promise<boolean> {
  const cache = join(root, ".uv-cache");
  if (!existsSync(cache)) return false;
  let bytes = 0;
  let entries: Dirent[];
  try {
    entries = await readdir(cache, { recursive: true, withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    signal.throwIfAborted();
    if (!entry.isFile()) continue;
    try {
      // eslint-disable-next-line no-await-in-loop -- Early exit once the ceiling is crossed.
      bytes += (await stat(join(entry.parentPath, entry.name))).size;
    } catch {
      continue;
    }
    if (bytes > thresholdBytes) break;
  }
  if (bytes <= thresholdBytes) return false;
  try {
    await runProgram([uv, "cache", "prune", "--no-config", "--cache-dir", cache], {
      cwd: root,
      signal,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SYSTEMROOT: process.env.SYSTEMROOT,
        USERPROFILE: process.env.USERPROFILE,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
      },
    });
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

export async function occupiedBytes(directory: string) {
  let bytes = 0;
  await inOrder(
    await readdir(directory, { recursive: true, withFileTypes: true }),
    async (entry) => {
      if (entry.isFile()) bytes += (await stat(join(entry.parentPath, entry.name))).size;
    },
  );
  return bytes;
}

function packagesFor(id: LocalResourceId, release: ResourceRelease, root?: string, legacy = false) {
  const runtime = resourcePackages[release.runtime];
  const oldPath = runtime.path + runtimeSuffix(id);
  const sharedPath = runtime.path + "-shared";
  const useLegacy = legacy && root && existsSync(join(root, oldPath, ".pluma-sha256.json"));
  return [
    { ...runtime, path: pythonResource(id) && !useLegacy ? sharedPath : oldPath },
    resourcePackages[release.model],
  ];
}

export function catalogDownloadBytes() {
  const packages = new Set<keyof typeof resourcePackages>();
  for (const { stable } of Object.values(catalog)) {
    packages.add(stable.runtime);
    packages.add(stable.model);
  }
  return [...packages].reduce(
    (total, key) =>
      total + resourcePackages[key].files.reduce((bytes, file) => bytes + file.bytes, 0),
    0,
  );
}

export function downloadBytes(id: LocalResourceId, release: ResourceRelease) {
  return packagesFor(id, release).reduce((total, pkg) => {
    return total + pkg.files.reduce((bytes, file) => bytes + file.bytes, 0);
  }, 0);
}

function fileSize(path: string) {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

// The size estimate is not an integrity check. Cached files still pass SHA-256
// or archive inventory verification before being used.
export function remainingDownloadBytes(
  root: string,
  id: LocalResourceId,
  release: ResourceRelease,
) {
  return packagesFor(id, release, root, true).reduce(
    (sum, pkg) =>
      sum +
      pkg.files.reduce((bytes, file) => {
        const directory = join(root, pkg.path);
        const cached = file.unpack
          ? existsSync(join(directory, file.unpack, ".pluma-sha256.json"))
          : fileSize(join(directory, file.name)) === file.bytes;
        if (cached) return bytes;
        const partial = fileSize(join(root, ".downloads", file.sha256 + ".part"));
        return bytes + file.bytes - (partial <= file.bytes ? partial : 0);
      }, 0),
    0,
  );
}

export function requiredFreeBytes(
  root: string,
  id: LocalResourceId,
  release: ResourceRelease,
  remaining = remainingDownloadBytes(root, id, release),
) {
  const files = installPaths(root, id, release);
  return (
    remaining +
    (pythonResource(id) &&
    existsSync(files.python) &&
    existsSync(join(root, ".uv-cache")) &&
    remaining === 0
      ? 256_000_000
      : release.workingBytes)
  );
}

export async function verifyInstallation(
  root: string,
  id: LocalResourceId,
  release: ResourceRelease,
  signal: AbortSignal,
  verified: ReadonlySet<string> = new Set(),
) {
  await inOrder(packagesFor(id, release, root, true), (pkg) =>
    verifyPackage(root, pkg.path, pkg.files, signal, verified),
  );
}

export async function stageInstallation(
  host: ResourceHost,
  id: LocalResourceId,
  release: ResourceRelease,
  root: string,
  signal: AbortSignal,
  progress: (
    phase: "downloading" | "installing" | "verifying" | "extracting",
    bytes: number,
    total: number,
    bytesPerSecond: number | null,
    detail?: string,
  ) => void,
  verified = new Set<string>(),
  sharedArchives?: Set<string>,
  repair = false,
  protectedPaths: ReadonlySet<string> = new Set(),
) {
  checkNativePrerequisites(host);
  const download = downloadBytes(id, release);
  const disk = await statfs(root);
  const files = installPaths(root, id, release);
  await finishEnvironmentRepair(files, false);
  if (disk.bavail * disk.bsize < requiredFreeBytes(root, id, release))
    throw new Error("Espaço em disco insuficiente para preparar este recurso.");
  let offset = 0;
  await inOrder(packagesFor(id, release, root, true), async (pkg) => {
    const base = offset;
    await installPackage(
      host.systemTar,
      root,
      pkg,
      signal,
      (bytes, speed, phase, detail) =>
        progress(phase ?? "downloading", base + bytes, download, speed, detail),
      verified,
      sharedArchives,
      protectedPaths,
    );
    offset += pkg.files.reduce((bytes, file) => bytes + file.bytes, 0);
  });
  await provisionNativeRuntime(host, id, files);
  if (pythonResource(id)) {
    progress("installing", download, download, null);
    await managedDirectory(root, files.runtime);
    const environment = join(files.runtime, ".venv");
    if (repair && existsSync(environment))
      await rename(environment, join(files.runtime, ".venv-repair-old"));
    const executable = join(files.interpreter ?? files.runtime, "python", "python.exe");
    const smi =
      Bun.which("nvidia-smi") ??
      (process.platform === "win32"
        ? join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "nvidia-smi.exe")
        : undefined);
    const gpu =
      id === "transcription" &&
      process.env.CUDA_VISIBLE_DEVICES !== "" &&
      process.env.CUDA_VISIBLE_DEVICES !== "-1" &&
      smi &&
      existsSync(smi)
        ? await runProgram(
            [
              smi,
              "--query-gpu=compute_cap,driver_version,memory.total",
              "--format=csv,noheader,nounits",
            ],
            { cwd: root, signal },
          ).then(
            (output) =>
              output.split("\n").some((line) => {
                const [capability, driver, memory] = line
                  .split(",")
                  .map((value) => Number.parseFloat(value.trim()));
                return (
                  (capability ?? 0) >= 8 &&
                  (driver ?? 0) >= 595.45 &&
                  (memory ?? 0) >= release.vramMib
                );
              }),
            () => false,
          )
        : false;
    signal.throwIfAborted();
    const project = gpu ? host.project : join(host.project, "cpu");
    const args = [
      host.uv,
      "sync",
      "--system-certs",
      "--locked",
      "--no-dev",
      "--no-config",
      "--no-python-downloads",
      "--python",
      executable,
      "--project",
      project,
      "--link-mode",
      "hardlink",
      "--no-progress",
    ];
    if (id === "transcription") args.push("--extra", "speech");
    if (id === "deidentification") args.push("--extra", "pii");
    if (id === "ocr") args.push("--extra", "ocr");
    const options = {
      cwd: files.runtime,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        SYSTEMROOT: process.env.SYSTEMROOT,
        TEMP: process.env.TEMP,
        TMP: process.env.TMP,
        UV_CACHE_DIR: join(root, ".uv-cache"),
        UV_PROJECT_ENVIRONMENT: join(files.runtime, ".venv"),
        UV_CONCURRENT_DOWNLOADS: "4",
        UV_CONCURRENT_INSTALLS: "2",
        UV_CONCURRENT_BUILDS: "1",
      },
      signal,
      onDiagnostic: (line: string) => {
        const match =
          /^\s*(Downloading|Downloaded|Building|Built)\s+([a-zA-Z0-9_.-]+)(?:\s|$)/u.exec(line);
        if (match)
          progress(
            "installing",
            download,
            download,
            null,
            (match[1] === "Downloading"
              ? "Baixando "
              : match[1] === "Downloaded"
                ? "Recebido: "
                : match[1] === "Building"
                  ? "Preparando "
                  : "Preparado: ") + match[2],
          );
      },
    };
    if (repair && existsSync(join(root, ".uv-cache"))) {
      try {
        await runProgram([...args, "--offline"], options);
      } catch {
        signal.throwIfAborted();
        const available = await statfs(root);
        if (available.bavail * available.bsize < release.workingBytes)
          throw new Error(
            "O cache não contém todas as dependências. Libere espaço antes de baixá-las novamente.",
          );
        await runProgram(args, options);
      }
    } else await runProgram(args, options);
    await pruneUvCacheIfOversized(host.uv, root, signal);
  }
  await provisionNativeRuntime(host, id, files);
  return files;
}
