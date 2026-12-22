import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { ArchiveAudioFormat } from "@pluma/contracts/patient-document";
import opus from "@audio/encode-opus";
import flac from "@audio/encode-flac";
import { pcmWave } from "./local-transcription";

// The encoder emits one Ogg page per 20 ms packet. Coalesce complete pages
// into approximately one-second pages to avoid ~11 kbps of container overhead.
const oggCrcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  return crc >>> 0;
});
function oggCrc(page: Buffer) {
  let crc = 0;
  for (const byte of page) crc = ((crc << 8) ^ oggCrcTable[((crc >>> 24) ^ byte) & 255]!) >>> 0;
  return crc;
}
function compactOggPages(source: Buffer): Buffer {
  const output: Buffer[] = [];
  let offset = 0,
    sequence = 0,
    serial: number | undefined;
  let segments: number[] = [],
    packets: Buffer[] = [],
    granule = 0n,
    flags = 0;
  const flush = () => {
    if (!segments.length) return;
    const page = Buffer.alloc(
      27 + segments.length + packets.reduce((sum, packet) => sum + packet.length, 0),
    );
    page.write("OggS", 0, "ascii");
    page[5] = flags;
    page.writeBigUInt64LE(granule, 6);
    page.writeUInt32LE(serial!, 14);
    page.writeUInt32LE(sequence++, 18);
    page[26] = segments.length;
    page.set(segments, 27);
    let position = 27 + segments.length;
    for (const packet of packets) {
      packet.copy(page, position);
      position += packet.length;
    }
    page.writeUInt32LE(oggCrc(page), 22);
    output.push(page);
    segments = [];
    packets = [];
    flags = 0;
  };
  let inputSequence = 0,
    ended = false;
  while (offset < source.length) {
    if (
      ended ||
      offset + 27 > source.length ||
      source.toString("ascii", offset, offset + 4) !== "OggS" ||
      source[offset + 4] !== 0 ||
      (source[offset + 5]! & 1) !== 0
    )
      throw new Error("Invalid Ogg page");
    const count = source[offset + 26]!;
    const lacing = [...source.subarray(offset + 27, offset + 27 + count)];
    if (!count || lacing.length !== count || lacing.at(-1) === 255)
      throw new Error("Invalid Ogg packet");
    const end = offset + 27 + count + lacing.reduce((sum, byte) => sum + byte, 0);
    if (end > source.length || source.readUInt32LE(offset + 18) !== inputSequence)
      throw new Error("Invalid Ogg sequence");
    serial ??= source.readUInt32LE(offset + 14);
    if (source.readUInt32LE(offset + 14) !== serial) throw new Error("Invalid Ogg serial");
    const page = source.subarray(offset, end);
    const originalCrc = page.readUInt32LE(22);
    page.writeUInt32LE(0, 22);
    const valid = oggCrc(page) === originalCrc;
    page.writeUInt32LE(originalCrc, 22);
    if (!valid) throw new Error("Invalid Ogg checksum");
    const pageFlags = source[offset + 5]!;
    if (inputSequence < 2 || segments.length + count > 255 || packets.length >= 50) flush();
    segments.push(...lacing);
    packets.push(source.subarray(offset + 27 + count, end));
    granule = source.readBigUInt64LE(offset + 6);
    flags |= pageFlags;
    ended = (pageFlags & 4) !== 0;
    if (inputSequence < 2 || ended) flush();
    offset = end;
    inputSequence++;
  }
  if (!ended) throw new Error("Incomplete Ogg stream");
  return Buffer.concat(output);
}

export async function encodeArchivedAudio(
  chunks: readonly Uint8Array[],
  format: ArchiveAudioFormat,
  signal?: AbortSignal,
) {
  const pcmBytes = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  if (!pcmBytes || pcmBytes > 120 * 60 * 32000 || chunks.some((chunk) => chunk.byteLength % 2))
    throw new Error("Invalid PCM archive");
  const pcmHash = createHash("sha256");
  for (const chunk of chunks) pcmHash.update(chunk);
  let bytes: Buffer;
  if (format === "pcm") {
    const wave = pcmWave(chunks, pcmBytes);
    // Wrap the freshly built WAV ArrayBuffer without allocating a second copy;
    // the caller zeroes `bytes` in `finally`, wiping the underlying buffer.
    bytes = Buffer.from(wave.buffer, wave.byteOffset, wave.byteLength);
  } else {
    const encoder =
      format === "flac"
        ? await flac({
            sampleRate: 16000,
            channels: 1,
            bitDepth: 16,
            compression: 6,
            frames: pcmBytes / 2,
          })
        : await opus({
            sampleRate: 16000,
            channels: 1,
            bitrate: Number(format.slice(5)),
            application: "voip",
            complexity: 6,
          });
    const parts: Uint8Array[] = [];
    try {
      for (const chunk of chunks) {
        signal?.throwIfAborted();
        const pcm = new Float32Array(chunk.byteLength / 2);
        const view = new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength);
        try {
          for (let i = 0; i < pcm.length; i++) pcm[i] = view.getInt16(i * 2, true) / 32768;
          parts.push(encoder.encode([pcm]));
        } finally {
          pcm.fill(0);
        }
        // eslint-disable-next-line no-await-in-loop -- Yield between ordered encoder frames to keep the runtime responsive.
        await setImmediate();
      }
      parts.push(encoder.flush());
      bytes = Buffer.concat(parts);
      if (format.startsWith("opus")) {
        const unpacked = bytes;
        try {
          bytes = compactOggPages(unpacked);
        } finally {
          unpacked.fill(0);
        }
      }
      if ("head" in encoder && typeof encoder.head === "function") {
        const header = encoder.head();
        if (header) bytes.set(header, 0);
      }
    } finally {
      encoder.free();
      parts.forEach((part) => part.fill(0));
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
