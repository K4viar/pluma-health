import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getCACertificates } from "node:tls";
import { Schema } from "effect";
import type { Artifact, ResourcePackage } from "./catalog";

const receiptName = ".medsuite-sha256.json";
export type DownloadProgress = (bytes: number, bytesPerSecond: number | null) => void;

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

export async function readReceipt(directory: string, item: Artifact) {
  const receipt = receiptSchema(JSON.parse(await readFile(join(directory, receiptName), "utf8")));
  if (receipt.archiveSha256 !== item.sha256)
    throw new Error("O pacote existente diverge da versão do catálogo. Reinstale o recurso.");
  return receipt.files;
}

export function inOrder<A>(list: readonly A[], step: (item: A) => Promise<void>) {
  return list.reduce((prior, item) => prior.then(() => step(item)), Promise.resolve());
}

export async function sha256(file: string) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

async function receive(
  root: string,
  item: Artifact,
  signal: AbortSignal,
  progress: DownloadProgress,
) {
  const part = join(root, ".downloads", item.sha256 + ".part");
  await mkdir(join(root, ".downloads"), { recursive: true });
  const existing = existsSync(part) ? (await stat(part)).size : 0;
  const offset = existing <= item.bytes ? existing : 0;
  progress(offset, null);
  if (offset < item.bytes) {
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
      throw error;
    });
    if ((response.status !== 200 && response.status !== 206) || !response.body)
      throw new Error("O download foi interrompido. Tente novamente para retomá-lo.");
    const start = response.status === 206 ? offset : 0;
    if (
      response.status === 206 &&
      !response.headers.get("content-range")?.startsWith("bytes " + String(start) + "-")
    ) {
      await response.body.cancel();
      throw new Error("O servidor devolveu um trecho inválido do download.");
    }
    let received = start;
    let sampledBytes = start;
    let sampledAt = performance.now();
    progress(start, null);
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.byteLength;
        const now = performance.now();
        const elapsed = now - sampledAt;
        if (elapsed >= 250 && received <= item.bytes) {
          progress(received, ((received - sampledBytes) * 1000) / elapsed);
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
    });
    progress(received, null);
  }
  if ((await stat(part)).size !== item.bytes || (await sha256(part)) !== item.sha256) {
    await rm(part, { force: true });
    throw new Error("Falha na verificação SHA-256 de " + item.name + ".");
  }
  return part;
}

export async function runProgram(
  command: string[],
  options: { cwd: string; signal: AbortSignal; env?: Record<string, string | undefined> },
) {
  const child = Bun.spawn(command, {
    ...options,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [code, out, diagnostic] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0)
    throw new Error(
      diagnostic.trim().split("\n").slice(-4).join("\n").slice(-620) ||
        basename(command[0] ?? "") + " encerrou com erro.",
    );
  return out;
}

export async function inventoryDigest(directory: string, path: string) {
  const resolved = await realpath(path);
  const root = await realpath(directory);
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
  return sha256(path);
}

async function expandedFiles(directory: string, signal: AbortSignal) {
  const files: Record<string, string> = {};
  await inOrder(
    await readdir(directory, { recursive: true, withFileTypes: true }),
    async (entry) => {
      signal.throwIfAborted();
      if (entry.isDirectory()) return;
      if (entry.name.endsWith(".pyc") && basename(entry.parentPath) === "__pycache__") return;
      const path = join(entry.parentPath, entry.name);
      files[relative(directory, path)] = await inventoryDigest(directory, path);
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
) {
  const staging = part + ".unpack";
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
    await rename(staging, expanded);
    await rm(part, { force: true });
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
) {
  const directory = join(root, resource.path);
  let downloaded = 0;
  await inOrder(resource.files, async (item) => {
    signal.throwIfAborted();
    const destination = join(directory, item.name);
    const expanded = item.unpack === "." ? directory : join(directory, item.unpack ?? "");
    const receipt = join(expanded, receiptName);
    const cached = item.unpack
      ? existsSync(receipt)
      : existsSync(destination) && (await sha256(destination)) === item.sha256;
    if (cached && item.unpack) await readReceipt(expanded, item);
    if (!cached) {
      const part = await receive(root, item, signal, (bytes, speed) =>
        progress(downloaded + bytes, speed),
      );
      if (item.unpack) {
        await extractPackage(tar, root, part, expanded, item, signal);
      } else {
        await mkdir(directory, { recursive: true });
        await rename(part, destination);
      }
    }
    downloaded += item.bytes;
    progress(downloaded, null);
  });
  return directory;
}
