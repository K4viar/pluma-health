import { Schema } from "effect";
import { evaluateWordMetrics } from "./dataset";

const key = Schema.NonEmptyString.check(Schema.isMaxLength(96));
const text = Schema.String.check(Schema.isMaxLength(2000));
const ms = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 512 }));
const categories = [
  "negation",
  "subject",
  "time",
  "amount",
  "unit",
  "comparator",
  "medication",
] as const;
const role = Schema.Literals(["clinician", "patient", "companion", "other", "unknown"]);
const slot = Schema.Struct({
  category: Schema.Literals(categories),
  quote: text,
  occurrence: index,
});
const expected = Schema.Struct({
  turnId: key,
  text,
  speaker: role,
  speakerId: key,
  endedAtMs: ms,
  slots: Schema.Array(slot).check(Schema.isMaxLength(32)),
});
const observed = Schema.Struct({
  turnId: key,
  text,
  speaker: role,
  speakerId: Schema.NullOr(key),
  confidence: Schema.NullOr(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
  finalAtMs: ms,
  availableAtMs: ms,
  abstained: Schema.Boolean,
  // Null: no alert annotations. An empty array means the recognizer produced no alerts.
  alerts: Schema.NullOr(
    Schema.Array(Schema.Struct({ from: index, to: index })).check(Schema.isMaxLength(32)),
  ),
});
const caseSchema = Schema.Struct({
  caseId: key,
  family: key,
  condition: key,
  reference: Schema.NonEmptyArray(expected).check(Schema.isMaxLength(16)),
  observed: Schema.Array(observed).check(Schema.isMaxLength(24)),
});
const transcriptReplaySchema = Schema.Struct({
  version: Schema.Literal(1),
  stage: Schema.Literals(["final", "refined", "reviewed"]),
  clock: Schema.Literals(["fixture", "monotonic-observed"]),
  cases: Schema.NonEmptyArray(caseSchema).check(Schema.isMaxLength(64)),
});

function tokens(value: string): string[] {
  return (
    value
      .normalize("NFC")
      .toLocaleLowerCase("pt-BR")
      .match(/\p{N}+(?:[.,]\p{N}+)*|[\p{L}\p{M}]+|<=|>=|[<>=≤≥%+−/-]/gu) ?? []
  );
}

type Edge = { expected: number | null; actual: number | null; boundary: number };
// Word-edit alignment within one referenced turn. Compute two extremal tie-breaks;
// if their slot classifications disagree, expose ambiguity instead of awarding credit.
function align(a: string[], b: string[]) {
  if (a.length > 512 || b.length > 512) throw new Error("Turno excede o limite de 512 tokens.");
  const w = b.length + 1,
    grid = new Uint16Array((a.length + 1) * w);
  for (let i = 0; i <= a.length; i++) grid[i * w] = i;
  for (let j = 0; j <= b.length; j++) grid[j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      grid[i * w + j] = Math.min(
        grid[(i - 1) * w + j - 1]! + Number(a[i - 1] !== b[j - 1]),
        grid[(i - 1) * w + j]! + 1,
        grid[i * w + j - 1]! + 1,
      );
  function path(preferDiagonal: boolean) {
    const out: Edge[] = [];
    let i = a.length,
      j = b.length;
    while (i || j) {
      const cost = grid[i * w + j];
      const diagonal =
        i > 0 && j > 0 && cost === grid[(i - 1) * w + j - 1]! + Number(a[i - 1] !== b[j - 1]);
      const insertion = j > 0 && cost === grid[i * w + j - 1]! + 1;
      const deletion = i > 0 && cost === grid[(i - 1) * w + j]! + 1;
      if (diagonal && (preferDiagonal || (!insertion && !deletion))) {
        i--;
        j--;
        out.push({ expected: i, actual: j, boundary: i });
      } else if (insertion) {
        j--;
        out.push({ expected: null, actual: j, boundary: i });
      } else {
        i--;
        out.push({ expected: i, actual: null, boundary: i });
      }
    }
    return out.toReversed();
  }
  return [path(true), path(false)] as const;
}

function count() {
  return { references: 0, exact: 0, substituted: 0, omitted: 0, ambiguous: 0, abstained: 0 };
}
const rate = (n: number, d: number) => (d ? n / d : null);
function quantiles(values: number[]) {
  values.sort((a, b) => a - b);
  const q = (p: number) => values[Math.ceil(p * values.length) - 1] ?? null;
  return { n: values.length, p50Ms: q(0.5), p95Ms: q(0.95) };
}
function unique(values: readonly string[], label: string) {
  if (new Set(values).size !== values.length) throw new Error("ID duplicado em " + label);
}
export function evaluateTranscriptReplay(raw: unknown) {
  const replay = Schema.decodeUnknownSync(transcriptReplaySchema, { onExcessProperty: "error" })(
    raw,
  );
  unique(
    replay.cases.map((c) => c.caseId),
    "casos",
  );
  const byCategory = {
    negation: count(),
    subject: count(),
    time: count(),
    amount: count(),
    unit: count(),
    comparator: count(),
    medication: count(),
  };
  let words = 0,
    edits = 0,
    macroSum = 0,
    macroN = 0,
    cpWords = 0,
    cpEdits = 0;
  let turns = 0,
    missingTurns = 0,
    extraTurns = 0,
    extraWords = 0,
    unknownRole = 0,
    roleMismatches = 0,
    knownRoles = 0,
    unknownConfidence = 0;
  const alert = { truePositive: 0, falsePositive: 0, falseNegative: 0, scored: 0 };
  const finals: number[] = [],
    stageDelay: number[] = [];
  for (const c of replay.cases) {
    unique(
      c.reference.map((t) => t.turnId),
      "turnos de referência",
    );
    unique(
      c.observed.map((t) => t.turnId),
      "turnos observados",
    );
    if (
      new Set(c.reference.map((t) => t.speakerId)).size > 6 ||
      new Set(c.observed.flatMap((t) => (t.speakerId ? [t.speakerId] : []))).size > 6
    )
      throw new Error("Máximo de seis vozes por caso.");
    for (const group of [c.reference, c.observed]) {
      const lengths = group.map((t) => tokens(t.text).length);
      if (lengths.some((n) => n > 512) || lengths.reduce((sum, n) => sum + n, 0) > 2048)
        throw new Error("Corpus excede orçamento de tokens por caso.");
    }
    const seq = c.observed.map((t) => ({
      text: t.text,
      ...(t.speakerId && { speakerId: t.speakerId }),
    }));
    const m = evaluateWordMetrics(
      c.reference.map((t) => ({ text: t.text, speaker: t.speakerId })),
      seq,
    );
    words += m.referenceWords;
    edits += m.edits;
    if (m.referenceWords) {
      macroSum += m.wer;
      macroN++;
    }
    if (c.observed.every((t) => t.speakerId !== null)) {
      cpWords += m.referenceWords;
      cpEdits += m.speakerEdits;
    }
    for (const obs of c.observed) {
      if (
        obs.availableAtMs < obs.finalAtMs ||
        (replay.stage === "final" && obs.availableAtMs !== obs.finalAtMs)
      )
        throw new Error("Ordem temporal inválida.");
      if (obs.abstained && obs.text.trim())
        throw new Error("Abstenção não pode conter transcrição.");
      if (obs.confidence === null) unknownConfidence++;
      const length = tokens(obs.text).length;
      if (length > 512 || obs.alerts?.some((a) => a.to < a.from || a.to > length))
        throw new Error("Intervalo observado inválido.");
      if (!c.reference.some((t) => t.turnId === obs.turnId)) {
        extraTurns++;
        extraWords += length;
      }
    }
    for (const ref of c.reference) {
      turns++;
      const obs = c.observed.find((t) => t.turnId === ref.turnId);
      if (!obs) missingTurns++;
      else {
        if (obs.finalAtMs < ref.endedAtMs)
          throw new Error("Disponibilidade anterior ao fim do turno.");
        if (!obs.abstained) {
          finals.push(obs.finalAtMs - ref.endedAtMs);
          if (replay.stage !== "final") stageDelay.push(obs.availableAtMs - obs.finalAtMs);
        }
        if (ref.speaker === "unknown" || obs.speaker === "unknown" || obs.abstained) unknownRole++;
        else {
          knownRoles++;
          if (ref.speaker !== obs.speaker) roleMismatches++;
        }
      }
      const a = tokens(ref.text),
        b = tokens(obs?.text ?? "");
      const paths = align(a, b);
      const seenSlots = new Set<string>();
      for (const s of ref.slots) {
        const phrase = tokens(s.quote);
        const starts = a.flatMap((_, i) =>
          phrase.every((token, k) => a[i + k] === token) ? [i] : [],
        );
        const start = starts[s.occurrence],
          end = (start ?? 0) + phrase.length;
        if (!phrase.length || start === undefined)
          throw new Error("Trecho crítico ausente na referência.");
        const id = s.category + ":" + start + ":" + end;
        if (seenSlots.has(id)) throw new Error("Trecho crítico duplicado.");
        seenSlots.add(id);
        const row = byCategory[s.category];
        row.references++;
        if (obs?.abstained) {
          row.abstained++;
          continue;
        }
        const outcomes = paths.map((path) => {
          const indexes = path.flatMap((edge) =>
            edge.actual !== null &&
            (edge.expected !== null
              ? edge.expected >= start && edge.expected < end
              : edge.boundary > start && edge.boundary < end)
              ? [edge.actual]
              : [],
          );
          const status = !indexes.length
            ? "omitted"
            : indexes.length === phrase.length && indexes.every((idx, i) => b[idx] === phrase[i])
              ? "exact"
              : "substituted";
          const cursor = path.filter((e) => e.boundary < start && e.actual !== null).length;
          const marked =
            obs?.alerts?.some((span) =>
              indexes.length
                ? indexes.some((i) => i >= span.from && i < span.to)
                : span.from === span.to && span.from === cursor,
            ) ?? false;
          return { status, marked } as const;
        });
        const first = outcomes[0]!,
          last = outcomes[1]!;
        if (first.status !== last.status) {
          row.ambiguous++;
          continue;
        }
        row[first.status]++;
        if (obs?.alerts && first.marked === last.marked) {
          alert.scored++;
          const error = first.status !== "exact";
          if (error && first.marked) alert.truePositive++;
          else if (first.marked) alert.falsePositive++;
          else if (error) alert.falseNegative++;
        }
      }
    }
  }
  return {
    stage: replay.stage,
    clock: replay.clock,
    acousticAsrMeasured: false,
    cases: replay.cases.length,
    families: new Set(replay.cases.map((c) => c.family)).size,
    conditions: [...new Set(replay.cases.map((c) => c.condition))].toSorted((a, b) =>
      a.localeCompare(b, "pt-BR"),
    ),
    wordErrors: {
      words,
      edits,
      microWer: rate(edits, words),
      macroWer: rate(macroSum, macroN),
      cpWer: rate(cpEdits, cpWords),
      cpReferenceWords: cpWords,
    },
    criticalSlots: byCategory,
    critical: Object.values(byCategory).reduce(
      (total, row) => ({
        annotated: total.annotated + row.references,
        correct: total.correct + row.exact,
        substitutions: total.substitutions + row.substituted,
        omissions: total.omissions + row.omitted,
        abstentions: total.abstentions + row.abstained,
        ambiguousAlignments: total.ambiguousAlignments + row.ambiguous,
      }),
      {
        annotated: 0,
        correct: 0,
        substitutions: 0,
        omissions: 0,
        abstentions: 0,
        ambiguousAlignments: 0,
      },
    ),
    turns: {
      reference: turns,
      missing: missingTurns,
      extra: extraTurns,
      extraTokensInUnmatchedTurns: extraWords,
      unknownRole,
      knownRoles,
      roleMismatches,
      roleErrorRate: rate(roleMismatches, knownRoles),
      observedWithoutConfidence: unknownConfidence,
    },
    annotatedSlotAlerts: {
      ...alert,
      precision: rate(alert.truePositive, alert.truePositive + alert.falsePositive),
      recall: rate(alert.truePositive, alert.truePositive + alert.falseNegative),
    },
    finalization: quantiles(finals),
    afterFinal: quantiles(stageDelay),
  };
}

if (import.meta.main) {
  const file = Bun.argv[2];
  if (!file) throw new Error("Informe o JSON local do replay. Nenhum áudio é baixado.");
  console.log(JSON.stringify(evaluateTranscriptReplay(await Bun.file(file).json()), null, 2));
}
