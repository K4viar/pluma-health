import type { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import type { AudioStreamConfig } from "@pluma/contracts/realtime/audio-stream";
import { Context, Effect, Layer, Schema } from "effect";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, openSync, readSync as fsReadSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface AudioStreamMetadata {
  readonly streamId: AudioStreamId;
  readonly encounterId: EncounterId;
  readonly patientId: PatientId;
  readonly config: AudioStreamConfig;
}

export interface StagedAudio {
  /** A failed append must leave the committed audio unchanged and allow a retry. */
  readonly append: (pcm: Uint8Array) => Promise<void>;
  readonly read: (firstSequence?: number) => AsyncIterable<Uint8Array>;
  readonly readSync?: (firstSequence?: number) => Iterable<Uint8Array>;
  /** Discard must be safe to retry. */
  readonly discard: () => Promise<void>;
}

export class AudioStagingSink extends Context.Service<
  AudioStagingSink,
  { readonly open: (metadata: AudioStreamMetadata) => Promise<StagedAudio> }
>()("@pluma/AudioStagingSink") {}

export class AudioStagingError extends Schema.TaggedError<AudioStagingError>()(
  "AudioStagingError",
  {
    operation: Schema.Literals(["open", "append", "read", "discard"]),
    message: Schema.String,
  },
) {}

export function stagingError(operation: AudioStagingError["operation"]) {
  return new AudioStagingError({
    operation,
    message: "Falha no armazenamento temporário de áudio.",
  });
}

export function pcmFrameBytes(config: AudioStreamConfig): number {
  return (config.sampleRateHz * config.channels * 2 * config.frameDurationMs) / 1000;
}

const nonceBytes = 12;
const tagBytes = 16;

export function makeTempFileAudioStagingLayer(parentDirectory = tmpdir()) {
  return Layer.effect(
    AudioStagingSink,
    Effect.gen(function* () {
      let directory: Promise<string> | undefined;
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          const path = await directory;
          if (path) await rm(path, { recursive: true, force: true });
        }),
      );
      return {
        open: async ({ config }) => {
          const parent = await (directory ??= mkdtemp(
            join(parentDirectory, `pluma-audio-p${process.pid}-`),
          ).catch((error: unknown) => {
            directory = undefined;
            throw error;
          }));
          const path = join(parent, randomUUID());
          const key = randomBytes(32);
          const file = await open(path, "wx+", 0o600);
          const recordBytes = nonceBytes + tagBytes + pcmFrameBytes(config);
          const writeAad = Buffer.alloc(8);
          let committedBytes = 0;
          let discarded = false;
          const decryptRecord = (record: Buffer, readAad: Buffer, offset: number): Uint8Array => {
            const decipher = createDecipheriv("aes-256-gcm", key, record.subarray(0, nonceBytes));
            readAad.writeBigUInt64BE(BigInt(offset));
            decipher.setAAD(readAad);
            decipher.setAuthTag(record.subarray(nonceBytes, nonceBytes + tagBytes));
            const decrypted = decipher.update(record.subarray(nonceBytes + tagBytes));
            const tail = decipher.final();
            if (tail.length === 0) return decrypted;
            try {
              return Buffer.concat([decrypted, tail]);
            } finally {
              decrypted.fill(0);
              tail.fill(0);
            }
          };
          return {
            append: async (pcm) => {
              if (discarded || pcm.byteLength !== recordBytes - nonceBytes - tagBytes) {
                throw stagingError("append");
              }
              const record = Buffer.allocUnsafe(recordBytes);
              const nonce = randomBytes(nonceBytes);
              nonce.copy(record, 0);
              const cipher = createCipheriv("aes-256-gcm", key, nonce);
              writeAad.writeBigUInt64BE(BigInt(committedBytes));
              cipher.setAAD(writeAad);
              const encrypted = cipher.update(pcm);
              const tail = cipher.final();
              encrypted.copy(record, nonceBytes + tagBytes);
              if (tail.length > 0) tail.copy(record, nonceBytes + tagBytes + encrypted.length);
              cipher.getAuthTag().copy(record, nonceBytes);
              try {
                let written = 0;
                while (written < recordBytes) {
                  // eslint-disable-next-line no-await-in-loop -- Each partial write determines the next authenticated record offset.
                  const { bytesWritten } = await file.write(
                    record,
                    written,
                    recordBytes - written,
                    committedBytes + written,
                  );
                  if (bytesWritten === 0) throw stagingError("append");
                  written += bytesWritten;
                }
                committedBytes += recordBytes;
              } finally {
                record.fill(0);
              }
            },
            read: async function* (firstSequence = 0) {
              if (discarded || !Number.isSafeInteger(firstSequence) || firstSequence < 0) {
                throw stagingError("read");
              }
              const length = committedBytes;
              const record = Buffer.alloc(recordBytes);
              const readAad = Buffer.alloc(8);
              try {
                for (
                  let offset = firstSequence * recordBytes;
                  offset < length;
                  offset += recordBytes
                ) {
                  let filled = 0;
                  while (filled < recordBytes) {
                    // eslint-disable-next-line no-await-in-loop -- Each partial read advances the same bounded authenticated record buffer.
                    const { bytesRead } = await file.read(
                      record,
                      filled,
                      recordBytes - filled,
                      offset + filled,
                    );
                    if (bytesRead === 0) throw stagingError("read");
                    filled += bytesRead;
                  }
                  yield decryptRecord(record, readAad, offset);
                }
              } finally {
                record.fill(0);
                readAad.fill(0);
              }
            },
            readSync: (firstSequence = 0): Iterable<Uint8Array> => ({
              [Symbol.iterator]: function* () {
                if (discarded || !Number.isSafeInteger(firstSequence) || firstSequence < 0) {
                  throw stagingError("read");
                }
                const length = committedBytes;
                const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
                const record = Buffer.alloc(recordBytes);
                const readAad = Buffer.alloc(8);
                try {
                  for (
                    let offset = firstSequence * recordBytes;
                    offset < length;
                    offset += recordBytes
                  ) {
                    let filled = 0;
                    while (filled < recordBytes) {
                      const bytesRead = fsReadSync(
                        fd,
                        record,
                        filled,
                        recordBytes - filled,
                        offset + filled,
                      );
                      if (bytesRead === 0) throw stagingError("read");
                      filled += bytesRead;
                    }
                    yield decryptRecord(record, readAad, offset);
                  }
                } finally {
                  record.fill(0);
                  readAad.fill(0);
                  closeSync(fd);
                }
              },
            }),
            discard: async () => {
              discarded = true;
              key.fill(0);
              await file.close();
              await rm(path, { force: true });
            },
          } satisfies StagedAudio;
        },
      };
    }),
  );
}

export const TempFileAudioStagingLive = makeTempFileAudioStagingLayer();
