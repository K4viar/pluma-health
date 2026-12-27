import { AudioStreamId, EncounterId, PatientId } from "@pluma/contracts/primitives/ids";
import { AudioStagingSink, makeTempFileAudioStagingLayer } from "@pluma/realtime-sync";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeArchivedAudio } from "../src/services/audio-archive";
import { cleanupOrphanedTempDirs } from "../src/services/temp-cleanup";

const baselineDeterministicArchiveSha256 = {
  flac: "Dq8aaVFaeiwJe2wB5Fx0wl9Cj44r078sIvSWp9Iayxs",
  pcm: "3Yw-Hh_GuM3FtmQiJuzlvC5dK046IUvFske1bgYIteM",
} as const;

const baselineOpusSizes = {
  "opus-12": 6778,
  "opus-16": 9505,
  "opus-24": 13254,
  "opus-32": 17021,
  "opus-64": 36285,
} as const;

// Normalized against the original compactOggPages implementation (zeroing the
// random RFC 3533 Ogg bitstream serial emitted per @audio/encode-opus instance
// after verifying each page's CRC-32 checksum).
const baselineOpusNormalizedSha256 = {
  "opus-12": "lME5cT4mllX3QEb5CCUJKvRA0bfwTe8PndqYTucP2eQ",
  "opus-16": "HvXRzYb9rZHFBdTvolqxW425YDb22lcG84nJkBNh4HY",
  "opus-24": "43e9SIiBoN7z--TyMr9HnmH7QORcU27dBueOq8C_wuo",
  "opus-32": "j1upGlZ8r910O4F8POfmovhrGI7W4qJO_mx_HVnYZ7A",
  "opus-64": "uisOYaY9Ln7oqbIuft2_znLBxTI6GMnl3ca63fdLbeY",
} as const;

const oggCrcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let crc = i << 24;
  for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  return crc >>> 0;
});

function oggCrc(page: Uint8Array) {
  let crc = 0;
  for (const byte of page) crc = ((crc << 8) ^ oggCrcTable[((crc >>> 24) ^ byte) & 255]!) >>> 0;
  return crc;
}

function verifyAndNormalizeOgg(bytes: Buffer): Buffer {
  const copy = Buffer.from(bytes);
  let offset = 0;
  let sequence = 0;
  let serial: number | undefined;
  while (offset < copy.length) {
    expect(copy.subarray(offset, offset + 4).toString("ascii")).toBe("OggS");
    const count = copy[offset + 26]!;
    let payload = 0;
    for (let i = 0; i < count; i++) payload += copy[offset + 27 + i]!;
    const end = offset + 27 + count + payload;
    const savedCrc = copy.readUInt32LE(offset + 22);
    copy.writeUInt32LE(0, offset + 22);
    expect(oggCrc(copy.subarray(offset, end))).toBe(savedCrc);
    expect(copy.readUInt32LE(offset + 18)).toBe(sequence++);
    serial ??= copy.readUInt32LE(offset + 14);
    expect(copy.readUInt32LE(offset + 14)).toBe(serial);
    copy.fill(0, offset + 14, offset + 18);
    offset = end;
  }
  expect(offset).toBe(copy.length);
  return copy;
}

function syntheticChunks() {
  const pcm = Buffer.alloc(32000 * 4);
  for (let i = 0; i < pcm.length / 2; i++) {
    pcm.writeInt16LE(Math.round(Math.sin(i / 12) * 13000), i * 2);
  }
  const chunks = Array.from({ length: 16 }, (_, i) => pcm.subarray(i * 8000, (i + 1) * 8000));
  return { pcm, chunks };
}

async function* asAsyncIterable(items: readonly Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const item of items) {
    yield Uint8Array.from(item);
  }
}

function* asOneShotIterable(items: readonly Uint8Array[]): Iterable<Uint8Array> {
  for (const item of items) {
    yield Uint8Array.from(item);
  }
}

test("archival encoders preserve exact parity across array, streaming AsyncIterable, and Iterable", async () => {
  const { pcm, chunks } = syntheticChunks();
  const digest = createHash("sha256").update(pcm).digest("base64url");
  for (const format of [
    "opus-12",
    "opus-16",
    "opus-24",
    "opus-32",
    "opus-64",
    "flac",
    "pcm",
  ] as const) {
    const fromArray = await encodeArchivedAudio(chunks, format);
    const fromAsync = await encodeArchivedAudio(asAsyncIterable(chunks), format);
    const fromIterable = await encodeArchivedAudio(asOneShotIterable(chunks), format, undefined, {
      totalPcmBytes: pcm.length,
    });
    for (const audio of [fromArray, fromAsync, fromIterable]) {
      expect(audio.pcmSha256).toBe(digest);
      expect(audio.pcmBytes).toBe(pcm.length);
      expect(audio.archiveSha256).toBe(
        createHash("sha256").update(audio.bytes).digest("base64url"),
      );
    }
    if (format === "flac" || format === "pcm") {
      expect(fromArray.archiveSha256).toBe(baselineDeterministicArchiveSha256[format]);
      expect(fromAsync.archiveSha256).toBe(fromArray.archiveSha256);
      expect(fromIterable.archiveSha256).toBe(fromArray.archiveSha256);
      expect(fromAsync.bytes).toEqual(fromArray.bytes);
      expect(fromIterable.bytes).toEqual(fromArray.bytes);
      if (format === "flac") {
        expect(fromArray.bytes.subarray(0, 4).toString()).toBe("fLaC");
      } else {
        expect(fromArray.bytes.subarray(0, 4).toString()).toBe("RIFF");
        expect(fromArray.bytes.subarray(44)).toEqual(pcm);
      }
    } else {
      const expectedSize = baselineOpusSizes[format];
      const expectedHash = baselineOpusNormalizedSha256[format];
      expect(fromArray.bytes.subarray(0, 4).toString()).toBe("OggS");
      expect(fromArray.bytes.length).toBeLessThan(pcm.length / 2);
      for (const audio of [fromArray, fromAsync, fromIterable]) {
        expect(audio.bytes.length).toBe(expectedSize);
        const normalized = verifyAndNormalizeOgg(audio.bytes);
        expect(createHash("sha256").update(normalized).digest("base64url")).toBe(expectedHash);
      }
    }
    console.log("synthetic 4s audio:", format, fromArray.bytes.length);
  }
}, 30000);

test("reject empty, odd-byte, mismatched-length and interrupted captures", async () => {
  await expect(encodeArchivedAudio([], "opus-16")).rejects.toThrow();
  await expect(encodeArchivedAudio([Buffer.alloc(3)], "flac")).rejects.toThrow();
  await expect(
    encodeArchivedAudio(asOneShotIterable([Buffer.alloc(8000)]), "opus-16", undefined, {
      totalPcmBytes: 16000,
    }),
  ).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(
    encodeArchivedAudio([Buffer.alloc(8000)], "opus-16", controller.signal),
  ).rejects.toThrow();
});

test("StagedAudio.readSync matches read() byte-for-byte and supports repeated passes until discard", async () => {
  const parent = mkdtempSync(join(tmpdir(), "pluma-audio-readsync-test-"));
  try {
    const frames = [
      new Uint8Array(8000).fill(0x11),
      new Uint8Array(8000).fill(0x22),
      new Uint8Array(8000).fill(0x33),
    ];
    await Effect.runPromise(
      Effect.gen(function* () {
        const sink = yield* AudioStagingSink;
        const stage = yield* Effect.promise(() =>
          sink.open({
            streamId: AudioStreamId.make("stream-sync"),
            encounterId: EncounterId.make("encounter-sync"),
            patientId: PatientId.make("patient-sync"),
            config: {
              sampleRateHz: 16000,
              channels: 1,
              encoding: "pcm_s16le",
              frameDurationMs: 250,
              ttlSeconds: 60,
            },
          }),
        );
        for (const frame of frames) {
          yield* Effect.promise(() => stage.append(frame));
        }
        expect(stage.readSync).toBeDefined();
        const asyncFrames = yield* Effect.promise(() => Array.fromAsync(stage.read()));
        const syncPass1 = Array.from(stage.readSync!());
        const syncPass2 = Array.from(stage.readSync!());
        const syncFromOffset = Array.from(stage.readSync!(1));
        expect(syncPass1).toEqual(asyncFrames);
        expect(syncPass2).toEqual(frames);
        expect(syncFromOffset).toEqual(frames.slice(1));
        yield* Effect.promise(() => stage.discard());
        expect(() => Array.from(stage.readSync!())).toThrow();
      }).pipe(Effect.scoped, Effect.provide(makeTempFileAudioStagingLayer(parent))),
    );
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

test("cleanupOrphanedTempDirs removes stale or dead-owner pluma temp dirs and preserves live, active-child, fresh, or unrelated entries", () => {
  const parent = mkdtempSync(join(tmpdir(), "pluma-temp-cleanup-test-"));
  const now = Date.now();
  const stale = new Date(now - 2 * 60 * 60 * 1000);
  const fresh = new Date(now - 5 * 60 * 1000);
  const makeDir = (name: string, dirMtime: Date, childMtime = dirMtime) => {
    const dir = join(parent, name);
    mkdirSync(dir);
    const child = join(dir, "marker.bin");
    writeFileSync(child, "x");
    utimesSync(child, childMtime, childMtime);
    utimesSync(dir, dirMtime, dirMtime);
    return dir;
  };
  try {
    const staleAudio = makeDir("pluma-audio-stale1", stale);
    const staleBackup = makeDir("pluma-native-backup-stale2", stale);
    const staleRestore = makeDir("pluma-restore-input-stale3", stale);
    const freshAudio = makeDir("pluma-audio-fresh1", fresh);
    // Dir created 2h ago but child file actively written 5 min ago (e.g., 120-min recording).
    const activeLongRecording = makeDir("pluma-audio-long-active", stale, fresh);
    // Dir created 2h ago owned by live process PID (e.g., long-running server workDir).
    const liveOwnedBackup = makeDir(`pluma-native-backup-p${process.pid}-live`, stale);
    // Dir owned by an exited child PID is reclaimed immediately even if freshly touched.
    const exitedChild = Bun.spawnSync([process.execPath, "-e", "process.exit(0)"]);
    const deadOwnedAudio = makeDir(`pluma-audio-p${exitedChild.pid}-dead`, fresh);
    const unrelated = makeDir("other-temp-stale", stale);
    const matchingFile = join(parent, "pluma-audio-file");
    writeFileSync(matchingFile, "keep");
    utimesSync(matchingFile, stale, stale);

    const report = cleanupOrphanedTempDirs({
      parentDirectory: parent,
      maxAgeMs: 60 * 60 * 1000,
      now,
    });
    expect(report).toEqual({ scanned: 8, removed: 4, skipped: 4 });
    expect(existsSync(staleAudio)).toBe(false);
    expect(existsSync(staleBackup)).toBe(false);
    expect(existsSync(staleRestore)).toBe(false);
    expect(existsSync(deadOwnedAudio)).toBe(false);
    expect(existsSync(freshAudio)).toBe(true);
    expect(existsSync(activeLongRecording)).toBe(true);
    expect(existsSync(liveOwnedBackup)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    expect(existsSync(matchingFile)).toBe(true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
