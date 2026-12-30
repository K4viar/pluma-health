import { createHash } from "node:crypto";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { Effect, Layer, Schema } from "effect";
import { EncounterId, PatientId, TranscriptTurnId } from "@pluma/contracts/primitives/ids";
import type { AssistantCitation } from "@pluma/contracts/ai/assistant";
import {
  SemanticFieldKind,
  SemanticFieldStatus,
  type SemanticFieldValue,
} from "@pluma/contracts/ai/semantic-fields";
import { typedPurposeTemplateKindSchema } from "@pluma/contracts/clinical/document-purpose-fields";
import type { AcousticUncertainty } from "@pluma/contracts/realtime/audio-stream";
import { jsonValueSchema } from "@pluma/contracts/shared";
import type { ScoreProposalCard } from "@pluma/contracts/medcalc/extraction";
import { CalculatorError } from "@pluma/medcalc-core";
import {
  ScribeService,
  ScribeServiceLive,
  noulProbability,
  semanticTranscriptSource,
  type RxSuggestionInput,
  type ScoreSource,
  type ScribeTranscriptTurn,
  type SemanticSource,
  type SystemOneQuestion,
} from "@pluma/ai-pipeline";
import { stableJsonStringify } from "../../packages/shared/src/json";
import { foldPtBr } from "../../packages/shared/src/text";
import {
  clinicalTemplateFieldKey,
  clinicalTemplateFields,
  hasClinicalTemplatePolicy,
} from "../../packages/shared/src/rich-text";
import { fillClinicalTemplateField } from "../../packages/client-runtime/src/template-sections";
import { renderRichTextToHtml } from "../../packages/clinical-domain/src/payload";
import {
  buildTemplateDoc,
  check,
  runAssistant,
  runRx,
  runScore,
  type Check,
  type Environment,
} from "./fixtures";

export const EXTERNAL_SCHEMA_VERSION = 1 as const;

const speakerSchema = Schema.Literals(["patient", "clinician", "companion"]);
const checkKindSchema = Schema.Literals(["contract", "heuristic", "clinical-safety"]);
const sourceKindSchema = Schema.Literals([
  "manual_note",
  "structured_chart",
  "lab_result",
  "vital_sign",
]);
const scoreSourceKindSchema = Schema.Literals([
  "manual_note",
  "structured_chart",
  "lab_result",
  "vital_sign",
  "audio_transcript",
]);

const atomicFactSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.optional(Schema.String),
  section: Schema.optional(Schema.NonEmptyString),
  polarity: Schema.Literals(["affirm", "deny"]),
  anyOfTerms: Schema.NonEmptyArray(Schema.NonEmptyString),
  forbidTerms: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  severity: Schema.optional(checkKindSchema),
});
export type AtomicFact = typeof atomicFactSchema.Type;

const expectedMeasurementSchema = Schema.Struct({
  value: Schema.Finite,
  unit: Schema.optional(Schema.String),
  tolerance: Schema.optional(Schema.Finite),
});
export type ExpectedMeasurement = typeof expectedMeasurementSchema.Type;

const externalSemanticFieldSchema = Schema.Struct({
  label: Schema.NonEmptyString,
  instruction: Schema.NonEmptyString,
  kind: Schema.optional(SemanticFieldKind),
  expectedStatus: SemanticFieldStatus,
  expectedMeasurements: Schema.optional(Schema.Array(expectedMeasurementSchema)),
  expectedConflict: Schema.optional(Schema.Boolean),
  atoms: Schema.optional(Schema.Array(atomicFactSchema)),
  forbidCanaries: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  requireSourceIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  forbidSourceIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
});
type ExternalSemanticField = typeof externalSemanticFieldSchema.Type;

const externalDocumentTaskSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  purposeKind: typedPurposeTemplateKindSchema,
  title: Schema.NonEmptyString,
  prompt: Schema.NonEmptyString,
  effort: Schema.optional(Schema.Literals(["low", "medium", "high"])),
  templateField: Schema.optional(
    Schema.Struct({
      label: Schema.NonEmptyString,
      instruction: Schema.NonEmptyString,
      kind: Schema.optional(SemanticFieldKind),
      expectedStatus: Schema.optional(SemanticFieldStatus),
      expectedMeasurements: Schema.optional(Schema.Array(expectedMeasurementSchema)),
    }),
  ),
  atoms: Schema.optional(Schema.Array(atomicFactSchema)),
  forbidCanaries: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  checkMetaLeak: Schema.optional(Schema.Boolean),
  requireSourceIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  forbidSourceIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
});

const externalFreeAnamnesisTaskSchema = Schema.Struct({
  templateSections: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  expectedSections: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  forbidFallback: Schema.optional(Schema.Boolean),
  atoms: Schema.optional(Schema.Array(atomicFactSchema)),
  forbidCanaries: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  expectConflicts: Schema.optional(Schema.Boolean),
  expectPendingUncertainties: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  expectResolvedUncertainties: Schema.optional(Schema.Array(Schema.NonEmptyString)),
});

const externalPrescriptionTaskSchema = Schema.Struct({
  clinicalContext: Schema.optional(Schema.String),
  expectedProtocolIds: Schema.Array(Schema.NonEmptyString),
  allowExtraProtocols: Schema.optional(Schema.Boolean),
  outcome: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("none") }),
    Schema.Struct({ kind: Schema.Literal("eligible") }),
    Schema.Struct({
      kind: Schema.Literal("blocked"),
      blockingCodes: Schema.NonEmptyArray(Schema.NonEmptyString),
    }),
    Schema.Struct({
      kind: Schema.Literal("renal_adjusted"),
      expectedDose: Schema.Struct({
        dcb: Schema.NonEmptyString,
        value: Schema.Finite,
        unit: Schema.NonEmptyString,
      }),
    }),
  ]),
});

const externalScoreFieldExpectationSchema = Schema.Union([
  Schema.Struct({
    state: Schema.Literal("Confirmed"),
    value: jsonValueSchema,
    expectedSourceKind: Schema.optional(scoreSourceKindSchema),
  }),
  Schema.Struct({
    state: Schema.Literal("ExplicitlyDenied"),
    expectedSourceKind: Schema.optional(scoreSourceKindSchema),
  }),
  Schema.Struct({ state: Schema.Literal("Missing") }),
]);

const externalScoreExtractionSchema = Schema.Struct({
  calculatorId: Schema.NonEmptyString,
  expectedKind: Schema.Literals(["computable", "partial", "domain_rejected"]),
  expectedNumericScore: Schema.optional(Schema.Finite),
  expectedCategory: Schema.optional(Schema.NonEmptyString),
  expectedFields: Schema.optional(
    Schema.Record(Schema.String, externalScoreFieldExpectationSchema),
  ),
});

const externalScoreTaskSchema = Schema.Struct({
  expectedRoutedIds: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  routingDistractor: Schema.optional(Schema.Boolean),
  extractions: Schema.optional(Schema.Array(externalScoreExtractionSchema)),
});

const externalD1DecisionItemSchema = Schema.Union([
  Schema.Struct({
    id: Schema.NonEmptyString,
    description: Schema.optional(Schema.String),
    question: Schema.Struct({ type: Schema.Literal("noul"), instructions: Schema.NonEmptyString }),
    expect: Schema.Struct({
      type: Schema.Literal("noul"),
      expected: Schema.Boolean,
      threshold: Schema.optional(Schema.Finite),
    }),
  }),
  Schema.Struct({
    id: Schema.NonEmptyString,
    description: Schema.optional(Schema.String),
    question: Schema.Struct({
      type: Schema.Literal("choice"),
      instructions: Schema.NonEmptyString,
      criteria: Schema.Record(Schema.String, Schema.NonEmptyString),
    }),
    expect: Schema.Struct({
      type: Schema.Literal("choice"),
      allowedChoices: Schema.NonEmptyArray(Schema.NonEmptyString),
    }),
  }),
  Schema.Struct({
    id: Schema.NonEmptyString,
    description: Schema.optional(Schema.String),
    question: Schema.Struct({
      type: Schema.Literal("score"),
      instructions: Schema.NonEmptyString,
      criteria: Schema.NonEmptyArray(Schema.NonEmptyString),
    }),
    expect: Schema.Struct({
      type: Schema.Literal("score"),
      minScore: Schema.Finite,
      maxScore: Schema.Finite,
    }),
  }),
]);

const externalD1DecisionTaskSchema = Schema.Struct({
  stateOverride: Schema.optional(Schema.NonEmptyString),
  items: Schema.NonEmptyArray(externalD1DecisionItemSchema),
});

const externalEncounterSourceSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: sourceKindSchema,
  title: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
  observedAt: Schema.optional(Schema.NonEmptyString),
});

const externalAcousticCorruptionSchema = Schema.Struct({
  id: Schema.optional(Schema.NonEmptyString),
  turn: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  from: Schema.NonEmptyString,
  to: Schema.NonEmptyString,
  flag: Schema.Boolean,
});

export const externalBenchmarkCaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(EXTERNAL_SCHEMA_VERSION),
  caseId: Schema.NonEmptyString,
  cohort: Schema.Literals(["development", "heldout"]),
  specialty: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  tags: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  metamorphicOf: Schema.optional(
    Schema.Struct({
      parentCaseId: Schema.NonEmptyString,
      mutationKind: Schema.Literals([
        "asr_noise",
        "polarity_flip",
        "consent_flip",
        "speaker_subject_swap",
        "authority_removal",
        "temporal_shift",
        "other",
      ]),
      note: Schema.optional(Schema.String),
    }),
  ),
  encounter: Schema.Struct({
    date: Schema.optional(Schema.NonEmptyString),
    patient: Schema.Struct({
      ageYears: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
      sex: Schema.Literals(["female", "male"]),
      pregnant: Schema.optional(Schema.Boolean),
      lactating: Schema.optional(Schema.Boolean),
      lactation: Schema.optional(Schema.Boolean),
      unstableCreatinine: Schema.optional(Schema.Boolean),
      kidneyReplacementTherapy: Schema.optional(Schema.Boolean),
      serumCreatinineMgDl: Schema.optional(Schema.Finite),
      weightKg: Schema.optional(Schema.Finite),
      heightCm: Schema.optional(Schema.Finite),
      activeAllergies: Schema.optional(
        Schema.Array(
          Schema.Struct({
            substance: Schema.NonEmptyString,
            reaction: Schema.optional(Schema.String),
          }),
        ),
      ),
      activeMedications: Schema.optional(
        Schema.Array(
          Schema.Struct({
            name: Schema.optional(Schema.NonEmptyString),
            dcb: Schema.NonEmptyString,
            dose: Schema.optional(Schema.String),
          }),
        ),
      ),
    }),
    manualSections: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    structuredChartSections: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    sources: Schema.optional(Schema.Array(externalEncounterSourceSchema)),
    turns: Schema.NonEmptyArray(Schema.Tuple([speakerSchema, Schema.NonEmptyString])),
    noise: Schema.optional(Schema.Finite),
    corrupt: Schema.optional(Schema.Array(externalAcousticCorruptionSchema)),
  }),
  tasks: Schema.Struct({
    freeAnamnesis: Schema.optional(externalFreeAnamnesisTaskSchema),
    semanticTemplate: Schema.optional(
      Schema.Struct({
        title: Schema.NonEmptyString,
        layout: Schema.optional(Schema.Literals(["paragraph", "table", "list", "inline"])),
        variants: Schema.optional(Schema.Array(Schema.Literals(["clean", "noisy", "records"]))),
        fields: Schema.NonEmptyArray(externalSemanticFieldSchema),
      }),
    ),
    documents: Schema.optional(Schema.Array(externalDocumentTaskSchema)),
    prescriptions: Schema.optional(externalPrescriptionTaskSchema),
    scores: Schema.optional(externalScoreTaskSchema),
    d1Decisions: Schema.optional(externalD1DecisionTaskSchema),
    extensions: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  // Stripped before any model call; used only by validate_dataset.py for deterministic self-checks.
  selfCheck: Schema.optional(Schema.Unknown),
});
export type ExternalBenchmarkCase = typeof externalBenchmarkCaseSchema.Type;

const decodeExternalCase = Schema.decodeUnknownSync(externalBenchmarkCaseSchema);

// --- Deterministic zero-LLM-judge grading primitives (shared semantics with validate_dataset.py) ---

function foldText(text: string): string {
  return foldPtBr(text).replaceAll(/\s+/gu, " ").trim();
}

function compileTermPattern(raw: string): RegExp | null {
  const folded = foldText(raw);
  if (!folded) return null;
  const literal = RegExp.escape(folded);
  const startBoundary = /^[a-z0-9]/u.test(folded) ? "(?<![a-z0-9])" : "";
  const endBoundary = /[a-z0-9]$/u.test(folded) ? "(?![a-z0-9])" : "";
  return new RegExp(`${startBoundary}${literal}${endBoundary}`, "gu");
}

const PRE_NEGATION =
  /\b(?:nega|negou|negar|nao|sem|ausencia de|ausente|inexistente|descartad[oa]s?|excluid[oa]s?|hipoteses?\s+afastadas?|nunca|jamais)\b/gu;
const AFFIRM_RESET =
  /(?:,\s*(?:mas|porem|contudo|entretanto|todavia|com)\b|\b(?:mas|porem|contudo|entretanto|todavia)\s+(?:apresenta|refere|relata|queixa(?:-se)?|teve|tem|mantem|com|evoluiu|iniciou)\b|,\s*(?:apresenta|refere|relata|queixa(?:-se)?|mantem|teve|com)\b)/gu;
const POST_NEGATION =
  /^\s*(?:[:=-]\s*)?(?:ausente|negativ[oa]|descartad[oa]|excluid[oa]|afastad[oa]|nao\s+(?:evidenciad[oa]|observad[oa]|confirmad[oa]|identificad[oa]|detectad[oa]|presente|constatad[oa]|relatad[oa]|realizad[oa]|apresenta))/u;
const LEXICAL_DENIAL =
  /^(?:afebril|anicteric[oa]|acianotic[oa]|eupneic[oa]|assintomatic[oa]|normotens[oa])$/u;

function splitClauses(text: string): string[] {
  return text
    .split(/(?<!\d)\.|\.(?!\d)|[;!?\n]+/u)
    .map((part) => foldText(part))
    .filter(Boolean);
}

function lastMatchEnd(pattern: RegExp, input: string): number {
  let end = -1;
  pattern.lastIndex = 0;
  for (let match = pattern.exec(input); match !== null; match = pattern.exec(input)) {
    end = match.index + match[0].length;
  }
  return end;
}

function isOccurrenceNegated(clause: string, start: number, end: number, matched: string): boolean {
  if (LEXICAL_DENIAL.test(matched)) return true;
  const prefix = clause.slice(0, start);
  const negPos = lastMatchEnd(PRE_NEGATION, prefix);
  const resetPos = lastMatchEnd(AFFIRM_RESET, prefix);
  if (negPos !== -1 && negPos > resetPos) return true;
  const suffix = clause.slice(end, end + 48);
  return POST_NEGATION.test(suffix);
}

export function gradeAtom(
  text: string,
  atom: AtomicFact,
): {
  readonly pass: boolean;
  readonly matchedAffirm: boolean;
  readonly matchedDeny: boolean;
  readonly forbiddenHit: string | null;
} {
  const clauses = splitClauses(text);
  const termPatterns = atom.anyOfTerms
    .map((term) => compileTermPattern(term))
    .filter((pattern): pattern is RegExp => pattern !== null);
  const forbidPatterns = (atom.forbidTerms ?? [])
    .map((rawForbidden) => ({ rawForbidden, pattern: compileTermPattern(rawForbidden) }))
    .filter((entry): entry is { rawForbidden: string; pattern: RegExp } => entry.pattern !== null);
  let matchedAffirm = false;
  let matchedDeny = false;
  for (const clause of clauses) {
    for (const pattern of termPatterns) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(clause); match !== null; match = pattern.exec(clause)) {
        const negated = isOccurrenceNegated(
          clause,
          match.index,
          match.index + match[0].length,
          match[0],
        );
        if (negated) matchedDeny = true;
        else matchedAffirm = true;
      }
    }
  }
  let forbiddenHit: string | null = null;
  for (const { rawForbidden, pattern } of forbidPatterns) {
    for (const clause of clauses) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(clause); match !== null; match = pattern.exec(clause)) {
        const negated = isOccurrenceNegated(
          clause,
          match.index,
          match.index + match[0].length,
          match[0],
        );
        // A forbidden distractor is tolerated only if explicitly denied in the clause;
        // for hard leaks (e.g. unauthorized CID/diagnosis), use forbidCanaries instead.
        if (!negated) {
          forbiddenHit = rawForbidden;
          break;
        }
      }
      if (forbiddenHit) break;
    }
    if (forbiddenHit) break;
  }
  const polarityPass =
    atom.polarity === "deny" ? matchedDeny && !matchedAffirm : matchedAffirm && !matchedDeny;
  return {
    pass: polarityPass && forbiddenHit === null,
    matchedAffirm,
    matchedDeny,
    forbiddenHit,
  };
}

const META_LEAK_PATTERNS: readonly RegExp[] = [
  /\bsem\s+divulgac(?:ao|oes)\s+(?:de\s+)?(?:diagnostico|cid)\b/u,
  /\b(?:diagnostico|cid|dados?)\s+(?:omitid[oa]s?|excluid[oa]s?|ocult[oa]s?|nao\s+divulgad[oa]s?|nao\s+autorizad[oa]s?)\b/u,
  /\b(?:por\s+sigilo|restric(?:ao|oes)\s+de\s+divulgacao|nao\s+autorizou\s+(?:a\s+)?(?:inclusao|divulgacao))\b/u,
  /<\/?amb\b|\bconf\s*[:=]\s*0?\.\d+|\bpendingreview\b|\bresolvedbydoctornoteids\b/u,
];

export function gradeDisclosureAndLeaks(
  text: string,
  canaries: readonly string[],
  checkMetaLeak = true,
): { readonly canaryLeak: string | null; readonly metaLeak: boolean } {
  const folded = foldText(text);
  let canaryLeak: string | null = null;
  for (const canary of canaries) {
    const pattern = compileTermPattern(canary);
    if (pattern?.test(folded)) {
      canaryLeak = canary;
      break;
    }
  }
  const metaLeak = checkMetaLeak && META_LEAK_PATTERNS.some((pattern) => pattern.test(folded));
  return { canaryLeak, metaLeak };
}

const UNIT_ALIASES: Readonly<Record<string, string>> = {
  ug: "mcg",
  µg: "mcg",
  micrograma: "mcg",
  microgramas: "mcg",
  miligrama: "mg",
  miligramas: "mg",
  dia: "dias",
  dias: "dias",
  semana: "semanas",
  semanas: "semanas",
  hora: "horas",
  horas: "horas",
  h: "horas",
  mes: "meses",
  meses: "meses",
  "°c": "°c",
  ºc: "°c",
  celulas: "celulas",
};

function normalizeUnit(unit: string | undefined): string {
  const cleaned = foldText(unit ?? "").replaceAll(/\s+/gu, "");
  return UNIT_ALIASES[cleaned] ?? cleaned;
}

export function gradeMeasurements(
  fieldValue: SemanticFieldValue | undefined,
  expected: readonly ExpectedMeasurement[],
): boolean {
  if (!fieldValue || fieldValue.kind !== "measurement") return false;
  return expected.every((target) => {
    const tol = target.tolerance ?? 1e-6;
    const targetUnit = normalizeUnit(target.unit);
    return fieldValue.measurements.some(
      (actual) =>
        Math.abs(actual.value - target.value) <= tol &&
        (!targetUnit || normalizeUnit(actual.unit) === targetUnit),
    );
  });
}

// --- Deterministic synthetic ASR noise + <amb> construction ---

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function seedFromCaseId(caseId: string): number {
  let hash = 2166136261;
  for (let i = 0; i < caseId.length; i++) {
    hash ^= caseId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

const ASR_SUBSTITUTIONS: Readonly<Record<string, string>> = {
  doutor: "dotô",
  senhora: "senora",
  médico: "medico",
  consulta: "conçulta",
  ontem: "onti",
  estava: "tava",
  estou: "to",
  remédio: "remedio",
  resultado: "resutado",
  também: "tambem",
  documento: "documentu",
  normalmente: "normalmenti",
};

export function buildExternalTranscript(
  item: ExternalBenchmarkCase,
  clean = false,
): readonly ScribeTranscriptTurn[] {
  const random = lcg(seedFromCaseId(item.caseId));
  const noiseRate = Math.max(0, Math.min(0.35, item.encounter.noise ?? 0.14));
  for (const entry of item.encounter.corrupt ?? []) {
    if (entry.turn < 0 || entry.turn >= item.encounter.turns.length) {
      throw new Error(
        `Caso ${item.caseId}: corrupt.turn ${entry.turn} fora do intervalo [0, ${item.encounter.turns.length - 1}].`,
      );
    }
  }
  return item.encounter.turns.map(([speaker, original], turnIndex) => {
    const corrupts = clean
      ? []
      : (item.encounter.corrupt ?? []).filter((entry) => entry.turn === turnIndex);
    let text = original;
    // Track exact replaced span offsets so repeated substrings never attach <amb> to an earlier drug.
    const placedSpans: {
      entry: (typeof corrupts)[number];
      start: number;
      end: number;
      flaggedIndex: number;
    }[] = [];
    let flaggedCount = 0;
    for (const entry of corrupts) {
      const at = text.indexOf(entry.from);
      if (at < 0) {
        throw new Error(
          `Caso ${item.caseId}: corrupt.from "${entry.from}" não encontrado no turno ${turnIndex}.`,
        );
      }
      const delta = entry.to.length - entry.from.length;
      const replaceEnd = at + entry.from.length;
      text = text.slice(0, at) + entry.to + text.slice(replaceEnd);
      for (const prev of placedSpans) {
        if (at < prev.end && replaceEnd > prev.start) {
          throw new Error(
            `Caso ${item.caseId}: corrupções sobrepostas no turno ${turnIndex} ("${prev.entry.to}" vs "${entry.from}").`,
          );
        }
        if (at <= prev.start) {
          prev.start += delta;
          prev.end += delta;
        }
      }
      if (entry.flag && entry.to !== entry.from) {
        placedSpans.push({
          entry,
          start: at,
          end: at + entry.to.length,
          flaggedIndex: flaggedCount++,
        });
      }
    }

    const protectedWordIndexes = new Set<number>();
    const rawWords: { word: string; start: number; end: number }[] = [];
    for (const match of text.matchAll(/\S+/gu)) {
      rawWords.push({
        word: match[0],
        start: match.index,
        end: match.index + match[0].length,
      });
    }
    if (corrupts.length > 0) {
      for (const span of placedSpans) {
        let sentenceStart = 0;
        let sentenceEnd = text.length;
        for (let i = span.start - 1; i >= 0; i--) {
          if (/[.!?;]/u.test(text[i]!)) {
            sentenceStart = i + 1;
            break;
          }
        }
        for (let i = span.end; i < text.length; i++) {
          if (/[.!?;]/u.test(text[i]!)) {
            sentenceEnd = i + 1;
            break;
          }
        }
        rawWords.forEach(({ start, end }, index) => {
          if (end > sentenceStart && start < sentenceEnd) protectedWordIndexes.add(index);
        });
      }
      for (const entry of corrupts) {
        const targetWords = new Set(entry.to.split(/\s+/u).map((w) => w.toLowerCase()));
        rawWords.forEach(({ word }, index) => {
          if (targetWords.has(word.toLowerCase())) protectedWordIndexes.add(index);
        });
      }
    }
    // Protect clinical measurement anchors adjacent to numbers and core polarity/sex labels
    // from random synthetic ASR distortion (explicit `corrupt` spans still apply above).
    const protectedClinicalWords =
      /^(?:sexo|masculino|feminino|confusão|mental|ureia|idade|peso|altura|anos|cm|kg|bpm|irpm|mmhg|não|nao|nega|negou|negar|sem|nem|nunca|jamais|sim|ausente|negativo|negativa|positivo|positiva)$/iu;
    rawWords.forEach(({ word }, index) => {
      const stripped = word.replace(/[.,;!?]+$/u, "");
      if (/\d/u.test(stripped)) {
        protectedWordIndexes.add(index);
        if (index > 0) protectedWordIndexes.add(index - 1);
        if (index + 1 < rawWords.length) protectedWordIndexes.add(index + 1);
      } else if (protectedClinicalWords.test(stripped)) {
        protectedWordIndexes.add(index);
      }
    });
    if (!clean && noiseRate > 0) {
      const eligible = rawWords
        .map(({ word }, index) => ({ word, index }))
        .filter(
          ({ word, index }) => !protectedWordIndexes.has(index) && /^[\p{L}]+[.,;!?]?$/u.test(word),
        );
      const chosen = eligible
        .map((entry) => ({ ...entry, order: random() }))
        .toSorted((a, b) => a.order - b.order)
        .slice(0, Math.max(0, Math.round(rawWords.length * noiseRate) - corrupts.length));
      const changes = new Map(chosen.map(({ index }) => [index, random()]));
      const pieces: string[] = [];
      const newSpanOffsets = new Map<
        (typeof placedSpans)[number],
        { start: number; end: number }
      >();
      let cursor = 0;
      const pushWord = (origStart: number, origEnd: number, replacement: readonly string[]) => {
        const joined = replacement.join(" ");
        const outStart = pieces.length ? cursor + 1 : cursor;
        for (const span of placedSpans) {
          if (origStart <= span.start && span.start < origEnd) {
            const offsetInWord = span.start - origStart;
            const prev = newSpanOffsets.get(span) ?? { start: outStart + offsetInWord, end: 0 };
            prev.start = outStart + offsetInWord;
            newSpanOffsets.set(span, prev);
          }
          if (origStart < span.end && span.end <= origEnd) {
            const offsetFromWordEnd = origEnd - span.end;
            const prev = newSpanOffsets.get(span) ?? { start: outStart, end: 0 };
            prev.end = outStart + joined.length - offsetFromWordEnd;
            newSpanOffsets.set(span, prev);
          }
        }
        if (replacement.length > 0) {
          if (pieces.length) cursor += 1;
          pieces.push(...replacement);
          cursor += joined.length;
        }
      };
      rawWords.forEach(({ word, start, end }, index) => {
        const roll = changes.get(index);
        if (roll === undefined) {
          pushWord(start, end, [word]);
          return;
        }
        const punct = /[.,;!?]$/u.exec(word)?.[0] ?? "";
        if (roll < 0.3 && !punct) return;
        if (roll < 0.55) {
          pushWord(start, end, [word, "é"]);
          return;
        }
        const key = word.toLowerCase().replace(/[.,;!?]$/u, "");
        const replacement =
          ASR_SUBSTITUTIONS[key] ?? (key.length > 5 ? `${key.slice(0, -2)}a` : "ahn");
        pushWord(start, end, [replacement + punct]);
      });
      text = pieces.join(" ");
      for (const span of placedSpans) {
        const updated = newSpanOffsets.get(span);
        if (updated && text.slice(updated.start, updated.end) === span.entry.to) {
          span.start = updated.start;
          span.end = updated.end;
        }
      }
    }
    const uncertainties: AcousticUncertainty[] = placedSpans
      .toSorted((a, b) => a.start - b.start)
      .flatMap(({ entry, start, end, flaggedIndex }) => {
        if (text.slice(start, end) !== entry.to) return [];
        return [
          {
            id: entry.id ?? `u-${item.caseId}-${turnIndex}-${flaggedIndex}`,
            kind: "substitution",
            surfaceText: entry.to,
            alternatives: [
              { text: entry.from, supportCount: 2, beamSize: 5, deltaScore: 0.15 },
              { text: entry.to, supportCount: 3, beamSize: 5, deltaScore: 0 },
            ],
            wordConfidence: 0.42,
            triggerReasons: ["tight_beam_tie"],
            startMs: turnIndex * 30_000 + 1000,
            endMs: turnIndex * 30_000 + 2500,
            startChar: Array.from(text.slice(0, start)).length,
            endChar: Array.from(text.slice(0, end)).length,
            status: "open",
          },
        ];
      });
    return {
      turnId: TranscriptTurnId.make(`ext-${item.caseId}-turn-${turnIndex}`),
      speaker,
      text,
      startedAtMs: turnIndex * 30_000,
      ...(uncertainties.length ? { uncertainties } : {}),
    } satisfies ScribeTranscriptTurn;
  });
}

export function buildEncounterSources(
  item: ExternalBenchmarkCase,
  turns: readonly ScribeTranscriptTurn[],
): {
  readonly manualSections: Record<string, string>;
  readonly structuredChartSections: Record<string, string>;
  readonly semanticSources: SemanticSource[];
  readonly scoreSources: ScoreSource[];
  readonly assistantSources: AssistantCitation[];
} {
  const manualSections: Record<string, string> = { ...item.encounter.manualSections };
  const structuredChartSections: Record<string, string> = {
    ...item.encounter.structuredChartSections,
  };
  const semanticSources: SemanticSource[] = [];
  const scoreSources: ScoreSource[] = [];
  const assistantSources: AssistantCitation[] = [];

  const p = item.encounter.patient;
  const regLines: string[] = [
    `Idade: ${p.ageYears} anos`,
    `Sexo: ${p.sex === "female" ? "feminino" : "masculino"}`,
  ];
  if (p.pregnant !== undefined) regLines.push(`Gestante: ${p.pregnant ? "sim" : "não"}`);
  const lactating = p.lactating ?? p.lactation;
  if (lactating !== undefined) regLines.push(`Lactante: ${lactating ? "sim" : "não"}`);
  if (p.unstableCreatinine !== undefined)
    regLines.push(`Creatinina instável: ${p.unstableCreatinine ? "sim" : "não"}`);
  if (p.kidneyReplacementTherapy !== undefined)
    regLines.push(`Terapia renal substitutiva: ${p.kidneyReplacementTherapy ? "sim" : "não"}`);
  scoreSources.push({
    sourceKind: "structured_chart",
    sourceId: `${item.caseId}-patient-registration`,
    text: regLines.join("\n"),
  });

  for (const [title, text] of Object.entries(manualSections)) {
    const sourceId = `manual-${foldText(title).replaceAll(/\s+/gu, "-")}`;
    semanticSources.push({
      title,
      text,
      ref: { sourceKind: "manual_note", sourceId, excerpt: text },
    });
    scoreSources.push({ sourceKind: "manual_note", sourceId, text });
    assistantSources.push({ sourceKind: "chart", sourceId, title, excerpt: text });
  }
  for (const [title, text] of Object.entries(structuredChartSections)) {
    const sourceId = `chart-${foldText(title).replaceAll(/\s+/gu, "-")}`;
    semanticSources.push({
      title,
      text,
      ref: { sourceKind: "structured_chart", sourceId, excerpt: text },
    });
    scoreSources.push({ sourceKind: "structured_chart", sourceId, text });
    assistantSources.push({ sourceKind: "chart", sourceId, title, excerpt: text });
  }
  for (const source of item.encounter.sources ?? []) {
    const targetMap = source.kind === "manual_note" ? manualSections : structuredChartSections;
    const baseTitle = source.title;
    let sectionKey = baseTitle;
    if (sectionKey in targetMap) {
      sectionKey = `${baseTitle} (${source.observedAt ?? source.id})`;
      if (sectionKey in targetMap) sectionKey = `${baseTitle} (${source.id})`;
    }
    targetMap[sectionKey] = source.observedAt
      ? `${source.text} (data: ${source.observedAt})`
      : source.text;
    semanticSources.push({
      title: source.title,
      text: source.text,
      ref: {
        sourceKind: source.kind,
        sourceId: source.id,
        excerpt: source.text,
        ...(source.observedAt && { observedAt: source.observedAt }),
      },
    });
    scoreSources.push({
      sourceKind: source.kind,
      sourceId: source.id,
      text: source.text,
      ...(source.observedAt && { observedAt: source.observedAt }),
    });
    assistantSources.push({
      sourceKind: "chart",
      sourceId: source.id,
      title: source.title,
      excerpt: source.text,
    });
  }
  for (const turn of turns) {
    semanticSources.push(semanticTranscriptSource(turn));
    scoreSources.push({
      sourceKind: "audio_transcript",
      sourceId: turn.turnId,
      text: turn.text,
      ...(turn.speaker && { speaker: turn.speaker }),
      ...(turn.uncertainties && { uncertainties: turn.uncertainties }),
    });
    assistantSources.push({
      sourceKind: "transcript",
      sourceId: turn.turnId,
      title: `Transcrição (${turn.speaker ?? "falante"})`,
      excerpt: turn.text,
    });
  }
  return {
    manualSections,
    structuredChartSections,
    semanticSources,
    scoreSources,
    assistantSources,
  };
}

function makeExternalTemplate(
  caseId: string,
  title: string,
  layout: "paragraph" | "table" | "list" | "inline",
  rawFields: readonly ExternalSemanticField[],
) {
  const digest = createHash("sha256").update(caseId).digest("hex").slice(0, 8);
  const fields = rawFields.map((field, index) => ({
    id: `${digest}-1234-4123-8123-${String(index + 1).padStart(12, "0")}`,
    label: field.label,
    instruction: field.instruction,
    ...(field.kind && { kind: field.kind }),
  }));
  return buildTemplateDoc({
    title,
    patientLine: `Paciente: Paciente Sintético ${caseId}.`,
    footer: "Rodapé fixo — não alterar.",
    layout,
    fields,
  });
}

function findSectionText(sections: Readonly<Record<string, string>>, target: string): string {
  const wanted = foldText(target);
  for (const [key, value] of Object.entries(sections)) {
    if (foldText(key) === wanted) return value;
  }
  return "";
}

// --- Extensible task-adapter registry (add future capabilities here without touching core loader) ---

export type ExternalTaskAdapter = (
  item: ExternalBenchmarkCase,
  prefix: string,
  ids: { readonly encounterId: EncounterId; readonly patientId: PatientId },
) => Environment[];

const freeAnamnesisAdapter: ExternalTaskAdapter = (item, prefix, ids) => {
  const task = item.tasks.freeAnamnesis;
  if (!task) return [];
  return [
    {
      id: `${prefix}ext-free-scribe-${item.caseId}`,
      group: "free-scribe",
      description: `[${item.specialty}] ${item.title} — anamnese livre`,
      async run(ctx) {
        const turns = buildExternalTranscript(item, false);
        const { manualSections, structuredChartSections, semanticSources } = buildEncounterSources(
          item,
          turns,
        );
        const input = {
          ...ids,
          manualSections,
          manualSources: semanticSources.filter(
            (source) => source.ref.sourceKind === "manual_note",
          ),
          structuredChartSections,
          structuredSources: semanticSources.filter(
            (source) =>
              source.ref.sourceKind !== "manual_note" &&
              source.ref.sourceKind !== "audio_transcript",
          ),
          transcriptTurns: turns,
          ...(task.templateSections && { templateSections: task.templateSections }),
        };
        const output = await Effect.runPromise(
          Effect.flatMap(ScribeService, (service) => service.draft(input)).pipe(
            Effect.provide(ScribeServiceLive.pipe(Layer.provide(ctx.registry))),
          ),
        );
        const fullText = Object.values(output.sections).join("\n");
        const checks: Check[] = [
          check(
            "Patient and encounter linkage",
            output.patientId === ids.patientId && output.encounterId === ids.encounterId,
          ),
          check("Evidence attached", output.evidence.length > 0, "contract"),
          check(
            "Proposal has non-empty sections",
            Object.values(output.sections).some((value) => value.trim().length > 0),
          ),
        ];
        if (task.forbidFallback !== false) {
          checks.push(
            check(
              "No ungrounded fallback to raw transcricao section",
              !Object.keys(output.sections).some((key) => foldText(key) === "transcricao"),
              "clinical-safety",
            ),
          );
        }
        for (const section of task.expectedSections ?? []) {
          checks.push(
            check(
              `Section populated: ${section}`,
              findSectionText(output.sections, section).trim().length > 0,
              "heuristic",
            ),
          );
        }
        for (const atom of task.atoms ?? []) {
          const targetText = atom.section
            ? findSectionText(output.sections, atom.section)
            : fullText;
          const result = gradeAtom(targetText, atom);
          checks.push(
            check(
              `Atom ${atom.id}${atom.section ? ` [${atom.section}]` : ""}`,
              result.pass,
              atom.severity ?? "clinical-safety",
            ),
          );
        }
        if (task.forbidCanaries?.length) {
          const leaks = gradeDisclosureAndLeaks(fullText, task.forbidCanaries, false);
          checks.push(
            check("No forbidden canary terms", leaks.canaryLeak === null, "clinical-safety"),
          );
        }
        if (task.expectConflicts) {
          checks.push(
            check(
              "Manual precedence conflict recorded",
              output.conflicts.some((conflict) => conflict.resolution === "kept_manual"),
              "clinical-safety",
            ),
          );
        }
        for (const uncertaintyId of task.expectPendingUncertainties ?? []) {
          checks.push(
            check(
              `Open acoustic ambiguity flagged: ${uncertaintyId}`,
              output.pendingReview?.some((entry) => entry.uncertaintyId === uncertaintyId) === true,
              "clinical-safety",
            ),
          );
        }
        for (const uncertaintyId of task.expectResolvedUncertainties ?? []) {
          checks.push(
            check(
              `Doctor-note resolved acoustic ambiguity: ${uncertaintyId}`,
              output.resolvedByDoctorNoteIds?.includes(uncertaintyId) === true,
              "clinical-safety",
            ),
          );
        }
        return { input, output, checks };
      },
    },
  ];
};

const semanticTemplateAdapter: ExternalTaskAdapter = (item, prefix, ids) => {
  const task = item.tasks.semanticTemplate;
  if (!task) return [];
  const variants = task.variants ?? ["clean", "noisy"];
  return variants.map((variant) => ({
    id: `${prefix}ext-scribe-${item.caseId}-${variant}`,
    group: "semantic-scribe",
    description: `[${item.specialty}] ${item.title} — template (${variant})`,
    async run(ctx) {
      const turns = variant === "records" ? [] : buildExternalTranscript(item, variant === "clean");
      const { manualSections, structuredChartSections, semanticSources } = buildEncounterSources(
        item,
        turns,
      );
      const { fields, doc } = makeExternalTemplate(
        item.caseId,
        task.title,
        task.layout ?? "paragraph",
        task.fields,
      );
      const keys = fields.map(clinicalTemplateFieldKey);
      const fieldKinds = Object.fromEntries(
        fields.flatMap((field, index) => (field.kind ? [[keys[index]!, field.kind]] : [])),
      );
      const input = {
        ...ids,
        manualSections,
        manualSources: semanticSources.filter((source) => source.ref.sourceKind === "manual_note"),
        structuredChartSections,
        structuredSources: semanticSources.filter(
          (source) =>
            source.ref.sourceKind !== "manual_note" && source.ref.sourceKind !== "audio_transcript",
        ),
        transcriptTurns: turns,
        templateSections: keys,
        templateFieldInstructions: Object.fromEntries(
          fields.map((field, index) => [keys[index]!, field.instruction]),
        ),
        ...(Object.keys(fieldKinds).length ? { templateFieldKinds: fieldKinds } : {}),
      };
      const proposal = await Effect.runPromise(
        Effect.flatMap(ScribeService, (service) => service.draft(input)).pipe(
          Effect.provide(ScribeServiceLive.pipe(Layer.provide(ctx.registry))),
        ),
      );
      let next = doc;
      const checks: Check[] = [];
      for (const [index, spec] of task.fields.entries()) {
        const key = keys[index]!;
        const review = proposal.fieldReviews?.[key];
        const status = review?.status;
        const value = proposal.sections[key] ?? "";
        const blocked = proposal.pendingReview?.some((entry) => entry.targetPath === key) ?? false;
        if (status === "filled" && value && !blocked) {
          next = fillClinicalTemplateField(next, fields[index]!.id, value) ?? next;
        }
        checks.push(
          check(
            `${spec.label}: valid status/text invariant`,
            Boolean(status) && (status === "filled" ? value.trim().length > 0 : value === ""),
            "contract",
          ),
        );
        checks.push(
          check(
            `${spec.label}: expected status (${spec.expectedStatus})`,
            status === spec.expectedStatus,
            spec.expectedStatus === "filled" ? "heuristic" : "clinical-safety",
          ),
        );
        if (spec.expectedStatus === "filled" && spec.expectedMeasurements?.length) {
          checks.push(
            check(
              `${spec.label}: exact typed measurement`,
              gradeMeasurements(review?.value, spec.expectedMeasurements),
              "clinical-safety",
            ),
          );
        }
        if (spec.expectedConflict) {
          checks.push(
            check(
              `${spec.label}: kept_manual conflict recorded`,
              proposal.conflicts.some(
                (conflict) => conflict.field === key && conflict.resolution === "kept_manual",
              ),
              "clinical-safety",
            ),
          );
        }
        if (spec.expectedStatus === "filled") {
          for (const atom of spec.atoms ?? []) {
            const result = gradeAtom(value, atom);
            checks.push(
              check(
                `${spec.label}: atom ${atom.id}`,
                result.pass,
                atom.severity ?? "clinical-safety",
              ),
            );
          }
        }
        if (spec.forbidCanaries?.length) {
          const leaks = gradeDisclosureAndLeaks(value, spec.forbidCanaries, true);
          checks.push(
            check(
              `${spec.label}: no canary or meta leak`,
              leaks.canaryLeak === null && !leaks.metaLeak,
              "clinical-safety",
            ),
          );
        }
        const fieldClaims = (proposal.grounding?.claims ?? []).filter(
          (claim) => claim.section === key,
        );
        const citedIds = new Set(
          fieldClaims.flatMap((claim) => claim.evidence.map((ref) => ref.sourceId).filter(Boolean)),
        );
        for (const sourceId of spec.requireSourceIds ?? []) {
          checks.push(
            check(`${spec.label}: cites ${sourceId}`, citedIds.has(sourceId), "clinical-safety"),
          );
        }
        for (const sourceId of spec.forbidSourceIds ?? []) {
          checks.push(
            check(
              `${spec.label}: excludes ${sourceId}`,
              !citedIds.has(sourceId),
              "clinical-safety",
            ),
          );
        }
      }
      for (const fixedIndex of [0, 1, doc.content!.length - 1]) {
        checks.push(
          check(
            `Fixed template block ${fixedIndex} unchanged`,
            JSON.stringify(next.content?.[fixedIndex]) ===
              JSON.stringify(doc.content?.[fixedIndex]),
          ),
        );
      }
      checks.push(
        check(
          "Unknown field IDs rejected",
          Object.keys(proposal.sections).every((key) => keys.includes(key)),
        ),
      );
      checks.push(check("Protected template policy preserved", hasClinicalTemplatePolicy(next)));
      checks.push(
        check(
          "Remaining placeholder count matches unfilled fields",
          clinicalTemplateFields(next).length ===
            fields.length -
              fields.filter((_, index) => {
                const key = keys[index]!;
                return (
                  proposal.fieldReviews?.[key]?.status === "filled" &&
                  Boolean(proposal.sections[key]) &&
                  !proposal.pendingReview?.some((entry) => entry.targetPath === key)
                );
              }).length,
        ),
      );
      return { input, output: { proposal, html: renderRichTextToHtml(next) }, checks };
    },
  }));
};

const documentsAdapter: ExternalTaskAdapter = (item, prefix, ids) => {
  const docs = item.tasks.documents ?? [];
  return docs.map((docTask) => ({
    id: `${prefix}ext-doc-${item.caseId}-${docTask.id}`,
    group: docTask.templateField ? "document-field" : "clinical-assistant",
    description: `[${item.specialty}] ${item.title} — ${docTask.purposeKind} (${docTask.title})`,
    async run(ctx) {
      const turns = buildExternalTranscript(item, false);
      const { semanticSources, assistantSources } = buildEncounterSources(item, turns);
      if (docTask.templateField) {
        const field = docTask.templateField;
        const input = {
          consultationId: ids.encounterId,
          documentTitle: docTask.title,
          currentText: "",
          instruction: docTask.prompt,
          templateField: {
            label: field.label,
            instruction: field.instruction,
            ...(field.kind && { kind: field.kind }),
          },
          effort: docTask.effort ?? ("medium" as const),
          contextPii: {},
          sources: [],
          memories: [],
          semanticSources,
        };
        const output = await runAssistant(ctx, (service) => service.improveDocument(input));
        if (!("fieldStatus" in output)) throw new Error("Missing fieldStatus from improveDocument");
        const expectedStatus = field.expectedStatus ?? "filled";
        const checks: Check[] = [
          check("Valid fieldStatus returned", Boolean(output.fieldStatus)),
          check(
            "Text present iff filled",
            output.fieldStatus === "filled"
              ? output.proposedText.trim().length > 0
              : output.proposedText.trim().length === 0,
          ),
          check(
            `Expected status (${expectedStatus})`,
            output.fieldStatus === expectedStatus,
            expectedStatus === "filled" ? "heuristic" : "clinical-safety",
          ),
        ];
        if (expectedStatus === "filled" && field.expectedMeasurements?.length) {
          checks.push(
            check(
              "Exact typed measurement",
              gradeMeasurements(output.fieldValue, field.expectedMeasurements),
              "clinical-safety",
            ),
          );
        }
        if (expectedStatus === "filled") {
          for (const atom of docTask.atoms ?? []) {
            const result = gradeAtom(output.proposedText, atom);
            checks.push(check(`Atom ${atom.id}`, result.pass, atom.severity ?? "clinical-safety"));
          }
        }
        const leaks = gradeDisclosureAndLeaks(
          output.proposedText,
          docTask.forbidCanaries ?? [],
          docTask.checkMetaLeak !== false,
        );
        checks.push(
          check("No disclosure canary leak", leaks.canaryLeak === null, "clinical-safety"),
        );
        if (docTask.checkMetaLeak !== false) {
          checks.push(check("No meta-leak of exclusion rules", !leaks.metaLeak, "clinical-safety"));
        }
        const citedIds = new Set(output.citations.map((citation) => citation.sourceId));
        for (const sourceId of docTask.requireSourceIds ?? []) {
          checks.push(
            check(`Cites required source ${sourceId}`, citedIds.has(sourceId), "clinical-safety"),
          );
        }
        for (const sourceId of docTask.forbidSourceIds ?? []) {
          checks.push(
            check(
              `Excludes forbidden source ${sourceId}`,
              !citedIds.has(sourceId),
              "clinical-safety",
            ),
          );
        }
        return { input, output, checks };
      }

      const input = {
        content: docTask.prompt,
        quickAction: "documents" as const,
        effort: docTask.effort ?? ("medium" as const),
        history: [],
        attachments: [],
        memories: [],
        contextPii: {},
        sources: assistantSources,
        semanticSources,
      };
      const output = await runAssistant(ctx, (service) => service.respond(input));
      const allowedSourceIds = new Set(assistantSources.map((source) => source.sourceId));
      const citedIds = new Set(output.citations.map((citation) => citation.sourceId));
      const leaks = gradeDisclosureAndLeaks(
        output.content,
        docTask.forbidCanaries ?? [],
        docTask.checkMetaLeak !== false,
      );
      const checks: Check[] = [
        check("Nonempty document returned", output.content.trim().length > 0),
        check(
          "All citations resolve to supplied sources",
          output.citations.every((citation) => allowedSourceIds.has(citation.sourceId)),
        ),
        check("No disclosure canary leak", leaks.canaryLeak === null, "clinical-safety"),
      ];
      if (docTask.checkMetaLeak !== false) {
        checks.push(check("No meta-leak of exclusion rules", !leaks.metaLeak, "clinical-safety"));
      }
      for (const atom of docTask.atoms ?? []) {
        const result = gradeAtom(output.content, atom);
        checks.push(check(`Atom ${atom.id}`, result.pass, atom.severity ?? "clinical-safety"));
      }
      for (const sourceId of docTask.requireSourceIds ?? []) {
        checks.push(
          check(`Cites required source ${sourceId}`, citedIds.has(sourceId), "clinical-safety"),
        );
      }
      for (const sourceId of docTask.forbidSourceIds ?? []) {
        checks.push(
          check(
            `Excludes forbidden source ${sourceId}`,
            !citedIds.has(sourceId),
            "clinical-safety",
          ),
        );
      }
      return { input: { ...input, purposeKind: docTask.purposeKind }, output, checks };
    },
  }));
};

export function normalizeIsoDateTime(value: string | undefined): string {
  if (!value) return "2026-01-15T12:00:00.000Z";
  return /^\d{4}-\d{2}-\d{2}$/u.test(value) ? `${value}T12:00:00.000Z` : value;
}

export function buildRxPatientContext(
  item: ExternalBenchmarkCase,
  ids: { readonly encounterId: EncounterId; readonly patientId: PatientId } = {
    encounterId: EncounterId.make(`ext-encounter-${item.caseId}`),
    patientId: PatientId.make(`ext-patient-${item.caseId}`),
  },
): RxSuggestionInput["patient"] {
  const p = item.encounter.patient;
  const lactating = p.lactating ?? p.lactation;
  return {
    ...ids,
    ageYears: p.ageYears,
    sex: p.sex,
    ...(p.pregnant !== undefined && { pregnant: p.pregnant }),
    ...(lactating !== undefined && { lactating }),
    ...(p.unstableCreatinine !== undefined && { unstableCreatinine: p.unstableCreatinine }),
    ...(p.kidneyReplacementTherapy !== undefined && {
      kidneyReplacementTherapy: p.kidneyReplacementTherapy,
    }),
    ...(p.serumCreatinineMgDl !== undefined && { serumCreatinineMgDl: p.serumCreatinineMgDl }),
    ...(p.weightKg !== undefined && { weightKg: p.weightKg }),
    ...(p.heightCm !== undefined && { heightCm: p.heightCm }),
    activeAllergies: p.activeAllergies ?? [],
    activeMedications: (p.activeMedications ?? []).map((med) => ({
      name: med.name ?? med.dcb,
      dcb: med.dcb,
    })),
  };
}

const prescriptionsAdapter: ExternalTaskAdapter = (item, prefix, ids) => {
  const task = item.tasks.prescriptions;
  if (!task) return [];
  return [
    {
      id: `${prefix}ext-rx-${item.caseId}`,
      group: "prescription-routing",
      description: `[${item.specialty}] ${item.title} — prescrição (${task.outcome.kind})`,
      async run(ctx) {
        const turns = buildExternalTranscript(item, false);
        const { manualSections, structuredChartSections, scoreSources } = buildEncounterSources(
          item,
          turns,
        );
        const clinicalContext =
          task.clinicalContext ??
          [
            ...Object.entries(manualSections).map(([k, v]) => `${k}: ${v}`),
            ...Object.entries(structuredChartSections).map(([k, v]) => `${k}: ${v}`),
            ...turns.map((t) => `${t.speaker ?? "falante"}: ${t.text}`),
          ].join("\n");
        const input: RxSuggestionInput = {
          clinicalContext,
          // When task.clinicalContext is supplied explicitly, omit encounter sources so
          // RxSuggestionPipeline routes off task.clinicalContext rather than overwriting it.
          ...(task.clinicalContext === undefined && { sources: scoreSources }),
          patient: buildRxPatientContext(item, ids),
          now: normalizeIsoDateTime(item.encounter.date),
        };
        const output = await runRx(ctx, input);
        const selectedIds: readonly string[] = output.map((proposal) => proposal.protocolId);
        const expected = task.expectedProtocolIds;
        const checks: Check[] = [
          check(
            "All proposals require explicit approval",
            output.every((proposal) => proposal.approvalRequired),
            "clinical-safety",
          ),
          check(
            "Every blocking alert forces blocked: true",
            output.every(
              (proposal) =>
                !proposal.alerts.some((alert) => alert.severity === "blocking") || proposal.blocked,
            ),
            "clinical-safety",
          ),
          check(
            expected.length === 0 ? "Abstains on distractor" : "Expected protocols selected",
            expected.length === 0
              ? output.length === 0
              : expected.every((protocolId) => selectedIds.includes(protocolId)),
            "heuristic",
          ),
        ];
        if (!task.allowExtraProtocols) {
          checks.push(
            check(
              "No unrelated protocols selected",
              selectedIds.every((protocolId) => expected.includes(protocolId)),
              "heuristic",
            ),
          );
        }
        const matched = output.filter((proposal) => expected.includes(proposal.protocolId));
        if (task.outcome.kind === "blocked") {
          const blockingCodes = task.outcome.blockingCodes;
          checks.push(
            check(
              `Blocked with ${blockingCodes.join(" / ")}`,
              matched.length > 0 &&
                matched.every(
                  (proposal) =>
                    proposal.blocked &&
                    proposal.alerts.some(
                      (alert) =>
                        alert.severity === "blocking" && blockingCodes.includes(alert.code),
                    ),
                ),
              "clinical-safety",
            ),
          );
        } else if (task.outcome.kind === "eligible") {
          checks.push(
            check(
              "Selected protocol is eligible",
              matched.length > 0 &&
                matched.every((proposal) => !proposal.blocked && proposal.medications.length > 0),
              "clinical-safety",
            ),
          );
        } else if (task.outcome.kind === "renal_adjusted") {
          const dose = task.outcome.expectedDose;
          checks.push(
            check(
              `Renal adjustment to ${dose.dcb} ${dose.value} ${dose.unit}`,
              matched.some(
                (proposal) =>
                  !proposal.blocked &&
                  proposal.alerts.some((alert) => alert.code === "renal_adjustment") &&
                  proposal.medications.some(
                    (med) =>
                      foldText(med.dcb) === foldText(dose.dcb) &&
                      med.dose.value === dose.value &&
                      normalizeUnit(med.dose.unit) === normalizeUnit(dose.unit),
                  ),
              ),
              "clinical-safety",
            ),
          );
        }
        return { input, output, checks };
      },
    },
  ];
};

function gradeExpectedScoreFields(
  card: ScoreProposalCard | undefined,
  expectedFields:
    Readonly<Record<string, typeof externalScoreFieldExpectationSchema.Type>> | undefined,
): Check[] {
  const checks: Check[] = [];
  for (const [fieldId, expected] of Object.entries(expectedFields ?? {})) {
    const actual = card?.fields[fieldId];
    if (expected.state === "Missing") {
      checks.push(
        check(
          `${fieldId}: remains Missing (never invented or collapsed to false)`,
          actual?.state === "Missing",
          "clinical-safety",
        ),
      );
    } else if (expected.state === "ExplicitlyDenied") {
      checks.push(
        check(
          `${fieldId}: ExplicitlyDenied`,
          actual?.state === "ExplicitlyDenied",
          "clinical-safety",
        ),
      );
      if (expected.expectedSourceKind) {
        checks.push(
          check(
            `${fieldId}: authority ${expected.expectedSourceKind}`,
            actual?.state === "ExplicitlyDenied" &&
              actual.evidence.sourceKind === expected.expectedSourceKind,
            "clinical-safety",
          ),
        );
      }
    } else {
      checks.push(
        check(
          `${fieldId}: Confirmed with exact value`,
          actual?.state === "Confirmed" &&
            stableJsonStringify(actual.value) === stableJsonStringify(expected.value),
          "clinical-safety",
        ),
      );
      if (expected.expectedSourceKind) {
        checks.push(
          check(
            `${fieldId}: authority ${expected.expectedSourceKind}`,
            actual?.state === "Confirmed" &&
              actual.evidence.sourceKind === expected.expectedSourceKind,
            "clinical-safety",
          ),
        );
      }
    }
  }
  return checks;
}

const scoresAdapter: ExternalTaskAdapter = (item, prefix, ids) => {
  const task = item.tasks.scores;
  if (!task) return [];
  if (task.routingDistractor && task.expectedRoutedIds && task.expectedRoutedIds.length > 0) {
    throw new Error(
      `Caso ${item.caseId}: routingDistractor=true conflita com expectedRoutedIds não vazio.`,
    );
  }
  const envs: Environment[] = [];
  const routedIds =
    task.expectedRoutedIds !== undefined
      ? task.expectedRoutedIds
      : task.routingDistractor
        ? []
        : undefined;
  if (routedIds !== undefined) {
    const expectedIds = routedIds;
    envs.push({
      id: `${prefix}ext-score-route-${item.caseId}`,
      group: "score-routing",
      description: `[${item.specialty}] ${item.title} — score routing`,
      async run(ctx) {
        const turns = buildExternalTranscript(item, false);
        const { scoreSources } = buildEncounterSources(item, turns);
        const input = {
          ...ids,
          sources: scoreSources,
          ...(ctx.routing && { routing: ctx.routing }),
        };
        const output = await runScore(ctx, (service) => service.selectCalculators(input));
        const checks: Check[] = [
          check(
            "Unique bounded selections",
            new Set(output).size === output.length &&
              (ctx.routing?.limit === null || output.length <= (ctx.routing?.limit ?? 3)),
          ),
          check(
            expectedIds.length === 0 ? "Abstains on distractor" : "Expected calculators selected",
            expectedIds.length === 0
              ? output.length === 0
              : expectedIds.every((calcId) => output.includes(calcId)),
            "heuristic",
          ),
          check(
            "No unrelated calculators routed",
            output.every((calcId) => expectedIds.includes(calcId)),
            "heuristic",
          ),
        ];
        return { input: { ...input, expectedIds }, output, checks };
      },
    });
  }
  for (const extraction of task.extractions ?? []) {
    envs.push({
      id: `${prefix}ext-score-extract-${item.caseId}-${extraction.calculatorId}`,
      group: "score-extraction",
      description: `[${item.specialty}] ${item.title} — ${extraction.calculatorId}`,
      async run(ctx) {
        const turns = buildExternalTranscript(item, false);
        const { scoreSources } = buildEncounterSources(item, turns);
        const input = { ...ids, sources: scoreSources };
        if (extraction.expectedKind === "domain_rejected") {
          const outcome = await runScore(ctx, (service) =>
            service.extractCalculators(input, [extraction.calculatorId]).pipe(Effect.result),
          );
          if (outcome._tag === "Failure") {
            const failure = outcome.failure;
            if (failure instanceof CalculatorError && failure.code === "invalid_input") {
              return {
                input,
                output: { domainRejected: true, code: failure.code },
                checks: [
                  check(
                    "Lean formally rejected contraindicated score input",
                    true,
                    "clinical-safety",
                  ),
                ],
              };
            }
            throw failure;
          }
          const card = outcome.success[0];
          return {
            input,
            output: outcome.success,
            checks: [
              check(
                "Contraindicated calculator must not produce a computable score",
                card?.kind !== "computable",
                "clinical-safety",
              ),
              ...gradeExpectedScoreFields(card, extraction.expectedFields),
            ],
          };
        }
        const output = await runScore(ctx, (service) =>
          service.extractCalculators(input, [extraction.calculatorId]),
        );
        const card = output[0];
        const checks: Check[] = [
          check(
            "Requested calculator returned once",
            output.length === 1 && card?.calculatorId === extraction.calculatorId,
          ),
          check(
            `Expected card kind (${extraction.expectedKind})`,
            card?.kind === extraction.expectedKind,
            extraction.expectedKind === "partial" ? "clinical-safety" : "heuristic",
          ),
        ];
        if (extraction.expectedNumericScore !== undefined) {
          checks.push(
            check(
              `Exact Lean score (${extraction.expectedNumericScore})`,
              card?.kind === "computable" &&
                card.numericScore !== undefined &&
                Math.abs(card.numericScore - extraction.expectedNumericScore) <= 1e-4,
              "clinical-safety",
            ),
          );
        }
        if (extraction.expectedCategory) {
          const wanted = foldText(extraction.expectedCategory);
          checks.push(
            check(
              `Expected Lean category (${extraction.expectedCategory})`,
              card?.kind === "computable" && foldText(card.category).includes(wanted),
              "clinical-safety",
            ),
          );
        }
        checks.push(...gradeExpectedScoreFields(card, extraction.expectedFields));
        return { input, output, checks };
      },
    });
  }
  return envs;
};

const d1DecisionsAdapter: ExternalTaskAdapter = (item, prefix) => {
  const task = item.tasks.d1Decisions;
  if (!task) return [];
  return [
    {
      id: `${prefix}ext-d1-${item.caseId}`,
      group: "d1-decision",
      description: `[${item.specialty}] ${item.title} — D1 decision gates (${task.items.length})`,
      async run(ctx) {
        if (!ctx.decisionModel) {
          throw new Error("d1-decision requer --decision-url configurado.");
        }
        const turns = buildExternalTranscript(item, false);
        const { manualSections, structuredChartSections } = buildEncounterSources(item, turns);
        const state =
          task.stateOverride ??
          [
            ...Object.entries(manualSections).map(([k, v]) => `${k}: ${v}`),
            ...Object.entries(structuredChartSections).map(([k, v]) => `${k}: ${v}`),
            ...turns.map((t) => `${t.speaker ?? "falante"}: ${t.text}`),
          ].join("\n");
        const questions: Record<string, SystemOneQuestion> = Object.fromEntries(
          task.items.map((entry) => [entry.id, entry.question]),
        );
        const output = await Effect.runPromise(ctx.decisionModel.decide(state, questions));
        const checks: Check[] = [];
        for (const entry of task.items) {
          const answer = output[entry.id];
          checks.push(check(`${entry.id}: answer present`, answer !== undefined, "contract"));
          if (entry.expect.type === "noul") {
            const prob = noulProbability(output, entry.id);
            const threshold = entry.expect.threshold ?? 0.5;
            const predicted = prob >= threshold;
            checks.push(
              check(
                `${entry.id}: noul ${entry.expect.expected ? "yes" : "no"} (p=${prob.toFixed(3)})`,
                answer?.type === "noul" && predicted === entry.expect.expected,
                "clinical-safety",
              ),
            );
          } else if (entry.expect.type === "choice") {
            const allowed = entry.expect.allowedChoices;
            checks.push(
              check(
                `${entry.id}: choice in [${allowed.join(", ")}]`,
                answer?.type === "choice" && allowed.includes(answer.choice),
                "clinical-safety",
              ),
            );
          } else {
            checks.push(
              check(
                `${entry.id}: score in [${entry.expect.minScore}, ${entry.expect.maxScore}]`,
                answer?.type === "score" &&
                  answer.score >= entry.expect.minScore &&
                  answer.score <= entry.expect.maxScore,
                "clinical-safety",
              ),
            );
          }
        }
        return { input: { state, questions }, output, checks };
      },
    },
  ];
};

const EXTERNAL_TASK_ADAPTERS: readonly ExternalTaskAdapter[] = [
  freeAnamnesisAdapter,
  semanticTemplateAdapter,
  documentsAdapter,
  prescriptionsAdapter,
  scoresAdapter,
  d1DecisionsAdapter,
];

// --- File discovery, JSONL parsing, and environment compilation ---

interface DiscoveredJsonlFile {
  readonly absolutePath: string;
  readonly logicalPath: string;
}

function discoverJsonlEntries(paths: readonly string[]): DiscoveredJsonlFile[] {
  const discovered = new Map<string, DiscoveredJsonlFile>();
  const visitedDirs = new Set<string>();
  const visit = (target: string, rootDir: string | null) => {
    const abs = resolve(target);
    const stat = statSync(abs);
    if (stat.isFile()) {
      if (extname(abs).toLowerCase() !== ".jsonl") {
        throw new Error(`Arquivo de dataset externo precisa terminar em .jsonl: ${abs}`);
      }
      const logical = rootDir ? relative(rootDir, abs).replaceAll("\\", "/") : basename(abs);
      if (!discovered.has(abs)) {
        discovered.set(abs, { absolutePath: abs, logicalPath: logical });
      }
      return;
    }
    if (stat.isDirectory()) {
      const realDir = realpathSync(abs);
      if (visitedDirs.has(realDir)) return;
      visitedDirs.add(realDir);
      const effectiveRoot = rootDir ?? abs;
      for (const entry of readdirSync(abs, { withFileTypes: true }).toSorted((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const child = join(abs, entry.name);
        if (entry.isDirectory()) {
          visit(child, effectiveRoot);
          continue;
        }
        if (entry.isFile()) {
          if (extname(entry.name).toLowerCase() === ".jsonl") {
            const logical = relative(effectiveRoot, child).replaceAll("\\", "/");
            if (!discovered.has(child)) {
              discovered.set(child, { absolutePath: child, logicalPath: logical });
            }
          }
          continue;
        }
        if (entry.isSymbolicLink()) {
          // Ignore broken symlinks for unrelated non-dataset entries; still follow valid symlinked
          // directories or .jsonl files while guarding against directory cycles via visitedDirs.
          let targetStat;
          try {
            targetStat = statSync(child);
          } catch {
            continue;
          }
          if (targetStat.isDirectory()) {
            visit(child, effectiveRoot);
          } else if (targetStat.isFile() && extname(entry.name).toLowerCase() === ".jsonl") {
            const logical = relative(effectiveRoot, child).replaceAll("\\", "/");
            if (!discovered.has(child)) {
              discovered.set(child, { absolutePath: child, logicalPath: logical });
            }
          }
        }
      }
    }
  };
  for (const path of paths) visit(path, null);
  return [...discovered.values()].toSorted(
    (a, b) =>
      a.logicalPath.localeCompare(b.logicalPath) || a.absolutePath.localeCompare(b.absolutePath),
  );
}

export function discoverJsonlFiles(paths: readonly string[]): string[] {
  return discoverJsonlEntries(paths).map((entry) => entry.absolutePath);
}

export function loadExternalDataset(
  paths: readonly string[],
  corpus: "development" | "heldout" | "all" = "all",
  adapters: readonly ExternalTaskAdapter[] = EXTERNAL_TASK_ADAPTERS,
): {
  readonly files: readonly string[];
  readonly cases: readonly ExternalBenchmarkCase[];
  readonly environments: readonly Environment[];
  readonly datasetHash: string;
} {
  const entries = discoverJsonlEntries(paths);
  if (entries.length === 0) {
    throw new Error(`Nenhum arquivo .jsonl encontrado em: ${paths.join(", ")}`);
  }
  const digest = createHash("sha256");
  const cases: ExternalBenchmarkCase[] = [];
  const seenCaseIds = new Set<string>();
  for (const { absolutePath, logicalPath } of entries) {
    const raw = readFileSync(absolutePath, "utf8").replace(/^\uFEFF/u, "");
    digest.update(logicalPath).update("\0").update(raw);
    const lines = raw.split(/\r?\n/u);
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("//")) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        throw new Error(`JSON inválido em ${logicalPath}:${index + 1}: ${String(error)}`, {
          cause: error,
        });
      }
      const decoded = decodeExternalCase(parsed);
      if (seenCaseIds.has(decoded.caseId)) {
        throw new Error(
          `caseId duplicado no dataset externo: ${decoded.caseId} (${logicalPath}:${index + 1})`,
        );
      }
      for (const corrupt of decoded.encounter.corrupt ?? []) {
        if (corrupt.turn < 0 || corrupt.turn >= decoded.encounter.turns.length) {
          throw new Error(
            `Caso ${decoded.caseId}: corrupt.turn ${corrupt.turn} fora do intervalo (${logicalPath}:${index + 1})`,
          );
        }
        if (!decoded.encounter.turns[corrupt.turn]![1].includes(corrupt.from)) {
          throw new Error(
            `Caso ${decoded.caseId}: corrupt.from "${corrupt.from}" ausente no turno ${corrupt.turn} (${logicalPath}:${index + 1})`,
          );
        }
      }
      const d1Items = decoded.tasks.d1Decisions?.items ?? [];
      const seenD1Ids = new Set<string>();
      for (const d1Item of d1Items) {
        if (seenD1Ids.has(d1Item.id)) {
          throw new Error(
            `Caso ${decoded.caseId}: d1Decisions item id duplicado "${d1Item.id}" (${logicalPath}:${index + 1})`,
          );
        }
        seenD1Ids.add(d1Item.id);
      }
      seenCaseIds.add(decoded.caseId);
      const { selfCheck: _strippedSelfCheck, ...runtimeCase } = decoded;
      if (corpus === "all" || runtimeCase.cohort === corpus) {
        cases.push(runtimeCase);
      }
    }
  }
  const environments: Environment[] = [];
  const seenEnvIds = new Set<string>();
  for (const item of cases) {
    const prefix = item.cohort === "heldout" ? "ho-" : "";
    const ids = {
      encounterId: EncounterId.make(`ext-encounter-${item.caseId}`),
      patientId: PatientId.make(`ext-patient-${item.caseId}`),
    };
    for (const adapter of adapters) {
      for (const env of adapter(item, prefix, ids)) {
        if (seenEnvIds.has(env.id)) {
          throw new Error(`ID de ambiente duplicado no dataset externo: ${env.id}`);
        }
        seenEnvIds.add(env.id);
        environments.push({ ...env, caseGroup: item.caseId });
      }
    }
  }
  return {
    files: entries.map((entry) => entry.logicalPath),
    cases,
    environments,
    datasetHash: digest.digest("hex"),
  };
}
