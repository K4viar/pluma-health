import { UuidString } from "@pluma/contracts/schema";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Schema } from "effect";
import { NativeCheckpointSchema } from "@pluma/contracts/vault-jobs";
import type { SignedCheckpoint } from "@pluma/vault-store";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { readVaultMeta, writeVaultMetaAtomic } from "../vault/meta-store";
import type { VaultMeta } from "../vault/meta-store";
export function fileSha256(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd),
      entry = lstatSync(path);
    if (!stat.isFile() || !entry.isFile() || stat.ino !== entry.ino || stat.dev !== entry.dev)
      throw new AppError("Arquivo inválido.", 400);
    const hash = createHash("sha256"),
      buffer = Buffer.alloc(65536);
    let count = 0;
    for (;;) {
      const length = readSync(fd, buffer, 0, buffer.length, null);
      if (!length) break;
      count += length;
      hash.update(buffer.subarray(0, length));
    }
    if (count !== stat.size || fstatSync(fd).size !== count)
      throw new AppError("O arquivo mudou durante a leitura.", 409);
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}
function syncDirectory(path: string): void {
  if (process.platform === "win32") return;
  const fd = openSync(path, constants.O_RDONLY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
const Hash = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const maximumJournalBytes = 16 * 1024;
const JournalSchema = Schema.Struct({
  version: Schema.Literal(3),
  retired: Schema.String.check(Schema.isPattern(/^\.restore-retired-[a-f0-9-]{36}\.plumavault$/u)),
  staged: Schema.String.check(Schema.isPattern(/^\.restore-next-[a-f0-9-]{36}\.plumavault$/u)),
  previousSha256: Hash,
  nextSha256: Hash,
  previousMetaSha256: Hash,
  nextMetaSha256: Hash,
  jobId: UuidString,
  previousCheckpoint: NativeCheckpointSchema,
  nextCheckpoint: NativeCheckpointSchema,
});
type Journal = typeof JournalSchema.Type;
function readJournal(path: string): Journal {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > maximumJournalBytes)
      throw new AppError("Registro de recuperação inválido.", 503);
    const bytes = Buffer.alloc(maximumJournalBytes + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (!read) break;
      count += read;
    }
    if (count !== stat.size) throw new AppError("Registro de recuperação inválido.", 503);
    return Schema.decodeUnknownSync(JournalSchema, { onExcessProperty: "error" })(
      JSON.parse(bytes.subarray(0, count).toString("utf8")),
    );
  } finally {
    closeSync(fd);
  }
}
export function finishVaultReplacement(path: string): void {
  const journalPath = path + ".restore-journal";
  if (!existsSync(journalPath)) return;
  const journal = readJournal(journalPath);
  const directory = dirname(path);
  rmSync(journalPath);
  syncDirectory(directory);
  rmSync(join(directory, journal.staged + ".meta.json"), { force: true });
  rmSync(join(directory, journal.retired + ".meta.json"), { force: true });
  rmSync(join(directory, journal.staged + ".journal"), { force: true });
  rmSync(join(directory, journal.staged), { force: true });
}

function matchFile(path: string, hash: string): boolean {
  return existsSync(path) && fileSha256(path) === hash;
}

function installMeta(metaPath: string, stagedPath: string, hash: string): void {
  if (matchFile(metaPath, hash)) return;
  if (!matchFile(stagedPath, hash)) throw new AppError("Metadados de restauração inválidos.", 503);
  const meta = readVaultMeta(stagedPath);
  if (!meta) throw new AppError("Metadados de restauração indisponíveis.", 503);
  writeVaultMetaAtomic(metaPath, meta);
}

export function recoverVaultReplacement(
  path: string,
  metaPath: string,
): {
  jobId: string;
  outcome: "published" | "rolled-back";
  checkpoint: SignedCheckpoint;
  previousMeta: VaultMeta | null;
} | null {
  const journalPath = path + ".restore-journal";
  if (!existsSync(journalPath)) return null;
  const journal = readJournal(journalPath);
  const retired = join(dirname(path), journal.retired);
  const retiredMeta = retired + ".meta.json";
  const stagedMeta = join(dirname(path), journal.staged + ".meta.json");
  if (!existsSync(path)) {
    if (!matchFile(retired, journal.previousSha256))
      throw new AppError("É necessária recuperação local do cofre.", 503);
    renameSync(retired, path);
    syncDirectory(dirname(path));
  }
  const activeHash = fileSha256(path);
  const rolledBack = activeHash === journal.previousSha256;
  if (rolledBack) installMeta(metaPath, retiredMeta, journal.previousMetaSha256);
  else {
    if (activeHash !== journal.nextSha256 && !matchFile(metaPath, journal.nextMetaSha256))
      throw new AppError("É necessária recuperação local do cofre.", 503);
    installMeta(metaPath, stagedMeta, journal.nextMetaSha256);
  }
  return {
    jobId: journal.jobId,
    outcome: rolledBack ? "rolled-back" : "published",
    checkpoint: rolledBack ? journal.previousCheckpoint : journal.nextCheckpoint,
    previousMeta: rolledBack ? null : readVaultMeta(retiredMeta),
  };
}
export function beginVaultReplacement(
  path: string,
  staged: string,
  jobId: string,
  previousCheckpoint: SignedCheckpoint,
  nextCheckpoint: SignedCheckpoint,
  metaPath: string,
  nextMeta: VaultMeta,
) {
  if (
    dirname(resolve(path)) !== dirname(resolve(staged)) ||
    !/^\.restore-next-[a-f0-9-]{36}\.plumavault$/u.test(basename(staged))
  )
    throw new AppError("Área de restauração inválida.", 400);
  const retired = join(dirname(path), ".restore-retired-" + newId() + ".plumavault"),
    journalPath = path + ".restore-journal";
  const retiredMeta = retired + ".meta.json";
  const stagedMeta = staged + ".meta.json";
  const stagedJournal = staged + ".journal";
  let journalPublished = false;
  let journal: Journal;
  try {
    const previousMeta = readVaultMeta(metaPath);
    if (!previousMeta) throw new AppError("Metadados do cofre indisponíveis.", 503);
    writeVaultMetaAtomic(retiredMeta, previousMeta, { exclusive: true });
    writeVaultMetaAtomic(stagedMeta, nextMeta, { exclusive: true });
    journal = Schema.decodeUnknownSync(JournalSchema)({
      version: 3,
      retired: basename(retired),
      staged: basename(staged),
      previousSha256: fileSha256(path),
      nextSha256: fileSha256(staged),
      previousMetaSha256: fileSha256(retiredMeta),
      nextMetaSha256: fileSha256(stagedMeta),
      jobId,
      previousCheckpoint,
      nextCheckpoint,
    });
    const encoded = Buffer.from(JSON.stringify(journal), "utf8");
    if (encoded.length > maximumJournalBytes)
      throw new AppError("Registro de recuperação inválido.", 503);
    const fd = openSync(stagedJournal, "wx", 0o600);
    try {
      writeFileSync(fd, encoded);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(stagedJournal, journalPath);
    journalPublished = true;
    syncDirectory(dirname(path));
  } finally {
    rmSync(stagedJournal, { force: true });
    if (!journalPublished) {
      rmSync(stagedMeta, { force: true });
      rmSync(retiredMeta, { force: true });
    }
  }
  const rollback = () => {
    if (matchFile(retired, journal.previousSha256)) {
      if (existsSync(path) && !matchFile(path, journal.nextSha256))
        throw new AppError("É necessária recuperação local do cofre.", 503);
      rmSync(path, { force: true });
      renameSync(retired, path);
      syncDirectory(dirname(path));
    } else if (!matchFile(path, journal.previousSha256))
      throw new AppError("É necessária recuperação local do cofre.", 503);
    installMeta(metaPath, retiredMeta, journal.previousMetaSha256);
    finishVaultReplacement(path);
  };
  try {
    renameSync(path, retired);
    syncDirectory(dirname(path));
    linkSync(staged, path);
    syncDirectory(dirname(path));
    installMeta(metaPath, stagedMeta, journal.nextMetaSha256);
  } catch (error) {
    rollback();
    throw error;
  }
  return {
    complete: () => finishVaultReplacement(path),
    rollback,
  };
}
