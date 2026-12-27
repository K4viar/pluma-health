import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, newKey, seal, open, parseEnvelope } from "@pluma/vault-crypto";
import { newId } from "@pluma/shared/ids";
import { AppError } from "@pluma/shared/errors";
import { nativeRestoreUploadMaxBytes } from "@pluma/contracts/vault-jobs";
const chunkBytes = 65536;
interface Upload {
  readonly id: string;
  readonly ownerId: string;
  readonly path: string;
  readonly key: Buffer;
  readonly expiresAt: number;
  chunks: number;
  bytes: number;
  sha256: string;
  cancel: (() => void) | null;
}
export class EncryptedRestoreUploads {
  readonly directory = mkdtempSync(join(tmpdir(), `pluma-restore-input-p${process.pid}-`));
  private readonly uploads = new Map<string, Upload>();
  private closed = false;
  epoch = 0;
  private remove(upload: Upload): void {
    upload.cancel?.();
    upload.key.fill(0);
    this.uploads.delete(upload.id);
    rmSync(upload.path, { recursive: true, force: true });
  }
  clear(): void {
    this.epoch++;
    for (const upload of this.uploads.values()) this.remove(upload);
  }
  close(): void {
    this.closed = true;
    this.clear();
    rmSync(this.directory, { recursive: true, force: true });
  }
  async receive(ownerId: string, body: ReadableStream<Uint8Array> | null) {
    for (const upload of this.uploads.values())
      if (upload.expiresAt <= Date.now()) this.remove(upload);
    if (this.closed || !body) throw new AppError("Arquivo indisponível.", 400);
    if (this.uploads.size >= 4)
      throw new AppError(
        "Há muitos arquivos pendentes. Conclua ou descarte a prévia anterior.",
        429,
      );
    const id = newId(),
      path = join(this.directory, id),
      epoch = this.epoch;
    mkdirSync(path, { mode: 0o700 });
    const reader = body.getReader();
    const upload: Upload = {
      id,
      ownerId,
      path,
      key: newKey(),
      expiresAt: Date.now() + 30 * 60000,
      chunks: 0,
      bytes: 0,
      sha256: "",
      cancel: () => {
        void reader.cancel().catch(() => undefined);
      },
    };
    this.uploads.set(id, upload);
    const buffer = Buffer.alloc(chunkBytes),
      hash = createHash("sha256"),
      nonces = new Set<string>();
    let used = 0;
    const persist = () => {
      const index = upload.chunks++;
      const envelope = seal(upload.key, buffer.subarray(0, used), {
        purpose: "restore-upload/v1",
        uploadId: id,
        index,
      });
      if (nonces.has(envelope.nonce)) throw new AppError("Arquivo recusado.", 400);
      nonces.add(envelope.nonce);
      writeFileSync(join(path, String(index) + ".enc"), canonicalBytes(envelope), {
        flag: "wx",
        mode: 0o600,
      });
      used = 0;
    };
    try {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Bound memory and preserve stream chunk order.
        const next = await reader.read();
        if (
          this.closed ||
          epoch !== this.epoch ||
          this.uploads.get(id) !== upload ||
          upload.expiresAt <= Date.now()
        )
          throw new AppError("Envio de arquivo cancelado.", 409);
        if (next.done) break;
        const value = next.value;
        upload.bytes += value.byteLength;
        if (upload.bytes > nativeRestoreUploadMaxBytes)
          throw new AppError(
            "Envie até 64 MiB ou use o caminho local no computador servidor.",
            413,
          );
        hash.update(value);
        let offset = 0;
        while (offset < value.byteLength) {
          const count = Math.min(chunkBytes - used, value.byteLength - offset);
          buffer.set(value.subarray(offset, offset + count), used);
          used += count;
          offset += count;
          if (used === chunkBytes) persist();
        }
      }
      if (!upload.bytes) throw new AppError("Arquivo vazio.", 400);
      if (used) persist();
      upload.sha256 = hash.digest("hex");
      upload.cancel = null;
      return { uploadId: id, sizeBytes: upload.bytes, sha256: upload.sha256 };
    } catch (error) {
      this.remove(upload);
      throw error;
    } finally {
      buffer.fill(0);
      reader.releaseLock();
    }
  }
  read(ownerId: string, id: string): { bytes: Buffer; sha256: string } {
    const upload = this.uploads.get(id);
    if (
      !upload ||
      upload.ownerId !== ownerId ||
      upload.cancel ||
      upload.expiresAt <= Date.now() ||
      this.closed
    )
      throw new AppError("Arquivo expirado ou indisponível.", 409);
    const output = Buffer.alloc(upload.bytes),
      hash = createHash("sha256");
    let offset = 0,
      complete = false;
    try {
      for (let index = 0; index < upload.chunks; index++) {
        const encoded: unknown = JSON.parse(
          readFileSync(join(upload.path, String(index) + ".enc"), "utf8"),
        );
        const bytes = open(upload.key, parseEnvelope(encoded), {
          purpose: "restore-upload/v1",
          uploadId: id,
          index,
        });
        try {
          if (bytes.length !== Math.min(chunkBytes, upload.bytes - offset))
            throw new AppError("Arquivo inválido.", 400);
          output.set(bytes, offset);
          offset += bytes.length;
          hash.update(bytes);
        } finally {
          bytes.fill(0);
        }
      }
      if (offset !== upload.bytes || hash.digest("hex") !== upload.sha256)
        throw new AppError("Arquivo inválido.", 400);
      complete = true;
      return { bytes: output, sha256: upload.sha256 };
    } finally {
      if (!complete) output.fill(0);
    }
  }
  release(ownerId: string, id: string): void {
    const upload = this.uploads.get(id);
    if (upload && upload.ownerId === ownerId) this.remove(upload);
  }

  discard(ownerId: string): void {
    for (const upload of this.uploads.values()) if (upload.ownerId === ownerId) this.remove(upload);
  }
}
