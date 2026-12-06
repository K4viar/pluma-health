import { defaultStoragePath, localDataHome } from "../../packages/shared/src/local-storage";
import { parseArgs } from "node:util";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { Schema } from "effect";
import { RefinedSegment } from "@medsuite/contracts/realtime/audio-stream";
import {
  DATASET_CASE_IDS,
  ReferenceTranscriptSchema,
  defaultDatasetDirectory,
  evaluateWordMetrics,
  isDatasetCaseId,
} from "./dataset";

const RawFinal = Schema.Struct({
  kind: Schema.Literal("final"),
  segmentId: Schema.NonEmptyString,
  speakerId: Schema.NonEmptyString,
  revision: Schema.Int,
  startedAtMs: Schema.Int,
  endedAtMs: Schema.Int,
  text: Schema.String,
});
const Peak = Schema.Struct({ allocatedMiB: Schema.Finite, reservedMiB: Schema.Finite });
const Replay = Schema.Struct({
  device: Schema.NonEmptyString,
  pace: Schema.Finite,
  sourceSha256: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  startup: Peak,
  inference: Peak,
  cases: Schema.Array(
    Schema.Struct({
      caseId: Schema.Literals(DATASET_CASE_IDS),
      events: Schema.Array(
        Schema.Struct({
          arrivedMs: Schema.Finite,
          event: Schema.Union([
            RawFinal,
            RefinedSegment,
            Schema.Struct({ kind: Schema.Literals(["error", "done"]) }),
          ]),
        }),
      ),
    }),
  ),
});
const norm = (text: string) =>
  text
    .toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const examples = [
  { caseId: "OAW07", segmentId: "2-2", surface: "", alternatives: ["consigo"], omission: true },
  { caseId: "OAW09", segmentId: "1-4", surface: "", alternatives: ["a"], omission: true },
  {
    caseId: "OAW12",
    segmentId: "2-3",
    surface: "em segura",
    alternatives: ["insegura"],
    omission: false,
  },
  { caseId: "OAW12", segmentId: "1-4", surface: "tente", alternatives: ["tem te"], omission: true },
  {
    caseId: "OAW14",
    segmentId: "2-3",
    surface: "alcançaço",
    alternatives: ["alcançasse o", "alcança o"],
    omission: true,
  },
];

function distribution(values: readonly number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const center = Math.floor(sorted.length / 2);
  return sorted.length
    ? {
        count: sorted.length,
        medianMs: ((sorted[center] ?? 0) + (sorted[Math.floor((sorted.length - 1) / 2)] ?? 0)) / 2,
        p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
        maxMs: sorted.at(-1),
      }
    : null;
}

async function summarize(replay: typeof Replay.Type, dataset: string) {
  const failures: string[] = [];
  const latency: number[] = [];
  const received: number[] = [];
  const results = await Promise.all(
    replay.cases.map(async ({ caseId, events }) => {
      const finals = new Map<string, { event: typeof RawFinal.Type; arrivedMs: number }>();
      const refined = new Map<string, typeof RefinedSegment.Type>();
      for (const { event, arrivedMs } of events) {
        if (event.kind === "final") {
          if (finals.has(event.segmentId))
            failures.push(`${caseId} final duplicado ${event.segmentId}`);
          finals.set(event.segmentId, { event, arrivedMs });
        }
        if (event.kind !== "refined") continue;
        const prior = finals.get(event.segmentId);
        if (
          !prior ||
          refined.has(event.segmentId) ||
          event.revision <= prior.event.revision ||
          event.speakerId !== prior.event.speakerId ||
          event.startedAtMs !== prior.event.startedAtMs ||
          event.endedAtMs !== prior.event.endedAtMs ||
          !event.refinementMeta ||
          event.refinementMeta.fallbackUsed ||
          event.refinementMeta.beamSize !== 4
        ) {
          failures.push(`${caseId} refined sem correspondência válida ${event.segmentId}`);
        }
        if (prior) received.push(arrivedMs - prior.arrivedMs);
        if (event.refinementMeta) latency.push(event.refinementMeta.latencyMs);
        refined.set(event.segmentId, event);
      }
      if (
        events.at(-1)?.event.kind !== "done" ||
        finals.size === 0 ||
        finals.size !== refined.size
      ) {
        failures.push(
          `${caseId} encerramento com ${finals.size} finais e ${refined.size} refinados`,
        );
      }
      const reference = Schema.decodeUnknownSync(ReferenceTranscriptSchema)(
        await Bun.file(join(dataset, `${caseId}_transcript.json`)).json(),
      );
      const ordered = [...finals.values()]
        .map(({ event }) => event)
        .toSorted((a, b) => a.startedAtMs - b.startedAtMs);
      const validRefined = ordered.flatMap(({ segmentId }) => {
        const record = refined.get(segmentId);
        return record ? [record] : [];
      });
      const checks = examples
        .filter((ex) => ex.caseId === caseId)
        .map((ex) => {
          const observations = refined.get(ex.segmentId)?.uncertainties ?? [];
          const match = observations.find(
            (item) =>
              norm(item.surfaceText) === ex.surface &&
              (!ex.omission || item.triggerReasons.includes("gap_candidate")) &&
              item.alternatives.some((alt) => ex.alternatives.includes(norm(alt.text))),
          );
          if (!match)
            failures.push(
              `${caseId}/${ex.segmentId} span ausente: ${ex.surface} → ${ex.alternatives.join(" / ")}`,
            );
          return { expected: ex, match: match ?? null };
        });
      return {
        caseId,
        finals: finals.size,
        refined: refined.size,
        greedy: evaluateWordMetrics(reference, ordered),
        b1: evaluateWordMetrics(reference, validRefined),
        checks,
      };
    }),
  );
  function aggregate(key: "greedy" | "b1") {
    const sum = (field: "referenceWords" | "edits" | "speakerEdits") =>
      results.reduce((n, r) => n + r[key][field], 0);
    const referenceWords = sum("referenceWords");
    const edits = sum("edits");
    const speakerEdits = sum("speakerEdits");
    return {
      referenceWords,
      edits,
      speakerEdits,
      wer: edits / referenceWords,
      cpWer: speakerEdits / referenceWords,
    };
  }
  const greedy = aggregate("greedy"),
    b1 = aggregate("b1");
  const complete =
    DATASET_CASE_IDS.every((id) => results.some((r) => r.caseId === id)) && replay.pace === 1;
  const latencyMs = distribution(latency);
  if (complete && b1.cpWer > 0.026) failures.push("cpWER B1 acima de 2,6%.");
  if (complete && (!latencyMs || latencyMs.medianMs >= 60))
    failures.push("Mediana B1 de 60 ms ou mais.");
  if (
    Math.max(
      replay.inference.reservedMiB,
      replay.inference.allocatedMiB,
      replay.startup.allocatedMiB,
      replay.startup.reservedMiB,
    ) > 3500
  )
    failures.push("Pico CUDA acima de 3.500 MiB.");
  return {
    complete,
    ok: failures.length === 0,
    device: replay.device,
    sourceSha256: replay.sourceSha256,
    pace: replay.pace,
    greedy,
    b1,
    latencyMs,
    finalToRefinedMs: distribution(received),
    startup: replay.startup,
    inference: replay.inference,
    results,
    failures,
  };
}

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    report: { type: "string" },
    "dataset-dir": { type: "string" },
    "nemotron-dir": { type: "string" },
    pace: { type: "string", default: "1" },
    cases: { type: "string" },
    "from-events": { type: "string" },
  },
});
if (!values.report) throw new Error("Informe --report com o destino do relatório sintético.");
const dataset = resolve(values["dataset-dir"] ?? defaultDatasetDirectory());
const install = resolve(
  values["nemotron-dir"] ??
    process.env.PEP_LOCAL_NEMOTRON_DIR ??
    defaultStoragePath(
      localDataHome(process.platform, process.env, homedir(), join),
      "nemotron",
      join,
      process.platform,
    ),
);
const cases = values.cases?.split(",") ?? [...DATASET_CASE_IDS];
if (!cases.every(isDatasetCaseId) || new Set(cases).size !== cases.length)
  throw new Error("Casos FIAP inválidos ou duplicados.");
const pace = Number(values.pace);
if (!Number.isFinite(pace) || pace <= 0 || pace > 5)
  throw new Error("Ritmo de reprodução inválido.");
const reportPath = resolve(values.report);
const eventsPath = values["from-events"] ?? reportPath + ".events.json";
mkdirSync(dirname(reportPath), { recursive: true });
if (!values["from-events"]) {
  const python =
    process.platform === "win32"
      ? join(install, "venv", "Scripts", "python.exe")
      : join(install, "venv", "bin", "python");
  const probe = Bun.spawn(
    [
      python,
      "-B",
      join(import.meta.dir, "refinement_replay.py"),
      "--models",
      join(install, "models"),
      "--dataset",
      dataset,
      "--cases",
      cases.join(","),
      "--pace",
      String(pace),
      "--events",
      eventsPath,
    ],
    { stdin: "ignore", stdout: "inherit", stderr: "inherit" },
  );
  if ((await probe.exited) !== 0) throw new Error("O replay da GPU falhou.");
}
const replay = Schema.decodeUnknownSync(Replay)(await Bun.file(eventsPath).json());
const report = await summarize(replay, dataset);
await Bun.write(reportPath, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ...report, results: report.results.length }));
if (!report.ok) process.exitCode = 1;
