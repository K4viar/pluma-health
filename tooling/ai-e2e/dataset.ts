import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Schema } from "effect";
import {
  defaultStoragePath,
  localDataHome,
  storageFolderName,
} from "../../packages/shared/src/local-storage";

export const DATASET_REPO = "ana-barbosa/fiap-module-04-fake-consultation";
export const DATASET_CASE_IDS = [
  "OAW01",
  "OAW02",
  "OAW03",
  "OAW04",
  "OAW05",
  "OAW06",
  "OAW07",
  "OAW08",
  "OAW09",
  "OAW10",
  "OAW11",
  "OAW12",
  "OAW13",
  "OAW14",
] as const;

export type DatasetCaseId = (typeof DATASET_CASE_IDS)[number];

const ReferenceTurnSchema = Schema.Struct({
  speaker: Schema.String,
  text: Schema.String,
  severity: Schema.optional(Schema.String),
});
export const ReferenceTranscriptSchema = Schema.Array(ReferenceTurnSchema);

export type ReferenceTurn = typeof ReferenceTurnSchema.Type;

export interface PreparedFixture {
  readonly caseId: DatasetCaseId;
  readonly wavPath: string;
  readonly wav16kPath: string;
  readonly pcmPath: string;
  readonly transcriptPath: string;
  readonly pcm: Uint8Array;
  readonly reference: readonly ReferenceTurn[];
  readonly durationMs: number;
  readonly source: "cache" | "local-seed" | "huggingface";
}

export interface WordErrorMetrics {
  readonly referenceWords: number;
  readonly observedWords: number;
  readonly edits: number;
  readonly speakerEdits: number;
  readonly wer: number;
  readonly cpWer: number;
}

export function isDatasetCaseId(value: string): value is DatasetCaseId {
  return (DATASET_CASE_IDS as readonly string[]).includes(value);
}

export function defaultDatasetDirectory(): string {
  const fromEnv = process.env.PEP_LOCAL_DATASET_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  const cacheHome =
    process.platform === "win32"
      ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
      : (process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"));
  return resolve(
    cacheHome,
    storageFolderName(process.platform),
    "datasets",
    "fiap-module-04-fake-consultation",
  );
}

function candidateSeedDirectories(): string[] {
  const directories: string[] = [];
  directories.push(
    join(
      defaultStoragePath(
        localDataHome(process.platform, process.env, homedir(), join),
        "nemotron",
        join,
        process.platform,
      ),
      "consultations",
    ),
  );
  try {
    for (const entry of readdirSync(tmpdir(), { withFileTypes: true })) {
      if (entry.isDirectory() && /^(?:pep|pluma)-nemotron-verification\./u.test(entry.name)) {
        directories.push(join(tmpdir(), entry.name, "dataset"));
      }
    }
  } catch {
    return directories;
  }
  return directories;
}

function findSeedFile(variants: readonly string[]): string | undefined {
  for (const directory of candidateSeedDirectories()) {
    for (const filename of variants) {
      const candidate = join(directory, filename);
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

async function downloadFile(url: string, destination: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) {
    throw new Error(`Falha ao baixar ${url}: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  writeFileSync(destination, bytes);
}

function parsePcm16MonoWav(bytes: Uint8Array): { sampleRate: number; samples: Int16Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) =>
    Buffer.from(bytes.subarray(offset, offset + length)).toString("ascii");
  if (bytes.byteLength < 44 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WAVE") {
    throw new Error("Arquivo WAV inválido.");
  }
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = ascii(offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkBody = offset + 8;
    if (chunkId === "fmt " && chunkBody + 16 <= bytes.byteLength) {
      channels = view.getUint16(chunkBody + 2, true);
      sampleRate = view.getUint32(chunkBody + 4, true);
      bitsPerSample = view.getUint16(chunkBody + 14, true);
    } else if (chunkId === "data") {
      dataStart = chunkBody;
      dataSize = Math.min(chunkSize, bytes.byteLength - chunkBody);
      break;
    }
    offset = chunkBody + chunkSize + (chunkSize % 2);
  }
  if (channels !== 1 || bitsPerSample !== 16 || sampleRate <= 0 || dataStart < 0 || dataSize < 2) {
    throw new Error(
      `Formato WAV não suportado no fallback (canais=${channels}, bits=${bitsPerSample}, hz=${sampleRate}).`,
    );
  }
  const sampleCount = Math.floor(dataSize / 2);
  const samples = new Int16Array(sampleCount);
  for (let index = 0; index < sampleCount; index++) {
    samples[index] = view.getInt16(dataStart + index * 2, true);
  }
  return { sampleRate, samples };
}

function resampleLinearTo16k(samples: Int16Array, sourceRate: number): Int16Array {
  if (sourceRate === 16_000) return samples;
  const outputLength = Math.max(1, Math.floor((samples.length * 16_000) / sourceRate));
  const output = new Int16Array(outputLength);
  const ratio = sourceRate / 16_000;
  for (let index = 0; index < outputLength; index++) {
    const position = index * ratio;
    const left = Math.floor(position);
    const right = Math.min(samples.length - 1, left + 1);
    const weight = position - left;
    const interpolated = (samples[left] ?? 0) * (1 - weight) + (samples[right] ?? 0) * weight;
    output[index] = Math.max(-32768, Math.min(32767, Math.round(interpolated)));
  }
  return output;
}

function encodeMono16kWav(pcmBytes: Uint8Array): Uint8Array {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let index = 0; index < tag.length; index++) {
      header[offset + index] = tag.charCodeAt(index);
    }
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, pcmBytes.byteLength, true);
  const wav = new Uint8Array(44 + pcmBytes.byteLength);
  wav.set(header, 0);
  wav.set(pcmBytes, 44);
  return wav;
}

function convertWavTo16k(wavPath: string, pcmPath: string, wav16kPath: string): void {
  const ffmpeg = Bun.which("ffmpeg");
  if (ffmpeg) {
    const pcmResult = Bun.spawnSync(
      [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-i",
        wavPath,
        "-ar",
        "16000",
        "-ac",
        "1",
        "-f",
        "s16le",
        pcmPath,
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    if (pcmResult.exitCode === 0 && existsSync(pcmPath)) {
      const pcmBytes = new Uint8Array(readFileSync(pcmPath));
      writeFileSync(wav16kPath, encodeMono16kWav(pcmBytes));
      return;
    }
  }
  const rawWav = new Uint8Array(readFileSync(wavPath));
  const parsed = parsePcm16MonoWav(rawWav);
  const resampled = resampleLinearTo16k(parsed.samples, parsed.sampleRate);
  const pcmBytes = new Uint8Array(resampled.buffer, resampled.byteOffset, resampled.byteLength);
  writeFileSync(pcmPath, pcmBytes);
  writeFileSync(wav16kPath, encodeMono16kWav(pcmBytes));
}

export async function ensureDatasetFixture(
  caseId: DatasetCaseId,
  options: { readonly datasetDir: string; readonly allowDownload: boolean },
): Promise<PreparedFixture> {
  mkdirSync(options.datasetDir, { recursive: true });
  const wavPath = join(options.datasetDir, `${caseId}_consultation.wav`);
  const transcriptPath = join(options.datasetDir, `${caseId}_transcript.json`);
  const pcmPath = join(options.datasetDir, `${caseId}_16k.pcm`);
  const wav16kPath = join(options.datasetDir, `${caseId}_16k.wav`);

  let source: PreparedFixture["source"] = "cache";
  const baseUrl = `https://huggingface.co/datasets/${DATASET_REPO}/resolve/main`;

  if (!existsSync(transcriptPath)) {
    const seed = findSeedFile([`${caseId}_transcript.json`, `${caseId}.json`]);
    if (seed) {
      copyFileSync(seed, transcriptPath);
      source = "local-seed";
    } else if (options.allowDownload) {
      await downloadFile(`${baseUrl}/${caseId}_transcript.json`, transcriptPath);
      source = "huggingface";
    } else {
      throw new Error(
        `Transcrição de referência ausente para ${caseId} em ${options.datasetDir} (use download habilitado ou informe --dataset-dir).`,
      );
    }
  }

  if (!existsSync(wavPath)) {
    const seed = findSeedFile([`${caseId}_consultation.wav`, `${caseId}.wav`]);
    if (seed) {
      copyFileSync(seed, wavPath);
      if (source === "cache") source = "local-seed";
    } else if (options.allowDownload) {
      await downloadFile(`${baseUrl}/${caseId}_consultation.wav`, wavPath);
      source = "huggingface";
    } else if (!existsSync(pcmPath)) {
      throw new Error(
        `Áudio WAV ausente para ${caseId} em ${options.datasetDir} (use download habilitado ou informe --dataset-dir).`,
      );
    }
  }

  if (!existsSync(pcmPath) || !existsSync(wav16kPath)) {
    const seedPcm = !existsSync(pcmPath)
      ? findSeedFile([`${caseId}_16k.pcm`, `${caseId}.pcm`])
      : undefined;
    if (seedPcm) {
      copyFileSync(seedPcm, pcmPath);
      if (!existsSync(wav16kPath)) {
        writeFileSync(wav16kPath, encodeMono16kWav(new Uint8Array(readFileSync(pcmPath))));
      }
    } else {
      convertWavTo16k(wavPath, pcmPath, wav16kPath);
    }
  }

  const pcm = new Uint8Array(readFileSync(pcmPath));
  if (pcm.byteLength < 8000 || pcm.byteLength % 2 !== 0) {
    throw new Error(`PCM inválido para ${caseId}: ${pcm.byteLength} bytes.`);
  }
  const reference = Schema.decodeUnknownSync(ReferenceTranscriptSchema)(
    JSON.parse(readFileSync(transcriptPath, "utf8")),
  );
  if (reference.length === 0) {
    throw new Error(`Transcrição de referência vazia para ${caseId}.`);
  }
  return {
    caseId,
    wavPath,
    wav16kPath,
    pcmPath,
    transcriptPath,
    pcm,
    reference,
    durationMs: pcm.byteLength / 32,
    source,
  };
}

function normalizePortugueseWords(text: string): string[] {
  return (
    text
      .toLocaleLowerCase("pt-BR")
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  );
}

function wordEditDistance(expected: readonly string[], observed: readonly string[]): number {
  let previous = observed.map((_, index) => index + 1);
  previous.unshift(0);
  for (let i = 0; i < expected.length; i++) {
    const word = expected[i];
    const next = [i + 1];
    for (let j = 0; j < observed.length; j++) {
      const deletion = (previous[j + 1] ?? 0) + 1;
      const insertion = (next[j] ?? 0) + 1;
      const substitution = (previous[j] ?? 0) + Number(word !== observed[j]);
      next.push(Math.min(deletion, insertion, substitution));
    }
    previous = next;
  }
  return previous[observed.length] ?? 0;
}

function concatBySpeaker<T>(
  items: readonly T[],
  speakerOf: (item: T) => string | undefined,
  textOf: (item: T) => string,
): string[][] {
  const streams = new Map<string, string[]>();
  for (const item of items) {
    const id = speakerOf(item);
    if (!id) continue;
    const stream = streams.get(id) ?? [];
    stream.push(...normalizePortugueseWords(textOf(item)));
    streams.set(id, stream);
  }
  return [...streams.values()];
}

function minimumPermutationEdits(
  expected: readonly (readonly string[])[],
  observed: readonly (readonly string[])[],
): number {
  const count = Math.max(expected.length, observed.length);
  if (count === 0) return 0;
  if (count > 6) {
    throw new Error(`Número inesperado de vozes acústicas: ${count}`);
  }
  const costs = Array.from({ length: count }, (_unusedRow, row) =>
    Array.from({ length: count }, (_unusedColumn, column) =>
      wordEditDistance(expected[row] ?? [], observed[column] ?? []),
    ),
  );
  function best(row: number, available: readonly number[]): number {
    if (available.length === 0) return 0;
    return Math.min(
      ...available.map((column) => {
        const cell = costs[row]?.[column] ?? 0;
        return (
          cell +
          best(
            row + 1,
            available.filter((other) => other !== column),
          )
        );
      }),
    );
  }
  return best(
    0,
    Array.from({ length: count }, (_, index) => index),
  );
}

export function evaluateWordMetrics(
  reference: readonly ReferenceTurn[],
  observed: readonly { readonly text: string; readonly speakerId?: string }[],
): WordErrorMetrics {
  const expectedWords = reference.flatMap((turn) => normalizePortugueseWords(turn.text));
  const observedWords = observed.flatMap((turn) => normalizePortugueseWords(turn.text));
  const edits = wordEditDistance(expectedWords, observedWords);
  const speakerEdits = minimumPermutationEdits(
    concatBySpeaker(
      reference,
      (turn) => turn.speaker,
      (turn) => turn.text,
    ),
    concatBySpeaker(
      observed,
      (turn) => turn.speakerId,
      (turn) => turn.text,
    ),
  );
  const denominator = Math.max(1, expectedWords.length);
  return {
    referenceWords: expectedWords.length,
    observedWords: observedWords.length,
    edits,
    speakerEdits,
    wer: edits / denominator,
    cpWer: speakerEdits / denominator,
  };
}
