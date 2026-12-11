import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream, existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  lstat,
  copyFile,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getCACertificates } from "node:tls";
import { Schema } from "effect";
import type { Artifact, ResourcePackage } from "./catalog";

const receiptName = ".medsuite-sha256.json";
export type DownloadProgress = (
  bytes: number,
  bytesPerSecond: number | null,
  phase?: "downloading" | "verifying" | "extracting",
  detail?: string,
) => void;

export function resourceDownloadTls() {
  return {
    ca: [...new Set([...getCACertificates(), ...getCACertificates("system")])],
    rejectUnauthorized: true,
  };
}

const receiptSchema = Schema.decodeUnknownSync(
  Schema.Struct({
    archiveSha256: Schema.String,
    files: Schema.Record(Schema.String, Schema.String),
  }),
);

async function readReceipt(directory: string, item: Artifact) {
  const receipt = receiptSchema(JSON.parse(await readFile(join(directory, receiptName), "utf8")));
  if (receipt.archiveSha256 !== item.sha256)
    throw new Error("O pacote existente diverge da versão do catálogo. Reinstale o recurso.");
  return receipt.files;
}

export function inOrder<A>(list: readonly A[], step: (item: A) => Promise<void>) {
  return list.reduce((prior, item) => prior.then(() => step(item)), Promise.resolve());
}

// Bounded concurrency reduces metadata latency without launching thousands of
// simultaneous reads. Do not start another batch until the current one settles.
async function bounded<A>(list: readonly A[], step: (item: A) => Promise<void>) {
  let cursor = 0;
  let failed = false;
  async function worker() {
    while (!failed && cursor < list.length) {
      const item = list[cursor++]!;
      try {
        // eslint-disable-next-line no-await-in-loop -- each worker owns at most one filesystem operation
        await step(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(2, list.length) }, worker),
  );
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

export async function managedDirectory(root: string, directory: string) {
  const suffix = relative(root, directory);
  if (
    isAbsolute(suffix) ||
    suffix === ".." ||
    suffix.startsWith(".." + (process.platform === "win32" ? "\\" : "/"))
  )
    throw new Error("Pasta fora da área de recursos gerenciados.");
  let parent = directory;
  while (!existsSync(parent)) parent = dirname(parent);
  const canonicalRoot = await realpath(root);
  if (relative(join(canonicalRoot, relative(root, parent)), await realpath(parent)) !== "")
    throw new Error("Pasta de recursos redirecionada.");
  await mkdir(directory, { recursive: true });
  if (relative(join(canonicalRoot, suffix), await realpath(directory)) !== "")
    throw new Error("Pasta de recursos redirecionada.");
}

export async function sha256(file: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file, { signal })) hash.update(bytes);
  return hash.digest("hex");
}

export async function importArtifact(
  root: string,
  source: string,
  resource: ResourcePackage,
  item: Artifact,
  signal: AbortSignal,
) {
  if (!isAbsolute(source) || basename(source) !== item.name || item.unpack)
    throw new Error("Selecione o arquivo original do modelo: " + item.name);
  const info = await lstat(source);
  if (!info.isFile() || info.size !== item.bytes)
    throw new Error("O arquivo selecionado não tem o tamanho da versão compatível.");
  const directory = join(root, resource.path);
  await managedDirectory(root, directory);
  const destination = join(directory, item.name);
  if (existsSync(destination) && (await sha256(destination, signal)) === item.sha256) return;
  const staged = destination + "." + crypto.randomUUID() + ".importing";
  try {
    await copyFile(source, staged, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    signal.throwIfAborted();
    if ((await sha256(staged, signal)) !== item.sha256)
      throw new Error("O modelo selecionado não corresponde ao SHA-256 do catálogo.");
    await rename(staged, destination);
  } finally {
    await rm(staged, { force: true });
  }
}

class RetryableDownload extends Error {
  constructor(
    message: string,
    options?: ErrorOptions,
    readonly waitMs = 0,
  ) {
    super(message, options);
  }
}

async function receive(
  root: string,
  item: Artifact,
  signal: AbortSignal,
  progress: DownloadProgress,
) {
  let lastBytes = 0;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const inactivity = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heartbeat = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => inactivity.abort(new RetryableDownload("Download sem atividade.")),
        60_000,
      );
    };
    try {
      // eslint-disable-next-line no-await-in-loop -- a retry depends on the previous partial file
      return await receiveAttempt(
        root,
        item,
        AbortSignal.any([signal, inactivity.signal]),
        (bytes, speed, phase) => {
          lastBytes = bytes;
          progress(bytes, speed, phase);
        },
        heartbeat,
      );
    } catch (error) {
      clearTimeout(timer);
      signal.throwIfAborted();
      if (attempt >= 3 || (!(error instanceof RetryableDownload) && !inactivity.signal.aborted))
        throw error;
      progress(
        lastBytes,
        null,
        "downloading",
        "Conexão interrompida. Retomando automaticamente (" + String(attempt + 1) + "/3).",
      );
      // eslint-disable-next-line no-await-in-loop -- retry the same resumable file, never parallel attempts
      await delay(
        Math.max(500 * 2 ** attempt, error instanceof RetryableDownload ? error.waitMs : 0),
        undefined,
        { signal },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

async function receiveAttempt(
  root: string,
  item: Artifact,
  signal: AbortSignal,
  progress: DownloadProgress,
  heartbeat: () => void,
) {
  const part = join(root, ".downloads", item.sha256 + ".part");
  await managedDirectory(root, join(root, ".downloads"));
  const partial = existsSync(part) ? await lstat(part) : undefined;
  if (partial && (!partial.isFile() || partial.nlink !== 1))
    throw new Error("Arquivo parcial redirecionado ou compartilhado.");
  const existing = partial?.size ?? 0;
  const offset = existing <= item.bytes ? existing : 0;
  let hash = createHash("sha256");
  const disk = await statfs(root);
  if (disk.bavail * disk.bsize < item.bytes - offset)
    throw new Error("Espaço em disco insuficiente para concluir o download.");
  progress(offset, null, "downloading");
  if (offset < item.bytes) {
    if (offset) {
      progress(offset, null, "verifying");
      for await (const bytes of createReadStream(part, { signal })) hash.update(bytes);
    }
    heartbeat();
    const response = await fetch(item.url, {
      signal,
      headers: offset ? { Range: "bytes=" + String(offset) + "-" } : {},
      tls: resourceDownloadTls(),
    }).catch((error: unknown) => {
      if (
        error instanceof Error &&
        "code" in error &&
        typeof error.code === "string" &&
        /^(?:CERT_|ERR_TLS_CERT_|SELF_SIGNED_CERT_IN_CHAIN$|DEPTH_ZERO_SELF_SIGNED_CERT$|UNABLE_TO_(?:GET_ISSUER_CERT|VERIFY_LEAF_SIGNATURE))/u.test(
          error.code,
        )
      )
        throw new Error(
          "Não foi possível validar o certificado do servidor de download. Peça à equipe de TI para verificar os certificados confiáveis deste computador e tente novamente.",
          { cause: error },
        );
      signal.throwIfAborted();
      throw new RetryableDownload("Falha temporária de conexão.", { cause: error });
    });
    if ((response.status !== 200 && response.status !== 206) || !response.body) {
      await response.body?.cancel();
      if (response.status === 429 || response.status === 408 || response.status >= 500) {
        const retryAfter = response.headers.get("retry-after");
        const seconds = retryAfter === null ? 0 : Number(retryAfter);
        const wait = Number.isFinite(seconds)
          ? seconds * 1000
          : Math.max(0, Date.parse(retryAfter ?? "") - Date.now()) || 0;
        throw new RetryableDownload(
          "Servidor temporariamente indisponível: HTTP " + response.status,
          undefined,
          Math.min(60_000, Math.max(0, wait)),
        );
      }
      throw new Error("O servidor recusou o download: HTTP " + response.status);
    }
    const start = response.status === 206 ? offset : 0;
    if (
      response.status === 206 &&
      response.headers.get("content-range") !== `bytes ${start}-${item.bytes - 1}/${item.bytes}`
    ) {
      await response.body.cancel();
      throw new Error("O servidor devolveu um trecho inválido do download.");
    }
    let received = start;
    let sampledBytes = start;
    let speed = 0;
    if (!start) hash = createHash("sha256");
    let sampledAt = performance.now();
    progress(start, null, "downloading");
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        heartbeat();
        received += chunk.byteLength;
        hash.update(chunk);
        const now = performance.now();
        const elapsed = now - sampledAt;
        if (elapsed >= 250 && received <= item.bytes) {
          const sample = ((received - sampledBytes) * 1000) / elapsed;
          speed = speed ? speed * 0.7 + sample * 0.3 : sample;
          progress(received, speed, "downloading");
          sampledBytes = received;
          sampledAt = now;
        }
        callback(
          received <= item.bytes ? null : new Error("O arquivo excedeu o tamanho esperado."),
          chunk,
        );
      },
    });
    await pipeline(response.body, meter, createWriteStream(part, { flags: start ? "a" : "w" }), {
      signal,
    }).catch((error: unknown) => {
      signal.throwIfAborted();
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (
        code === "ECONNRESET" ||
        code === "ETIMEDOUT" ||
        code === "ERR_STREAM_PREMATURE_CLOSE" ||
        error instanceof TypeError
      )
        throw new RetryableDownload("Transferência interrompida.", { cause: error });
      throw error;
    });
    progress(received, null, "verifying");
  } else {
    progress(offset, null, "verifying");
    for await (const bytes of createReadStream(part, { signal })) hash.update(bytes);
  }
  const size = (await stat(part)).size;
  if (size < item.bytes)
    throw new RetryableDownload("Download incompleto. Tente novamente para retomá-lo.");
  if (size !== item.bytes || hash.digest("hex") !== item.sha256) {
    await rm(part, { force: true });
    throw new Error("Falha na verificação SHA-256 de " + item.name + ".");
  }
  return part;
}

export async function runProgram(
  command: string[],
  options: {
    cwd: string;
    signal: AbortSignal;
    env?: Record<string, string | undefined>;
    onDiagnostic?: (line: string) => void;
  },
) {
  const { onDiagnostic, ...spawnOptions } = options;
  const child = Bun.spawn(command, {
    ...spawnOptions,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  async function diagnostics() {
    const decoder = new TextDecoder();
    let tail = "";
    let line = "";
    for await (const chunk of child.stderr) {
      const decoded = decoder.decode(chunk, { stream: true });
      tail = (tail + decoded).slice(-4096);
      if (onDiagnostic) {
        const lines = (line + decoded).split(/[\r\n]+/u);
        line = (lines.pop() ?? "").slice(-1024);
        for (const item of lines) onDiagnostic(item);
      }
    }
    if (onDiagnostic && line) onDiagnostic(line);
    return tail + decoder.decode();
  }
  const [code, out, diagnostic] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    diagnostics(),
  ]);
  if (code !== 0)
    throw new Error(
      diagnostic.trim().split("\n").slice(-4).join("\n").slice(-620) ||
        basename(command[0] ?? "") + " encerrou com erro.",
    );
  return out;
}

export async function inventoryDigest(directory: string, path: string, signal?: AbortSignal) {
  const root = await realpath(directory);
  return digestInside(root, path, signal);
}

async function digestInside(root: string, path: string, signal?: AbortSignal) {
  const resolved = await realpath(path);
  const descendant = relative(root, resolved);
  if (descendant.startsWith("..") || isAbsolute(descendant))
    throw new Error("O pacote contém um link fora do diretório gerenciado.");
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) {
    const target = await readlink(path);
    if (isAbsolute(target)) throw new Error("O pacote contém um link absoluto.");
    return "symlink:" + target;
  }
  if (!metadata.isFile()) throw new Error("O pacote contém um tipo de arquivo inesperado.");
  return sha256(path, signal);
}

export async function verifyArchive(directory: string, item: Artifact, signal: AbortSignal) {
  const receipt = await readReceipt(directory, item);
  const root = await realpath(directory);
  if (!Object.keys(receipt).length) throw new Error("O inventário do pacote está vazio.");
  await bounded(Object.entries(receipt), async ([entry, hash]) => {
    signal.throwIfAborted();
    if (isAbsolute(entry) || entry.startsWith(".."))
      throw new Error("O inventário do pacote contém um caminho inesperado.");
    if ((await digestInside(root, join(directory, entry), signal)) !== hash)
      throw new Error("A integridade do pacote " + item.name + " mudou. Repare o recurso.");
  });
}

async function expandedFiles(directory: string, signal: AbortSignal) {
  const files: Record<string, string> = {};
  const root = await realpath(directory);
  await bounded(
    await readdir(directory, { recursive: true, withFileTypes: true }),
    async (entry) => {
      signal.throwIfAborted();
      if (entry.isDirectory()) return;
      if (entry.name.endsWith(".pyc") && basename(entry.parentPath) === "__pycache__") return;
      const path = join(entry.parentPath, entry.name);
      files[relative(directory, path)] = await digestInside(root, path, signal);
    },
  );
  return files;
}

async function extractPackage(
  tar: string,
  root: string,
  part: string,
  expanded: string,
  item: Artifact,
  signal: AbortSignal,
  keepArchive: boolean,
) {
  const staging = part + ".unpack";
  const previous = expanded + ".repair-old";
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  try {
    await runProgram([tar, "-xf", part, "-C", staging], { cwd: root, signal });
    const inventory = await expandedFiles(staging, signal);
    if (Object.keys(inventory).length === 0) throw new Error("O pacote está vazio.");
    await writeFile(
      join(staging, receiptName),
      JSON.stringify({ archiveSha256: item.sha256, files: inventory }),
    );
    await mkdir(dirname(expanded), { recursive: true });
    if (existsSync(expanded)) await rename(expanded, previous);
    try {
      await rename(staging, expanded);
    } catch (error) {
      if (existsSync(previous) && !existsSync(expanded)) await rename(previous, expanded);
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    if (!keepArchive) await rm(part, { force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function installPackage(
  tar: string,
  root: string,
  resource: ResourcePackage,
  signal: AbortSignal,
  progress: DownloadProgress,
  verified = new Set<string>(),
  sharedArchives?: Set<string>,
  protectedPaths: ReadonlySet<string> = new Set(),
) {
  const directory = join(root, resource.path);
  await managedDirectory(root, dirname(directory));
  let downloaded = 0;
  await inOrder(resource.files, async (item) => {
    signal.throwIfAborted();
    const destination = join(directory, item.name);
    const expanded = item.unpack === "." ? directory : join(directory, item.unpack ?? "");
    if (existsSync(directory)) await managedDirectory(root, directory);
    if (item.unpack && existsSync(expanded)) await managedDirectory(root, expanded);
    const receipt = join(expanded, receiptName);
    const previous = expanded + ".repair-old";
    if (item.unpack && existsSync(previous)) {
      await managedDirectory(root, previous);
      if (!existsSync(expanded)) await rename(previous, expanded);
      else await rm(previous, { recursive: true, force: true });
    }
    const cached = item.unpack
      ? existsSync(receipt) &&
        (await verifyArchive(expanded, item, signal).then(
          () => true,
          () => {
            signal.throwIfAborted();
            return false;
          },
        ))
      : existsSync(destination) && (await sha256(destination, signal)) === item.sha256;
    if (!cached) {
      if (item.unpack && protectedPaths.has(expanded))
        throw new Error("Desative os outros recursos que usam este Python antes de repará-lo.");
      const part = await receive(root, item, signal, (bytes, speed, phase, detail) =>
        progress(downloaded + bytes, speed, phase, detail),
      );
      if (item.unpack) {
        progress(downloaded + item.bytes, null, "extracting");
        const keepArchive = Boolean(sharedArchives && resource.path.startsWith("runtimes/python/"));
        await extractPackage(tar, root, part, expanded, item, signal, keepArchive);
        if (keepArchive) sharedArchives?.add(part);
      } else {
        await mkdir(directory, { recursive: true });
        await rename(part, destination);
      }
    }
    verified.add(item.unpack ? expanded : destination);
    downloaded += item.bytes;
    progress(downloaded, null, "verifying");
  });
  return directory;
}
