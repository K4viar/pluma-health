import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { encodeArchivedAudio } from "../src/services/audio-archive";

test("archival encoders preserve the capture commitment and expose the chosen codec", async () => {
  const pcm = Buffer.alloc(32000 * 4);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(Math.round(Math.sin(i / 12) * 13000), i * 2);
  const chunks = Array.from({ length: 16 }, (_, i) => pcm.subarray(i * 8000, (i + 1) * 8000));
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
    const audio = await encodeArchivedAudio(chunks, format);
    expect(audio.pcmSha256).toBe(digest);
    expect(audio.pcmBytes).toBe(pcm.length);
    expect(audio.archiveSha256).toBe(createHash("sha256").update(audio.bytes).digest("base64url"));
    if (format.startsWith("opus")) {
      expect(audio.bytes.subarray(0, 4).toString()).toBe("OggS");
      expect(audio.bytes.length).toBeLessThan(pcm.length / 2);
    } else if (format === "flac") {
      expect(audio.bytes.subarray(0, 4).toString()).toBe("fLaC");
    } else {
      expect(audio.bytes.subarray(0, 4).toString()).toBe("RIFF");
      expect(audio.bytes.subarray(44)).toEqual(pcm);
    }
    console.log("synthetic 4s audio:", format, audio.bytes.length);
  }
}, 30000);

test("reject empty, odd-byte and interrupted captures", async () => {
  await expect(encodeArchivedAudio([], "opus-16")).rejects.toThrow();
  await expect(encodeArchivedAudio([Buffer.alloc(3)], "flac")).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(
    encodeArchivedAudio([Buffer.alloc(8000)], "opus-16", controller.signal),
  ).rejects.toThrow();
});
