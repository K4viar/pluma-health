import { Schema } from "effect";
import { CalculatorId } from "../primitives/ids";
import { EvidenceRef } from "../primitives/provenance";
import { NonEmptyString } from "../schema";
import { isoDateTimeSchema, jsonValueSchema } from "../shared";
import type { JsonValue } from "../shared";

export const ScoreUnitSpec = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("explicit"),
    unit: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("unitless"),
  }),
  Schema.Struct({
    kind: Schema.Literal("unrecorded"),
  }),
]);
export type ScoreUnitSpec = Schema.Schema.Type<typeof ScoreUnitSpec>;

export const ScoreTraceSelector = Schema.Struct({
  key: NonEmptyString,
  value: NonEmptyString,
  origin: Schema.Literals(["explicit", "default", "engine_selected"]),
});
export type ScoreTraceSelector = Schema.Schema.Type<typeof ScoreTraceSelector>;

export const ScoreTraceInput = Schema.Struct({
  field: NonEmptyString,
  origin: Schema.Literals(["explicit", "default"]),
  value: jsonValueSchema,
  unit: ScoreUnitSpec,
  source: Schema.NullOr(EvidenceRef),
});
export type ScoreTraceInput = Schema.Schema.Type<typeof ScoreTraceInput>;

export const ScoreClinicalReviewSnapshot = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("recorded"),
    status: Schema.Literals(["pending", "approved", "limited"]),
    humanReviewConfirmed: Schema.Boolean,
    itemVersion: NonEmptyString,
    variantId: Schema.optionalKey(NonEmptyString),
    reviewedAt: Schema.optionalKey(isoDateTimeSchema),
    reviewId: Schema.optionalKey(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("unrecorded"),
  }),
]);
export type ScoreClinicalReviewSnapshot = Schema.Schema.Type<typeof ScoreClinicalReviewSnapshot>;

export const ScoreTraceResult = Schema.Struct({
  primaryValue: Schema.NullOr(Schema.Union([Schema.Finite, NonEmptyString])),
  unit: ScoreUnitSpec,
  display: NonEmptyString,
  category: NonEmptyString,
  severity: NonEmptyString,
  interpretation: NonEmptyString,
});
export type ScoreTraceResult = Schema.Schema.Type<typeof ScoreTraceResult>;

export const ScoreTrace = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  calculatorId: CalculatorId,
  calculatorName: NonEmptyString,
  variantId: NonEmptyString,
  variantLabel: NonEmptyString,
  clinicalVersion: NonEmptyString,
  engineVersion: NonEmptyString,
  engineRuntime: Schema.Literal("lean-native"),
  verificationStatus: Schema.Literals(["compiled-only", "partially-verified", "domain-verified"]),
  method: NonEmptyString,
  population: NonEmptyString,
  variantDescription: NonEmptyString,
  selectors: Schema.Array(ScoreTraceSelector),
  effectiveInputs: Schema.Array(ScoreTraceInput),
  result: ScoreTraceResult,
  clinicalReview: Schema.optional(ScoreClinicalReviewSnapshot),
});
export type ScoreTrace = Schema.Schema.Type<typeof ScoreTrace>;

export type ScoreTraceView =
  | { readonly kind: "recorded"; readonly trace: ScoreTrace }
  | { readonly kind: "historical_unrecorded" };

export function resolveScoreTraceView(score: {
  readonly trace?: ScoreTrace | undefined;
}): ScoreTraceView {
  return score.trace ? { kind: "recorded", trace: score.trace } : { kind: "historical_unrecorded" };
}

export function formatScoreUnitLabel(unit: ScoreUnitSpec): string {
  if (unit.kind === "explicit") return unit.unit;
  if (unit.kind === "unitless") return "Sem unidade (adimensional)";
  return "Unidade não registrada (histórico)";
}

export function formatScoreSelectorOrigin(origin: ScoreTraceSelector["origin"]): string {
  if (origin === "default") return "padrão do motor";
  if (origin === "engine_selected") return "selecionado pelo motor";
  return "explícito";
}

export function formatScoreClinicalReviewSnapshot(
  review: ScoreClinicalReviewSnapshot | undefined,
): string {
  if (!review || review.kind === "unrecorded") {
    return "Aprovação clínica à época não registrada";
  }
  if (review.status === "approved") {
    return review.humanReviewConfirmed
      ? `Aprovado à época (v${review.itemVersion}, revisão humana confirmada)`
      : `Aprovado à época (v${review.itemVersion})`;
  }
  if (review.status === "limited") {
    return `Uso limitado à época (v${review.itemVersion})`;
  }
  return `Pendente de revisão clínica à época (v${review.itemVersion})`;
}

export interface CanonicalEngineResult {
  readonly primaryValue: number | string | null;
  readonly numericScore: number | undefined;
  readonly unit: Exclude<ScoreUnitSpec, { readonly kind: "unrecorded" }>;
  readonly display: string;
  readonly category: string;
  readonly severity: string;
  readonly interpretation: string;
  readonly mode: string | undefined;
  readonly protocol: string | undefined;
  readonly variant: string | undefined;
}

function asPlainObject(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function finiteOrString(value: unknown): number | string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return nonEmptyString(value);
}

/**
 * Extracts the single canonical clinical representation from a Lean evaluation
 * `value` payload. Rejects failure envelopes, null/missing interpretations, and
 * malformed outputs so proposals, UI cards, writers, and vault replay enforce
 * identical semantics.
 */
export function extractCanonicalEngineResult(
  calculatorId: string,
  engineResult: unknown,
): CanonicalEngineResult | null {
  const output = asPlainObject(engineResult);
  if (!output) return null;
  if (output["ok"] === false) return null;
  if (typeof output["code"] === "string" && typeof output["reason"] === "string") return null;

  const interpretationObj = asPlainObject(output["interpretation"]);
  if (!interpretationObj) return null;
  const interpretation = nonEmptyString(interpretationObj["summary"]);
  const severity = nonEmptyString(interpretationObj["severity"]);
  if (!interpretation || !severity) return null;

  const explicitUnit = nonEmptyString(output["unit"]);
  // In Lean's SimpleClinicalResult.toJson, `unit` always describes `value` (not extraFields["score"]).
  // Using `value` when `unit` is present keeps derived-unit instruments (e.g. New Ballard / Capurro
  // gestational age) accurate while keeping point-based scores (`value === score`) identical.
  let primaryValue: number | string | null =
    explicitUnit && finiteOrString(output["value"]) !== undefined
      ? (finiteOrString(output["value"]) ?? null)
      : (finiteOrString(output["score"]) ??
        finiteOrString(output["totalScore"]) ??
        finiteOrString(output["value"]) ??
        null);

  let unit: Exclude<ScoreUnitSpec, { readonly kind: "unrecorded" }>;
  if (explicitUnit) {
    unit = { kind: "explicit", unit: explicitUnit };
  } else if (
    calculatorId === "qtc" &&
    primaryValue === null &&
    typeof output["primaryQtc"] === "number" &&
    Number.isFinite(output["primaryQtc"])
  ) {
    primaryValue = output["primaryQtc"];
    unit = { kind: "explicit", unit: "ms" };
  } else {
    unit = { kind: "unitless" };
  }

  const display =
    primaryValue === null
      ? interpretation
      : unit.kind === "explicit"
        ? `${primaryValue} ${unit.unit}`
        : String(primaryValue);

  const category =
    nonEmptyString(output["category"]) ??
    nonEmptyString(output["classification"]) ??
    nonEmptyString(output["riskBand"]) ??
    nonEmptyString(output["riskLevel"]) ??
    nonEmptyString(output["riskClass"]) ??
    interpretation;

  return {
    primaryValue,
    numericScore: typeof primaryValue === "number" ? primaryValue : undefined,
    unit,
    display,
    category,
    severity,
    interpretation,
    mode: nonEmptyString(output["mode"]),
    protocol: nonEmptyString(output["protocol"]),
    variant: nonEmptyString(output["variant"]),
  };
}

const sameJsonValue = Schema.toEquivalence(jsonValueSchema);
const sameEvidenceRef = Schema.toEquivalence(EvidenceRef);
const sameUnitSpec = Schema.toEquivalence(ScoreUnitSpec);

type CoherenceInputField =
  | {
      readonly state: "Confirmed";
      readonly value: JsonValue;
      readonly evidence: typeof EvidenceRef.Type;
    }
  | {
      readonly state: "ExplicitlyDenied";
      readonly evidence: typeof EvidenceRef.Type;
    }
  | {
      readonly state: "Missing";
      readonly evidence: typeof EvidenceRef.Type;
    };

export interface ScoreCoherenceCandidate {
  readonly calculatorId: string;
  readonly calculatorName: string;
  readonly calculatorVersion: string;
  readonly inputs: Readonly<Record<string, CoherenceInputField>>;
  readonly scoreDisplay: string;
  readonly numericScore?: number | undefined;
  readonly category: string;
  readonly severity: string;
  readonly interpretation: string;
  readonly engineStamp: {
    readonly engine: string;
    readonly engineVersion: string;
    readonly calculatorVersion?: string | undefined;
  };
  readonly engineResult?: JsonValue | undefined;
  readonly trace?: ScoreTrace | undefined;
}

function defaultModeAllowed(calculatorId: string, mode: string): boolean {
  return calculatorId === "sofa" && mode === "sofa";
}

function validateModeAndLabelCoherence(
  score: ScoreCoherenceCandidate,
  mode: string,
  engineObj: Readonly<Record<string, unknown>>,
): string | null {
  const modeField = score.inputs["mode"];
  if (modeField && modeField.state !== "Missing") {
    if (modeField.state !== "Confirmed" || modeField.value !== mode) {
      const recorded = modeField.state === "Confirmed" ? JSON.stringify(modeField.value) : "false";
      return `O seletor mode (${recorded}) diverge da variante avaliada (${mode}).`;
    }
  } else if (!defaultModeAllowed(score.calculatorId, mode)) {
    return `O seletor obrigatório mode está ausente para a variante ${mode}.`;
  }

  if (score.calculatorId === "curb-65") {
    const ureaField = score.inputs["urea"];
    if (mode === "curb-65") {
      if (engineObj["ureaEvaluated"] !== true || ureaField?.state !== "Confirmed") {
        return "CURB-65 exige ureia avaliada e confirmada.";
      }
      if (
        /\bcrb-65\b/iu.test(score.calculatorName) &&
        !/\bcurb-65\b/iu.test(score.calculatorName)
      ) {
        return "Rótulo documental CRB-65 incompatível com avaliação CURB-65.";
      }
    } else if (mode === "crb-65") {
      if (engineObj["ureaEvaluated"] !== false) {
        return "CRB-65 não pode marcar ureia como avaliada.";
      }
      if (
        /\bcurb-65\b/iu.test(score.calculatorName) &&
        !/\bcrb-65\b/iu.test(score.calculatorName)
      ) {
        return "Rótulo documental CURB-65 incompatível com avaliação CRB-65.";
      }
    }
  }

  if (score.calculatorId === "sofa") {
    if (mode === "qsofa" && !/qsofa/iu.test(score.calculatorName)) {
      return "Rótulo documental incompatível com avaliação qSOFA.";
    }
    if (mode === "sofa" && /^qsofa$/iu.test(score.calculatorName.trim())) {
      return "Rótulo documental qSOFA incompatível com avaliação SOFA clássico.";
    }
  }

  return null;
}

function validateCanonicalResultCoherence(
  score: ScoreCoherenceCandidate,
  canonical: CanonicalEngineResult,
  engineObj: Readonly<Record<string, unknown>>,
): string | null {
  if (score.interpretation !== canonical.interpretation) {
    return "A interpretação registrada diverge do resultado do motor clínico.";
  }
  if (score.severity !== canonical.severity) {
    return "A gravidade registrada diverge do resultado do motor clínico.";
  }
  if (score.scoreDisplay !== canonical.display) {
    return `O valor exibido (${score.scoreDisplay}) diverge do resultado canônico do motor (${canonical.display}).`;
  }
  if (score.numericScore !== canonical.numericScore) {
    return "O escore numérico registrado diverge do resultado do motor clínico.";
  }
  if (score.category !== canonical.category) {
    return "A categoria registrada diverge do resultado do motor clínico.";
  }

  if (score.calculatorId === "pressao-arterial-media-pam") {
    if (
      canonical.unit.kind !== "explicit" ||
      canonical.unit.unit !== "mmHg" ||
      typeof engineObj["mapMmHg"] !== "number" ||
      !Number.isFinite(engineObj["mapMmHg"])
    ) {
      return "PAM deve preservar unidade mmHg e valor hemodinâmico válido.";
    }
    const sbp = score.inputs["systolicBpMmHg"];
    const dbp = score.inputs["diastolicBpMmHg"];
    if (
      sbp?.state === "Confirmed" &&
      dbp?.state === "Confirmed" &&
      typeof sbp.value === "number" &&
      typeof dbp.value === "number" &&
      sbp.value <= dbp.value
    ) {
      return "PAM exige pressão sistólica estritamente maior que diastólica.";
    }
  }

  if (canonical.mode) {
    const modeError = validateModeAndLabelCoherence(score, canonical.mode, engineObj);
    if (modeError) return modeError;
  }

  if (canonical.protocol) {
    const protocolField = score.inputs["protocol"];
    if (protocolField && protocolField.state !== "Missing") {
      if (protocolField.state !== "Confirmed" || protocolField.value !== canonical.protocol) {
        const recorded =
          protocolField.state === "Confirmed" ? JSON.stringify(protocolField.value) : "false";
        return `O seletor protocol (${recorded}) diverge do protocolo avaliado (${canonical.protocol}).`;
      }
    }
  }

  if (canonical.variant) {
    const variantField = score.inputs["variant"];
    if (variantField && variantField.state !== "Missing") {
      if (variantField.state !== "Confirmed" || variantField.value !== canonical.variant) {
        const recorded =
          variantField.state === "Confirmed" ? JSON.stringify(variantField.value) : "false";
        return `O seletor variant (${recorded}) diverge da variante avaliada (${canonical.variant}).`;
      }
    }
  }

  return null;
}

function validateClinicalReviewCoherence(trace: ScoreTrace): string | null {
  const review = trace.clinicalReview;
  if (!review || review.kind === "unrecorded") return null;
  if (review.itemVersion !== trace.clinicalVersion) {
    return "A versão da revisão clínica no traço diverge da clinicalVersion do escore.";
  }
  if (review.status === "approved" && !review.humanReviewConfirmed) {
    return "Revisão clínica aprovada no traço exige confirmação de revisão humana.";
  }
  if (review.status === "pending" && review.humanReviewConfirmed) {
    return "Revisão clínica pendente no traço não pode declarar confirmação humana.";
  }
  if (review.variantId !== undefined && review.variantId !== trace.variantId) {
    return "A variante da revisão clínica no traço diverge da variante avaliada.";
  }
  return null;
}

function validateTraceInputsAndSelectors(
  score: ScoreCoherenceCandidate,
  canonical: CanonicalEngineResult,
  trace: ScoreTrace,
): string | null {
  const seenFields = new Set<string>();
  const explicitFields = new Set<string>();
  for (const entry of trace.effectiveInputs) {
    if (seenFields.has(entry.field)) {
      return `Campo efetivo duplicado no traço: ${entry.field}.`;
    }
    seenFields.add(entry.field);
    const inputField = score.inputs[entry.field];
    if (entry.origin === "explicit") {
      if (!inputField || inputField.state === "Missing") {
        return `Campo explícito ${entry.field} do traço não consta como conhecido nas entradas.`;
      }
      const expectedValue: JsonValue = inputField.state === "Confirmed" ? inputField.value : false;
      if (!sameJsonValue(entry.value, expectedValue)) {
        return `Valor do campo explícito ${entry.field} no traço diverge da entrada registrada.`;
      }
      if (!entry.source || !sameEvidenceRef(entry.source, inputField.evidence)) {
        return `Evidência do campo explícito ${entry.field} no traço diverge da entrada registrada.`;
      }
      explicitFields.add(entry.field);
    } else {
      if (entry.source !== null) {
        return `Campo default ${entry.field} no traço não pode declarar evidência externa.`;
      }
      if (inputField && inputField.state !== "Missing") {
        return `Campo default ${entry.field} no traço não pode sobrescrever entrada explícita.`;
      }
    }
  }

  for (const [fieldName, inputField] of Object.entries(score.inputs)) {
    if (inputField.state === "Missing") continue;
    if (score.calculatorId === "curb-65" && canonical.mode === "crb-65" && fieldName === "urea") {
      continue;
    }
    if (!explicitFields.has(fieldName)) {
      return `Entrada conhecida ${fieldName} está ausente das entradas efetivas do traço.`;
    }
  }

  if (score.calculatorId === "curb-65" && canonical.mode === "crb-65" && seenFields.has("urea")) {
    return "Traço CRB-65 não pode listar ureia como entrada efetivamente utilizada.";
  }

  if (score.calculatorId === "qtc") {
    const hasHr = seenFields.has("heartRate");
    const hasRr = seenFields.has("rrMs");
    if (hasHr === hasRr) {
      return "Traço QTc deve registrar exatamente uma alternativa entre frequência cardíaca e RR.";
    }
  }

  if (canonical.mode) {
    const modeInput = score.inputs["mode"];
    const expectedOrigin = modeInput && modeInput.state !== "Missing" ? "explicit" : "default";
    const modeTraceInput = trace.effectiveInputs.find((item) => item.field === "mode");
    const modeSelector = trace.selectors.find((item) => item.key === "mode");
    if (
      !modeTraceInput ||
      modeTraceInput.origin !== expectedOrigin ||
      modeTraceInput.value !== canonical.mode ||
      !modeSelector ||
      modeSelector.origin !== expectedOrigin ||
      modeSelector.value !== canonical.mode
    ) {
      return `O traço deve registrar explicitamente mode=${canonical.mode} com origem ${expectedOrigin}.`;
    }
  }

  if (canonical.protocol) {
    const protocolInput = score.inputs["protocol"];
    const expectedOrigin =
      protocolInput && protocolInput.state !== "Missing" ? "explicit" : "default";
    const protocolTraceInput = trace.effectiveInputs.find((item) => item.field === "protocol");
    const protocolSelector = trace.selectors.find((item) => item.key === "protocol");
    if (
      !protocolTraceInput ||
      protocolTraceInput.origin !== expectedOrigin ||
      protocolTraceInput.value !== canonical.protocol ||
      !protocolSelector ||
      protocolSelector.origin !== expectedOrigin ||
      protocolSelector.value !== canonical.protocol
    ) {
      return `O traço deve registrar explicitamente protocol=${canonical.protocol} com origem ${expectedOrigin}.`;
    }
  }

  if (canonical.variant) {
    const variantInput = score.inputs["variant"];
    const expectedOrigin =
      variantInput && variantInput.state !== "Missing" ? "explicit" : "engine_selected";
    const variantSelector = trace.selectors.find((item) => item.key === "variant");
    if (
      !variantSelector ||
      variantSelector.origin !== expectedOrigin ||
      variantSelector.value !== canonical.variant
    ) {
      return `O traço deve registrar explicitamente variant=${canonical.variant} com origem ${expectedOrigin}.`;
    }
  }

  return null;
}

/**
 * Self-contained semantic coherence validator for AcceptedScoreFact used in
 * both write paths and vault replay/integrity verification.
 *
 * Historical facts stored without `trace` and `engineResult` remain readable
 * as unrecorded history; any fact carrying `engineResult` or `trace` is checked
 * strictly against its own durable payload so tampered units, swapped variants,
 * failure envelopes, missing selectors, incompatible alternatives, and swapped
 * labels are rejected on both write and replay.
 */
export function validateAcceptedScoreCoherence(score: ScoreCoherenceCandidate): string | null {
  if (
    score.engineStamp.calculatorVersion !== undefined &&
    score.engineStamp.calculatorVersion !== score.calculatorVersion
  ) {
    return "A versão clínica do carimbo do motor diverge da versão do escore.";
  }

  // QTc mutually exclusive rate inputs (FC vs RR) must never coexist in any fact.
  if (
    score.calculatorId === "qtc" &&
    score.inputs["heartRate"]?.state === "Confirmed" &&
    score.inputs["rrMs"]?.state === "Confirmed"
  ) {
    return "QTc não aceita frequência cardíaca e intervalo RR simultaneamente.";
  }

  let canonical: CanonicalEngineResult | null = null;
  let engineObj: Readonly<Record<string, unknown>> | null = null;

  if (score.engineResult !== undefined) {
    canonical = extractCanonicalEngineResult(score.calculatorId, score.engineResult);
    engineObj = asPlainObject(score.engineResult);
    if (!canonical || !engineObj) {
      return "Resultado do motor clínico inválido, incompleto ou de falha.";
    }
    const resultError = validateCanonicalResultCoherence(score, canonical, engineObj);
    if (resultError) return resultError;
  } else if (score.trace) {
    return "Escore com traço de rastreabilidade exige resultado durável do motor clínico.";
  }

  if (!score.trace) return null;

  const { trace } = score;
  if (!canonical || !engineObj) {
    return "Escore com traço exige resultado canônico válido do motor clínico.";
  }
  if (score.engineStamp.calculatorVersion !== score.calculatorVersion) {
    return "Escore com traço exige calculatorVersion no carimbo do motor.";
  }
  if (trace.calculatorId !== score.calculatorId) {
    return "O identificador do instrumento no traço diverge do escore.";
  }
  if (trace.clinicalVersion !== score.calculatorVersion) {
    return "A clinicalVersion do traço diverge da versão do escore.";
  }
  if (trace.engineVersion !== score.engineStamp.engineVersion) {
    return "A engineVersion do traço diverge do carimbo do motor.";
  }
  if (score.calculatorName !== trace.variantLabel) {
    return "O rótulo documental do escore diverge do rótulo da variante registrada no traço.";
  }
  if (
    trace.result.display !== score.scoreDisplay ||
    trace.result.category !== score.category ||
    trace.result.severity !== score.severity ||
    trace.result.interpretation !== score.interpretation
  ) {
    return "O resumo do resultado no traço diverge dos campos aceitos do escore.";
  }
  if (trace.result.unit.kind === "unrecorded" || !sameUnitSpec(trace.result.unit, canonical.unit)) {
    return "A unidade registrada no traço diverge da unidade canônica do motor clínico.";
  }
  if (trace.result.primaryValue !== canonical.primaryValue) {
    return "O valor primário no traço diverge do resultado do motor clínico.";
  }
  if (canonical.mode && trace.variantId !== canonical.mode) {
    return `A variante no traço (${trace.variantId}) diverge da variante avaliada (${canonical.mode}).`;
  }
  if (canonical.protocol && trace.variantId !== canonical.protocol) {
    return `O protocolo no traço (${trace.variantId}) diverge do protocolo avaliado (${canonical.protocol}).`;
  }
  if (
    !canonical.mode &&
    !canonical.protocol &&
    canonical.variant &&
    trace.variantId !== canonical.variant
  ) {
    return `A variante no traço (${trace.variantId}) diverge da variante avaliada (${canonical.variant}).`;
  }
  if (score.calculatorId === "curb-65" && canonical.mode === "crb-65") {
    if (/\bcurb-65\b/iu.test(trace.variantLabel)) {
      return "Traço CRB-65 não pode usar rótulo CURB-65.";
    }
  }
  if (score.calculatorId === "curb-65" && canonical.mode === "curb-65") {
    if (/\bcrb-65\b/iu.test(trace.variantLabel) && !/\bcurb-65\b/iu.test(trace.variantLabel)) {
      return "Traço CURB-65 não pode usar rótulo CRB-65.";
    }
  }

  const reviewError = validateClinicalReviewCoherence(trace);
  if (reviewError) return reviewError;

  return validateTraceInputsAndSelectors(score, canonical, trace);
}
