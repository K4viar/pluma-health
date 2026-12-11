import type { ObserveLocalProcess } from "../local-ai-backends";
import { existsSync, statSync } from "node:fs";
import { copyFile, mkdir, readdir, realpath, stat, statfs } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { LocalResourceId } from "@medsuite/contracts/ai/local-resources";
import { resourcePackages, type ResourceRelease } from "./catalog";
import {
  inOrder,
  installPackage,
  inventoryDigest,
  readReceipt,
  runProgram,
  sha256,
} from "./artifacts";

export interface ResourceFiles {
  root: string;
  runtime: string;
  model: string;
  python: string;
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

const vcRuntimeNames = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll"] as const;

function checkNativePrerequisites(host: ResourceHost) {
  if (
    process.platform === "win32" &&
    !vcRuntimeNames.every((name) => existsSync(join(host.vcRuntime, name)))
  )
    throw new Error(
      "O pacote do Pluma Health não contém o runtime Microsoft Visual C++ x64. Reinstale o aplicativo com o instalador atualizado.",
    );
}

export async function provisionNativeRuntime(
  host: ResourceHost,
  id: LocalResourceId,
  files: ResourceFiles,
) {
  if (process.platform !== "win32") return;
  checkNativePrerequisites(host);
  const targets =
    id === "scores"
      ? [files.runtime]
      : id === "assistant"
        ? [join(files.runtime, "engine"), join(files.runtime, "control", "python")]
        : [
            join(files.runtime, "python"),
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
    python:
      process.platform === "win32"
        ? join(runtime, ".venv", "Scripts", "python.exe")
        : join(runtime, ".venv", "bin", "python"),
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
    const receipt = await readReceipt(unpacked, file);
    await inOrder(Object.entries(receipt), async ([entry, hash]) => {
      signal.throwIfAborted();
      if (isAbsolute(entry) || entry.startsWith(".."))
        throw new Error("O inventário do pacote contém um caminho inesperado.");
      if ((await inventoryDigest(unpacked, join(unpacked, entry), signal)) !== hash)
        throw new Error("A integridade do pacote " + file.name + " mudou. Reinstale o recurso.");
    });
  });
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

function packagesFor(id: LocalResourceId, release: ResourceRelease) {
  const runtime = resourcePackages[release.runtime];
  return [{ ...runtime, path: runtime.path + runtimeSuffix(id) }, resourcePackages[release.model]];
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
  return packagesFor(id, release).reduce(
    (sum, pkg) =>
      sum +
      pkg.files.reduce((bytes, file) => {
        const directory = join(root, pkg.path);
        const cached = file.unpack
          ? existsSync(join(directory, file.unpack, ".medsuite-sha256.json"))
          : fileSize(join(directory, file.name)) === file.bytes;
        if (cached) return bytes;
        const partial = fileSize(join(root, ".downloads", file.sha256 + ".part"));
        return bytes + file.bytes - (partial <= file.bytes ? partial : 0);
      }, 0),
    0,
  );
}

export async function verifyInstallation(
  root: string,
  id: LocalResourceId,
  release: ResourceRelease,
  signal: AbortSignal,
  verified: ReadonlySet<string> = new Set(),
) {
  await inOrder(packagesFor(id, release), (pkg) =>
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
  ) => void,
  verified = new Set<string>(),
  sharedArchives?: Set<string>,
) {
  checkNativePrerequisites(host);
  const download = downloadBytes(id, release);
  const disk = await statfs(root);
  if (disk.bavail * disk.bsize < remainingDownloadBytes(root, id, release) + release.workingBytes)
    throw new Error("Espaço em disco insuficiente para preparar este recurso.");
  const files = installPaths(root, id, release);
  let offset = 0;
  await inOrder(packagesFor(id, release), async (pkg) => {
    const base = offset;
    await installPackage(
      host.systemTar,
      root,
      pkg,
      signal,
      (bytes, speed, phase) => progress(phase ?? "downloading", base + bytes, download, speed),
      verified,
      sharedArchives,
    );
    offset += pkg.files.reduce((bytes, file) => bytes + file.bytes, 0);
  });
  await provisionNativeRuntime(host, id, files);
  if (id === "transcription" || id === "ocr" || id === "deidentification") {
    progress("installing", download, download, null);
    const executable =
      process.platform === "win32"
        ? join(files.runtime, "python", "python.exe")
        : join(files.runtime, "python", "bin", "python3.13");
    const smi =
      Bun.which("nvidia-smi") ??
      (process.platform === "win32"
        ? join(process.env.SYSTEMROOT ?? "C:\\Windows", "System32", "nvidia-smi.exe")
        : undefined);
    const gpu =
      id === "transcription" &&
      process.env.CUDA_VISIBLE_DEVICES !== "" &&
      process.env.CUDA_VISIBLE_DEVICES !== "-1" &&
      process.platform !== "darwin" &&
      smi &&
      existsSync(smi)
        ? await runProgram([smi, "-L"], { cwd: root, signal }).then(
            (output) => /GPU \d+:/u.test(output),
            () => false,
          )
        : false;
    signal.throwIfAborted();
    const project =
      process.platform === "darwin" && process.arch === "x64"
        ? join(host.project, "ocr")
        : gpu
          ? host.project
          : join(host.project, "cpu");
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
      "copy",
      "--quiet",
    ];
    if (id === "transcription") args.push("--extra", "speech");
    if (id === "deidentification") args.push("--extra", "pii");
    await runProgram(args, {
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
      },
      signal,
    });
  }
  await provisionNativeRuntime(host, id, files);
  return files;
}
