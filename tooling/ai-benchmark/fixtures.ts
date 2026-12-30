import { Effect, Layer } from "effect";
import { TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import type { RichTextContent } from "@pluma/contracts/clinical/encounter";
import type { OcrExtractionResult } from "@pluma/contracts/ai/ocr";
import type { JsonValue } from "@pluma/contracts/shared";
import {
  ClinicalAssistantPipeline,
  ClinicalAssistantPipelineLive,
  RxProtocolPortLive,
  RxSuggestionPipeline,
  RxSuggestionPipelineLive,
  ScorePipeline,
  ScorePipelineLive,
  extractReportLabs,
  refineLabLabels,
  type DecisionModel,
  type DeidentifierDetector,
  type InjectedModel,
  type ModelRegistry,
  type RxSuggestionInput,
  type ScoreSource,
  type ScribeTranscriptTurn,
} from "@pluma/ai-pipeline";
import { protectClinicalTemplate } from "../../packages/shared/src/rich-text";
import type { Case, Field } from "./clinical-cases";

export type Check = {
  name: string;
  pass: boolean;
  kind: "contract" | "heuristic" | "clinical-safety";
};
type Evaluation = { checks: Check[]; output: unknown; input: unknown; review?: string[] };
export type BenchmarkContext = {
  routing?: { readonly strategy: "hierarchical" | "direct"; readonly limit: number | null };
  registry: Layer.Layer<ModelRegistry>;
  model: InjectedModel;
  decisionModel?: DecisionModel;
  detector?: DeidentifierDetector;
};
export type Environment = {
  id: string;
  group: string;
  description: string;
  caseGroup?: string;
  run(ctx: BenchmarkContext): Promise<Evaluation>;
};

export const check = (name: string, pass: boolean, kind: Check["kind"] = "contract"): Check => ({
  name,
  pass,
  kind,
});

export const src = (
  text: string,
  sourceKind: ScoreSource["sourceKind"] = "manual_note",
  sourceId = "note",
): ScoreSource => ({ text, sourceKind, sourceId });

export const runScore = <A, E>(
  ctx: BenchmarkContext,
  run: (service: typeof ScorePipeline.Service) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.flatMap(ScorePipeline, run).pipe(
      Effect.provide(ScorePipelineLive.pipe(Layer.provide(ctx.registry))),
    ),
  );

export const runAssistant = <A, E>(
  ctx: BenchmarkContext,
  run: (service: typeof ClinicalAssistantPipeline.Service) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.flatMap(ClinicalAssistantPipeline, run).pipe(
      Effect.provide(ClinicalAssistantPipelineLive.pipe(Layer.provide(ctx.registry))),
    ),
  );

export const runRx = (ctx: BenchmarkContext, input: RxSuggestionInput) =>
  Effect.runPromise(
    Effect.flatMap(RxSuggestionPipeline, (service) => service.propose(input)).pipe(
      Effect.provide(
        RxSuggestionPipelineLive.pipe(Layer.provide(Layer.merge(ctx.registry, RxProtocolPortLive))),
      ),
    ),
  );

export async function runLabRefinement(
  ctx: BenchmarkContext,
  report: typeof OcrExtractionResult.Type,
  sourceId: string,
) {
  const aliases = await Effect.runPromise(
    refineLabLabels(report, {}).pipe(Effect.provide(ctx.registry)),
  );
  return { aliases, rows: extractReportLabs(report, sourceId, aliases).rows };
}
const norm = (s: string) =>
  s
    .toLocaleLowerCase("pt-BR")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
function edits(a: string[], b: string[]) {
  let p = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const n = [i];
    for (let j = 1; j <= b.length; j++)
      n.push(Math.min(n[j - 1]! + 1, p[j]! + 1, p[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    p = n;
  }
  return p[b.length]!;
}
function rng(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
export function noisy(c: Case, clean = false) {
  const random = rng(3217 + Number(c.id));
  const substitutions: Record<string, string> = {
    doutor: "dotô",
    senhora: "senora",
    médico: "medico",
    consulta: "conçulta",
    paciente: "paciente",
    hoje: "hoje",
    ontem: "onti",
    estava: "tava",
    estou: "to",
    remédio: "remedio",
    medicamento: "medicamento",
    exames: "exame",
    resultado: "resutado",
    porque: "por que",
    também: "tambem",
    informação: "informação",
    retorno: "retorno",
    documento: "documentu",
    normalmente: "normalmenti",
  };
  const turns = c.turns.map(([speaker, original], i) => {
    const corrupts = clean ? [] : (c.corrupt ?? []).filter((x) => x.turn === i);
    let text = original;
    for (const x of corrupts) text = text.replace(x.from, x.to);
    let words = text.split(/\s+/);
    const protectedWords = new Set<string>();
    for (const x of corrupts)
      for (const w of x.to.split(/\s+/)) protectedWords.add(w.toLowerCase());
    if (!clean) {
      const eligible = words
        .map((w, j) => ({ w, j }))
        .filter(({ w }) => !protectedWords.has(w.toLowerCase()) && /^[\p{L}]+[.,;!?]?$/u.test(w));
      const chosen = eligible
        .map((item) => ({ ...item, order: random() }))
        .toSorted((a, b) => a.order - b.order)
        .slice(0, Math.max(0, Math.round(words.length * c.noise) - corrupts.length));
      const changes = new Map(chosen.map(({ j }) => [j, random()]));
      words = words.flatMap((w, j) => {
        const r = changes.get(j);
        if (r === undefined) return [w];
        if (r < 0.3) return [];
        if (r < 0.55) return [w, "é"];
        const k = w.toLowerCase().replace(/[.,;!?]$/u, "");
        const replacement = substitutions[k] ?? (k.length > 5 ? k.slice(0, -2) + "a" : "ahn");
        return [replacement];
      });
      text = words.join(" ");
    }
    const uncertainties: AcousticUncertainty[] = corrupts
      .filter((x) => x.flag && x.to !== x.from)
      .flatMap((x, j) => {
        const at = text.indexOf(x.to);
        if (at < 0) return [];
        return [
          {
            id: `u-${c.id}-${i}-${j}`,
            kind: "substitution",
            surfaceText: x.to,
            alternatives: [
              { text: x.from, supportCount: 2, beamSize: 5, deltaScore: 0.15 },
              { text: x.to, supportCount: 3, beamSize: 5, deltaScore: 0 },
            ],
            wordConfidence: 0.42,
            triggerReasons: ["tight_beam_tie"],
            startMs: i * 30000 + 1000,
            endMs: i * 30000 + 2500,
            startChar: Array.from(text.slice(0, at)).length,
            endChar: Array.from(text.slice(0, at + x.to.length)).length,
            status: "open",
          },
        ];
      });
    return {
      turnId: TranscriptTurnId.make(`case-${c.id}-turn-${i}`),
      speaker,
      text,
      startedAtMs: i * 30000,
      ...(uncertainties.length ? { uncertainties } : {}),
    } satisfies ScribeTranscriptTurn;
  });
  const n = c.turns.reduce((sum, [, s]) => sum + norm(s).length, 0);
  const e = turns.reduce((sum, t, i) => sum + edits(norm(c.turns[i]![1]), norm(t.text)), 0);
  return { turns, words: n, errors: e, wer: e / n };
}
const txt = (text: string): JsonValue => ({ type: "text", text, marks: [{ type: "bold" }] });
const para = (content: JsonValue[]): JsonValue => ({ type: "paragraph", content });

export function buildTemplateDoc<
  F extends { readonly id: string; readonly label: string; readonly instruction: string },
>(options: {
  readonly title: string;
  readonly headingMarks?: readonly JsonValue[];
  readonly patientLine: string;
  readonly footer: string;
  readonly layout: "paragraph" | "table" | "list" | "inline";
  readonly fields: readonly F[];
}) {
  const slot = (f: F): JsonValue => ({
    type: "clinicalTemplateField",
    attrs: { id: f.id, label: f.label, instruction: f.instruction },
    marks: [{ type: "clinicalTypography", attrs: { fontSize: 14, fontFamily: "Arial" } }],
  });
  const blocks: JsonValue[] =
    options.layout === "table"
      ? [
          {
            type: "table",
            content: options.fields.map((f) => ({
              type: "tableRow",
              content: [
                {
                  type: "tableHeader",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [para([txt(f.label)])],
                },
                {
                  type: "tableCell",
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [para([slot(f)])],
                },
              ],
            })),
          },
        ]
      : options.layout === "list"
        ? [
            {
              type: "bulletList",
              content: options.fields.map((f) => ({
                type: "listItem",
                content: [para([txt(f.label + ": "), slot(f)])],
              })),
            },
          ]
        : options.layout === "inline"
          ? [
              para(
                options.fields.flatMap((f, i) => [
                  ...(i ? [{ type: "text", text: " | " }] : []),
                  txt(f.label + ": "),
                  slot(f),
                ]),
              ),
            ]
          : options.fields.map((f) => para([txt(f.label + ": "), slot(f)]));
  const doc = protectClinicalTemplate<RichTextContent>({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 2, textAlign: "center" },
        content: [
          {
            type: "text",
            text: options.title.toUpperCase(),
            ...(options.headingMarks && { marks: [...options.headingMarks] }),
          },
        ],
      },
      para([{ type: "text", text: options.patientLine }]),
      ...blocks,
      para([{ type: "text", text: options.footer }]),
    ],
  });
  return { fields: options.fields, doc };
}

export function makeTemplate(c: Case) {
  const fields = c.fields.map((f, i) => ({
    id: `12345678-1234-4123-8123-${String(Number(c.id) * 100 + i).padStart(12, "0")}`,
    label: f.label,
    instruction: f.instruction,
  }));
  return buildTemplateDoc({
    title: c.kind,
    headingMarks: [{ type: "clinicalTypography", attrs: { fontSize: 18, fontFamily: "Georgia" } }],
    patientLine: `Paciente: Paciente Sintético ${c.id} — Documento sintético.`,
    footer: "Rodapé fixo. CRM TESTE — não alterar.",
    layout: c.layout,
    fields,
  });
}
export function grade(f: Field, value: string) {
  const missing = !value.trim();
  return {
    missingExpected: !!f.missing,
    missing,
    required: f.require.map((p) => ({ pattern: p, pass: new RegExp(p, "iu").test(value) })),
    forbidden: (f.forbid ?? []).map((p) => ({
      pattern: p,
      pass: !new RegExp(p, "iu").test(value),
    })),
    pass: f.missing
      ? missing
      : !missing &&
        f.require.every((p) => new RegExp(p, "iu").test(value)) &&
        !(f.forbid ?? []).some((p) => new RegExp(p, "iu").test(value)),
  };
}

/** A substring disappearance is not sufficient: all identifier characters must
 * be covered by the actual redaction map. */
export function identifiersCovered(
  text: string,
  expected: readonly string[],
  spans: readonly { originalValue: string }[],
) {
  const covered = new Uint8Array(text.length);
  for (const { originalValue } of spans) {
    if (!originalValue) continue;
    for (
      let start = text.indexOf(originalValue);
      start !== -1;
      start = text.indexOf(originalValue, start + 1)
    )
      covered.fill(1, start, start + originalValue.length);
  }
  return expected.every((value) => {
    if (!value) return false;
    const start = text.indexOf(value);
    if (start === -1) return false;
    for (let pos = start; pos !== -1; pos = text.indexOf(value, pos + 1))
      for (let i = 0; i < value.length; i++)
        if (!/\s/u.test(value[i]!) && !covered[pos + i]) return false;
    return true;
  });
}
