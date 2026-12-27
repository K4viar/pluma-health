import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { ArchiveAudioFormat } from "@pluma/contracts/patient-document";
import opus from "@audio/encode-opus";
import flac from "@audio/encode-flac";
import { pcmWave } from "./local-transcription";

const maxArchivePcmBytes = 120 * 60 * 32000;
const yieldEveryChunks = 16;

// The encoder emits one Ogg page per 20 ms packet. Coalesce complete pages
// into approximately one-second pages to avoid ~11 kbps of container overhead.
const oggCrcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  return crc >>> 0;
});

function oggCrc(page: Uint8Array, start = 0, end = page.length, zeroChecksum = false) {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = zeroChecksum && i >= start + 22 && i < start + 26 ? 0 : page[i]!;
    crc = ((crc << 8) ^ oggCrcTable[((crc >>> 24) ^ byte) & 255]!) >>> 0;
  }
  return crc;
}

class OggPageCompactor {
  private readonly output: Buffer[] = [];
  private pending: Buffer = Buffer.alloc(0);
  private sequence = 0;
  private inputSequence = 0;
  private serial: number | undefined;
  private segments: number[] = [];
  private packetScratch: Buffer = Buffer.alloc(16 * 1024);
  private packetCount = 0;
  private packetBytes = 0;
  private granule = 0n;
  private flags = 0;
  private ended = false;

  private appendPacket(source: Buffer, start: number, end: number): void {
    const length = end - start;
    const required = this.packetBytes + length;
    if (required > this.packetScratch.length) {
      let nextSize = this.packetScratch.length;
      while (nextSize < required) nextSize *= 2;
      const grown = Buffer.allocUnsafe(nextSize);
      this.packetScratch.copy(grown, 0, 0, this.packetBytes);
      this.packetScratch.fill(0);
      this.packetScratch = grown;
    }
    source.copy(this.packetScratch, this.packetBytes, start, end);
    this.packetBytes = required;
    this.packetCount += 1;
  }

  private flush(): void {
    if (!this.segments.length) return;
    const page = Buffer.allocUnsafe(27 + this.segments.length + this.packetBytes);
    page.write("OggS", 0, "ascii");
    page[4] = 0;
    page[5] = this.flags;
    page.writeBigUInt64LE(this.granule, 6);
    page.writeUInt32LE(this.serial!, 14);
    page.writeUInt32LE(this.sequence++, 18);
    page.writeUInt32LE(0, 22);
    page[26] = this.segments.length;
    page.set(this.segments, 27);
    this.packetScratch.copy(page, 27 + this.segments.length, 0, this.packetBytes);
    page.writeUInt32LE(oggCrc(page), 22);
    this.output.push(page);
    this.packetScratch.fill(0, 0, this.packetBytes);
    this.segments.length = 0;
    this.packetCount = 0;
    this.packetBytes = 0;
    this.flags = 0;
  }

  push(chunk: Uint8Array): void {
    if (!chunk.byteLength) return;
    const hadPending = this.pending.length > 0;
    const combined = hadPending
      ? Buffer.concat([this.pending, chunk])
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (hadPending) {
      this.pending.fill(0);
      this.pending = Buffer.alloc(0);
    }
    let offset = 0;
    try {
      while (offset < combined.length) {
        if (this.ended) throw new Error("Invalid Ogg page");
        if (offset + 27 > combined.length) break;
        if (
          combined[offset] !== 0x4f ||
          combined[offset + 1] !== 0x67 ||
          combined[offset + 2] !== 0x67 ||
          combined[offset + 3] !== 0x53 ||
          combined[offset + 4] !== 0 ||
          (combined[offset + 5]! & 1) !== 0
        )
          throw new Error("Invalid Ogg page");
        const count = combined[offset + 26]!;
        if (!count) throw new Error("Invalid Ogg packet");
        if (offset + 27 + count > combined.length) break;
        let payloadLength = 0;
        for (let i = 0; i < count; i++) payloadLength += combined[offset + 27 + i]!;
        const end = offset + 27 + count + payloadLength;
        if (end > combined.length) break;
        if (combined[offset + 27 + count - 1] === 255) throw new Error("Invalid Ogg packet");
        if (combined.readUInt32LE(offset + 18) !== this.inputSequence)
          throw new Error("Invalid Ogg sequence");
        const pageSerial = combined.readUInt32LE(offset + 14);
        this.serial ??= pageSerial;
        if (pageSerial !== this.serial) throw new Error("Invalid Ogg serial");
        const originalCrc = combined.readUInt32LE(offset + 22);
        if (oggCrc(combined, offset, end, true) !== originalCrc)
          throw new Error("Invalid Ogg checksum");
        const pageFlags = combined[offset + 5]!;
        if (this.inputSequence < 2 || this.segments.length + count > 255 || this.packetCount >= 50)
          this.flush();
        for (let i = 0; i < count; i++) this.segments.push(combined[offset + 27 + i]!);
        this.appendPacket(combined, offset + 27 + count, end);
        this.granule = combined.readBigUInt64LE(offset + 6);
        this.flags |= pageFlags;
        this.ended = (pageFlags & 4) !== 0;
        if (this.inputSequence < 2 || this.ended) this.flush();
        offset = end;
        this.inputSequence++;
      }
      if (offset < combined.length) {
        this.pending = Buffer.from(combined.subarray(offset));
      }
    } finally {
      if (hadPending) combined.fill(0);
    }
  }

  finish(): Buffer {
    if (this.pending.length > 0) throw new Error("Invalid Ogg page");
    if (!this.ended) throw new Error("Incomplete Ogg stream");
    const result = Buffer.concat(this.output);
    for (const page of this.output) page.fill(0);
    this.output.length = 0;
    return result;
  }

  dispose(): void {
    this.pending.fill(0);
    this.pending = Buffer.alloc(0);
    this.packetScratch.fill(0);
    this.packetCount = 0;
    this.segments.length = 0;
    this.packetBytes = 0;
    for (const page of this.output) page.fill(0);
    this.output.length = 0;
  }
}

export interface EncodeArchivedAudioOptions {
  readonly totalPcmBytes?: number;
}

function isAsyncIterable(
  value: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
): value is AsyncIterable<Uint8Array> {
  return Symbol.asyncIterator in value;
}

function assertValidTotalPcmBytes(total: number): void {
  if (!Number.isSafeInteger(total) || total <= 0 || total > maxArchivePcmBytes || total % 2 !== 0) {
    throw new Error("Invalid PCM archive");
  }
}

function validateAndCount(chunks: readonly Uint8Array[]): number {
  let total = 0;
  for (const chunk of chunks) {
    if (chunk.byteLength % 2 !== 0) throw new Error("Invalid PCM archive");
    total += chunk.byteLength;
    if (total > maxArchivePcmBytes) throw new Error("Invalid PCM archive");
  }
  assertValidTotalPcmBytes(total);
  return total;
}

export async function encodeArchivedAudio(
  chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>,
  format: ArchiveAudioFormat,
  signal?: AbortSignal,
  options?: EncodeArchivedAudioOptions,
) {
  const expectedPcmBytes = options?.totalPcmBytes;
  if (expectedPcmBytes !== undefined) assertValidTotalPcmBytes(expectedPcmBytes);
  const pcmHash = createHash("sha256");
  let pcmBytes = 0;
  let bytes: Buffer;

  if (format === "pcm") {
    let wave: Uint8Array;
    if (expectedPcmBytes !== undefined && !isAsyncIterable(chunks)) {
      let actual = 0;
      function* validated(source: Iterable<Uint8Array>): Iterable<Uint8Array> {
        for (const chunk of source) {
          signal?.throwIfAborted();
          if (chunk.byteLength % 2 !== 0 || actual + chunk.byteLength > expectedPcmBytes!) {
            throw new Error("Invalid PCM archive");
          }
          actual += chunk.byteLength;
          yield chunk;
        }
        if (actual !== expectedPcmBytes!) throw new Error("Invalid PCM archive");
      }
      wave = pcmWave(validated(chunks), expectedPcmBytes);
      pcmBytes = expectedPcmBytes;
    } else if (expectedPcmBytes !== undefined && isAsyncIterable(chunks)) {
      const header = pcmWave([], expectedPcmBytes);
      const output = new Uint8Array(44 + expectedPcmBytes);
      output.set(header.subarray(0, 44), 0);
      let actual = 0;
      try {
        for await (const chunk of chunks) {
          signal?.throwIfAborted();
          if (chunk.byteLength % 2 !== 0 || actual + chunk.byteLength > expectedPcmBytes) {
            throw new Error("Invalid PCM archive");
          }
          output.set(chunk, 44 + actual);
          actual += chunk.byteLength;
        }
        if (actual !== expectedPcmBytes) throw new Error("Invalid PCM archive");
      } catch (error) {
        output.fill(0);
        throw error;
      }
      wave = output;
      pcmBytes = expectedPcmBytes;
    } else {
      const buffered: Uint8Array[] = [];
      if (isAsyncIterable(chunks)) {
        for await (const chunk of chunks) buffered.push(Uint8Array.from(chunk));
      } else if (Array.isArray(chunks)) {
        for (const chunk of chunks as readonly Uint8Array[]) buffered.push(chunk);
      } else {
        for (const chunk of chunks) buffered.push(Uint8Array.from(chunk));
      }
      signal?.throwIfAborted();
      try {
        pcmBytes = validateAndCount(buffered);
        if (expectedPcmBytes !== undefined && pcmBytes !== expectedPcmBytes) {
          throw new Error("Invalid PCM archive");
        }
        wave = pcmWave(buffered, pcmBytes);
      } finally {
        if (!Array.isArray(chunks)) {
          for (const chunk of buffered) chunk.fill(0);
        }
      }
    }
    pcmHash.update(wave.subarray(44));
    // Wrap the freshly built WAV ArrayBuffer without allocating a second copy;
    // the caller zeroes `bytes` in `finally`, wiping the underlying buffer.
    bytes = Buffer.from(wave.buffer, wave.byteOffset, wave.byteLength);
  } else {
    let flacSource: Iterable<Uint8Array> | AsyncIterable<Uint8Array> = chunks;
    let flacFrames = expectedPcmBytes !== undefined ? expectedPcmBytes / 2 : 0;
    const ownedFlacBuffers: Uint8Array[] = [];
    if (format === "flac" && expectedPcmBytes === undefined) {
      const buffered: Uint8Array[] = [];
      if (isAsyncIterable(chunks)) {
        for await (const chunk of chunks) {
          const copy = Uint8Array.from(chunk);
          buffered.push(copy);
          ownedFlacBuffers.push(copy);
        }
      } else if (Array.isArray(chunks)) {
        for (const chunk of chunks as readonly Uint8Array[]) buffered.push(chunk);
      } else {
        for (const chunk of chunks) {
          const copy = Uint8Array.from(chunk);
          buffered.push(copy);
          ownedFlacBuffers.push(copy);
        }
      }
      flacFrames = validateAndCount(buffered) / 2;
      flacSource = buffered;
    }
    const isOpus = format.startsWith("opus");
    const encoder = isOpus
      ? await opus({
          sampleRate: 16000,
          channels: 1,
          bitrate: Number(format.slice(5)),
          application: "voip",
          complexity: 6,
        })
      : await flac({
          sampleRate: 16000,
          channels: 1,
          bitDepth: 16,
          compression: 6,
          frames: flacFrames,
        });
    const compactor = isOpus ? new OggPageCompactor() : undefined;
    const parts: Uint8Array[] = [];
    let pcm: Float32Array | undefined;
    let chunkIndex = 0;
    const processChunk = async (chunk: Uint8Array) => {
      signal?.throwIfAborted();
      if (chunk.byteLength % 2 !== 0 || pcmBytes + chunk.byteLength > maxArchivePcmBytes) {
        throw new Error("Invalid PCM archive");
      }
      pcmBytes += chunk.byteLength;
      pcmHash.update(chunk);
      const sampleCount = chunk.byteLength / 2;
      if (!pcm || pcm.length !== sampleCount) {
        pcm?.fill(0);
        pcm = new Float32Array(sampleCount);
      }
      const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      for (let i = 0; i < sampleCount; i++) pcm[i] = view.getInt16(i * 2, true) / 32768;
      const encoded = encoder.encode([pcm]);
      if (compactor) {
        try {
          compactor.push(encoded);
        } finally {
          encoded.fill(0);
        }
      } else {
        parts.push(encoded);
      }
      chunkIndex += 1;
      if (chunkIndex % yieldEveryChunks === 0) {
        await setImmediate();
      }
    };
    try {
      const source = isOpus ? chunks : flacSource;
      if (isAsyncIterable(source)) {
        for await (const chunk of source) {
          await processChunk(chunk);
        }
      } else {
        for (const chunk of source) {
          // eslint-disable-next-line no-await-in-loop -- Yield periodically between ordered encoder frames to keep the runtime responsive.
          await processChunk(chunk);
        }
      }
      assertValidTotalPcmBytes(pcmBytes);
      if (expectedPcmBytes !== undefined && pcmBytes !== expectedPcmBytes) {
        throw new Error("Invalid PCM archive");
      }
      const flushed = encoder.flush();
      if (compactor) {
        try {
          compactor.push(flushed);
        } finally {
          flushed.fill(0);
        }
        bytes = compactor.finish();
      } else {
        parts.push(flushed);
        bytes = Buffer.concat(parts);
      }
      if ("head" in encoder && typeof encoder.head === "function") {
        const header = encoder.head();
        if (header) bytes.set(header, 0);
      }
    } finally {
      pcm?.fill(0);
      compactor?.dispose();
      encoder.free();
      for (const part of parts) part.fill(0);
      for (const buffer of ownedFlacBuffers) buffer.fill(0);
    }
  }
  const mimeType = format === "pcm" ? "audio/wav" : format === "flac" ? "audio/flac" : "audio/ogg";
  const extension = format === "pcm" ? "wav" : format === "flac" ? "flac" : "opus";
  return {
    bytes,
    mimeType,
    extension,
    pcmBytes,
    pcmSha256: pcmHash.digest("base64url"),
    archiveSha256: createHash("sha256").update(bytes).digest("base64url"),
  };
}
