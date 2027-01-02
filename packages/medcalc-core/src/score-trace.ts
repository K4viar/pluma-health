import { Schema } from "effect";
import type { CalculatorReference } from "@pluma/contracts/medcalc/catalog";
import type { TriStateField } from "@pluma/contracts/medcalc/extraction";
import {
  ScoreTrace,
  extractCanonicalEngineResult,
  validateAcceptedScoreCoherence,
  type CanonicalEngineResult,
  type ScoreClinicalReviewSnapshot,
  type ScoreCoherenceCandidate,
  type ScoreTraceInput,
  type ScoreTraceSelector,
  type ScoreUnitSpec,
} from "@pluma/contracts/medcalc/score-trace";
import { CalculatorId } from "@pluma/contracts/primitives/ids";
import type { EngineStamp } from "@pluma/contracts/primitives/provenance";
import { jsonValueSchema, type JsonValue } from "@pluma/contracts/shared";
import {
  conflictingInputs,
  fieldSchemas,
  knownInputs,
  missingInputs,
  scoreProposalInputSchema,
  type CalculatorInputs,
} from "./calculator-fields";
import type { CalculatorEvaluation } from "./engine";
import { getCalculatorInputSchema } from "./input-schema";
import type { LeanCalculatorCatalogEntry } from "./lean/types";
import { getCalculator, isEngineCalculatorId } from "./registry";

const unitTokenMap: Readonly<Record<string, string>> = {
  "mg-dl": "mg/dL",
  "mmol-l": "mmol/L",
  "bun-mg-dl": "mg/dL (BUN)",
  "meq-l": "mEq/L",
  "g-dl": "g/dL",
  "umol-l": "µmol/L",
  mmhg: "mmHg",
  bpm: "bpm",
  ms: "ms",
  kg: "kg",
  cm: "cm",
  c: "°C",
  f: "°F",
  percent: "%",
};

const knownFieldUnits: Readonly<Record<string, string>> = {
  ageYears: "anos",
  ageMonths: "meses",
  ageDays: "dias",
  ageHours: "horas",
  systolicBpMmHg: "mmHg",
  diastolicBpMmHg: "mmHg",
  systolicBloodPressure: "mmHg",
  diastolicBloodPressure: "mmHg",
  respiratoryRate: "respirações/min",
  heartRate: "bpm",
  qtMs: "ms",
  qrsDurationMs: "ms",
  rrMs: "ms",
  temperatureC: "°C",
  oxygenSaturation: "%",
  weightKg: "kg",
  heightCm: "cm",
  serumCreatinineMgDl: "mg/dL",
  bilirubinMgDl: "mg/dL",
  albuminGDl: "g/dL",
  sodiumMeqL: "mEq/L",
  potassiumMeqL: "mEq/L",
  glucoseMgDl: "mg/dL",
  hemoglobinGDl: "g/dL",
  hba1cPercent: "%",
  pao2MmHg: "mmHg",
};

const unitSuffixPatterns: readonly (readonly [RegExp, string])[] = [
  [/MmHg$/u, "mmHg"],
  [/MgDl$/u, "mg/dL"],
  [/MmolL$/u, "mmol/L"],
  [/M[Ee]qL$/u, "mEq/L"],
  [/G[Dd]l$/u, "g/dL"],
  [/UmolL$/u, "µmol/L"],
  [/Bpm$/u, "bpm"],
  [/Percent$/u, "%"],
  [/KgM2$/u, "kg/m²"],
  [/MlMin$/u, "mL/min"],
  [/MlDay$/u, "mL/dia"],
  [/MlH(?:our)?$/u, "mL/h"],
  [/MlPerKg$/u, "mL/kg"],
  [/Kg$/u, "kg"],
  [/Cm$/u, "cm"],
  [/Ms$/u, "ms"],
  [/Years$/u, "anos"],
  [/Months$/u, "meses"],
  [/Weeks$/u, "semanas"],
  [/Days$/u, "dias"],
  [/Hours$/u, "horas"],
  [/Minutes$/u, "min"],
  [/C$/u, "°C"],
];

const unitlessCountFields = new Set(["liquidStoolsSevenDays"]);

const unitlessSelectorFields = new Set([
  "mode",
  "protocol",
  "variant",
  "sex",
  "rhythmContext",
  "vasoactiveStatus",
  "operation",
  "population",
  "formula",
]);

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

function normalizeUnitToken(raw: string): string {
  const trimmed = raw.trim();
  const mapped = unitTokenMap[trimmed.toLowerCase()];
  return mapped ?? trimmed;
}

function inferFieldUnit(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  values: CalculatorInputs,
): ScoreUnitSpec {
  const obj = asRecord(value);
  if (obj && typeof obj["unit"] === "string" && obj["unit"].trim()) {
    return { kind: "explicit", unit: normalizeUnitToken(obj["unit"]) };
  }
  if (
    typeof value === "boolean" ||
    typeof value === "string" ||
    unitlessSelectorFields.has(field) ||
    unitlessCountFields.has(field)
  ) {
    return { kind: "unitless" };
  }
  if (obj) {
    // Structured compound organ/domain object (e.g. SOFA system blocks) has no single scalar unit.
    return { kind: "unitless" };
  }
  const direct = knownFieldUnits[field];
  if (direct) return { kind: "explicit", unit: direct };
  for (const [pattern, unit] of unitSuffixPatterns) {
    if (pattern.test(field)) return { kind: "explicit", unit };
  }
  const rules = fieldSchemas(spec.inputSchema, values)
    .filter(([id]) => id === field)
    .map(([, rule]) => rule);
  if (
    rules.some(
      (rule) =>
        rule["type"] === "boolean" || Array.isArray(rule["enum"]) || Array.isArray(rule["oneOf"]),
    )
  ) {
    return { kind: "unitless" };
  }
  return { kind: "unrecorded" };
}

function resolveVariantContext(
  spec: LeanCalculatorCatalogEntry,
  canonical: CanonicalEngineResult,
  values: CalculatorInputs,
) {
  const entry = getCalculator(spec.id);
  const inputMode = typeof values["mode"] === "string" ? values["mode"].trim() : undefined;
  const inputProtocol =
    typeof values["protocol"] === "string" ? values["protocol"].trim() : undefined;
  const inputVariant = typeof values["variant"] === "string" ? values["variant"].trim() : undefined;
  const rawVariant =
    canonical.mode ??
    canonical.protocol ??
    canonical.variant ??
    inputMode ??
    inputProtocol ??
    inputVariant ??
    spec.id;
  const matchedTool = entry?.tools?.find(
    (tool) => tool.id === rawVariant || tool.selection === rawVariant,
  );
  const variantId =
    canonical.mode ?? canonical.protocol ?? canonical.variant ?? matchedTool?.id ?? spec.id;
  const variantLabel = matchedTool?.name ?? spec.name;
  const doc =
    spec.evidence?.publicDocs?.find(
      (item) => item.toolId === matchedTool?.id || item.toolId === variantId,
    ) ?? spec.evidence?.publicDocs?.[0];

  return {
    variantId,
    variantLabel,
    method: doc?.method?.trim() || spec.description,
    population: doc?.population?.trim() || "Conforme descritor clínico do instrumento.",
    variantDescription: doc?.variant?.trim() || spec.description,
  };
}

function buildSelectors(
  calculatorId: string,
  canonical: CanonicalEngineResult,
  fields: Readonly<Record<string, TriStateField>>,
  effectiveInputs: readonly ScoreTraceInput[],
  engineObj: Readonly<Record<string, unknown>>,
): ScoreTraceSelector[] {
  const selectors: ScoreTraceSelector[] = [];
  const push = (key: string, value: string, origin: ScoreTraceSelector["origin"]) => {
    const clean = value.trim();
    if (!clean) return;
    if (selectors.some((item) => item.key === key)) return;
    selectors.push({ key, value: clean, origin });
  };

  if (canonical.mode) {
    const modeInput = fields["mode"];
    push(
      "mode",
      canonical.mode,
      modeInput && modeInput.state !== "Missing" ? "explicit" : "default",
    );
  }
  if (canonical.protocol) {
    const protocolInput = fields["protocol"];
    push(
      "protocol",
      canonical.protocol,
      protocolInput && protocolInput.state !== "Missing" ? "explicit" : "default",
    );
  }
  if (canonical.variant) {
    const variantInput = fields["variant"];
    push(
      "variant",
      canonical.variant,
      variantInput && variantInput.state !== "Missing" ? "explicit" : "engine_selected",
    );
  }

  for (const input of effectiveInputs) {
    if (typeof input.value === "string" && unitlessSelectorFields.has(input.field)) {
      push(input.field, input.value, input.origin);
    }
    const obj = asRecord(input.value);
    if (obj && typeof obj["unit"] === "string" && obj["unit"].trim()) {
      push(`${input.field}.unit`, obj["unit"], input.origin);
    }
  }

  if (calculatorId === "qtc") {
    if (effectiveInputs.some((item) => item.field === "heartRate")) {
      push("rateInput", "heartRate", "explicit");
    } else if (effectiveInputs.some((item) => item.field === "rrMs")) {
      push("rateInput", "rrMs", "explicit");
    }
  }

  if (calculatorId === "sofa") {
    const resp = asRecord(effectiveInputs.find((item) => item.field === "respiratory")?.value);
    if (resp && typeof resp["fio2"] === "number" && Number.isFinite(resp["fio2"])) {
      push("respiratory.fio2Unit", resp["fio2"] <= 1 ? "fraction" : "percent", "explicit");
    }
  }

  for (const key of ["primaryFormula", "correctionStrategy", "selectedMethod", "chartType"]) {
    const value = engineObj[key];
    if (typeof value === "string" && value.trim()) {
      push(key, value, "engine_selected");
    }
  }

  return selectors;
}

export interface CanonicalScoreEvaluation {
  readonly calculatorName: string;
  readonly calculatorVersion: string;
  readonly scoreDisplay: string;
  readonly numericScore?: number | undefined;
  readonly category: string;
  readonly severity: string;
  readonly interpretation: string;
  readonly engineStamp: EngineStamp;
  readonly engineResult: JsonValue;
  readonly trace: ScoreTrace;
  readonly references: readonly CalculatorReference[];
}

export function buildCanonicalScoreEvaluation(args: {
  readonly calculatorId: CalculatorId;
  readonly spec: LeanCalculatorCatalogEntry;
  readonly fields: Readonly<Record<string, TriStateField>>;
  readonly values: CalculatorInputs;
  readonly evaluated: CalculatorEvaluation;
  readonly computedAt?: string | undefined;
  readonly clinicalReview?: ScoreClinicalReviewSnapshot | undefined;
}): CanonicalScoreEvaluation {
  const { calculatorId, spec, fields, values, evaluated } = args;
  if (
    evaluated.calculatorId !== calculatorId ||
    spec.id !== calculatorId ||
    evaluated.engineStamp.calculatorVersion !== spec.clinicalVersion
  ) {
    throw new Error("A resposta do motor clínico divergiu do instrumento ou da versão esperada.");
  }

  const engineResult = Schema.decodeUnknownSync(jsonValueSchema)(evaluated.value);
  const canonical = extractCanonicalEngineResult(calculatorId, engineResult);
  const engineObj = asRecord(engineResult);
  if (!canonical || !engineObj) {
    throw new Error("O resultado do motor clínico é incompatível com o cartão de escore.");
  }

  const variant = resolveVariantContext(spec, canonical, values);
  const effectiveInputs: ScoreTraceInput[] = [];

  if (canonical.mode && (!fields["mode"] || fields["mode"].state === "Missing")) {
    effectiveInputs.push({
      field: "mode",
      origin: "default",
      value: canonical.mode,
      unit: { kind: "unitless" },
      source: null,
    });
  }
  if (canonical.protocol && (!fields["protocol"] || fields["protocol"].state === "Missing")) {
    effectiveInputs.push({
      field: "protocol",
      origin: "default",
      value: canonical.protocol,
      unit: { kind: "unitless" },
      source: null,
    });
  }

  for (const [fieldName, field] of Object.entries(fields)) {
    if (field.state === "Missing") continue;
    if (!Object.hasOwn(values, fieldName)) continue;
    // CRB-65 explicitly ignores any residual urea field even if present in form state.
    if (calculatorId === "curb-65" && canonical.mode === "crb-65" && fieldName === "urea") {
      continue;
    }
    const value: JsonValue = field.state === "Confirmed" ? field.value : false;
    effectiveInputs.push({
      field: fieldName,
      origin: "explicit",
      value,
      unit: inferFieldUnit(spec, fieldName, value, values),
      source: field.evidence,
    });
  }

  const selectors = buildSelectors(calculatorId, canonical, fields, effectiveInputs, engineObj);
  const trace = Schema.decodeUnknownSync(ScoreTrace)({
    schemaVersion: 1,
    calculatorId: CalculatorId.make(spec.id),
    calculatorName: spec.name,
    variantId: variant.variantId,
    variantLabel: variant.variantLabel,
    clinicalVersion: spec.clinicalVersion,
    engineVersion: evaluated.engineStamp.engineVersion,
    engineRuntime: evaluated.engineRuntime,
    verificationStatus: evaluated.verification.status,
    method: variant.method,
    population: variant.population,
    variantDescription: variant.variantDescription,
    selectors,
    effectiveInputs,
    result: {
      primaryValue: canonical.primaryValue,
      unit: canonical.unit,
      display: canonical.display,
      category: canonical.category,
      severity: canonical.severity,
      interpretation: canonical.interpretation,
    },
    ...(args.clinicalReview ? { clinicalReview: args.clinicalReview } : {}),
  });

  const citationLinks = new Map(spec.evidence?.sources.map(({ citation, url }) => [citation, url]));
  const references = spec.references.map((citation) => {
    const url = citationLinks.get(citation);
    return { citation, ...(url ? { url } : {}) };
  });
  const engineStamp: EngineStamp = {
    ...evaluated.engineStamp,
    computedAt: args.computedAt ?? new Date().toISOString(),
  };

  const coherenceError = validateAcceptedScoreCoherence({
    calculatorId: spec.id,
    calculatorName: variant.variantLabel,
    calculatorVersion: spec.clinicalVersion,
    inputs: fields,
    scoreDisplay: canonical.display,
    numericScore: canonical.numericScore,
    category: canonical.category,
    severity: canonical.severity,
    interpretation: canonical.interpretation,
    engineStamp,
    engineResult,
    trace,
  });
  if (coherenceError) {
    throw new Error(coherenceError);
  }

  return {
    calculatorName: variant.variantLabel,
    calculatorVersion: spec.clinicalVersion,
    scoreDisplay: canonical.display,
    ...(canonical.numericScore !== undefined ? { numericScore: canonical.numericScore } : {}),
    category: canonical.category,
    severity: canonical.severity,
    interpretation: canonical.interpretation,
    engineStamp,
    engineResult,
    trace,
    references,
  };
}

/**
 * Validates an AcceptedScoreFact candidate against the live Lean catalog spec
 * and input Effect/JSON schemas before persisting a new score to the vault.
 */
export function validateScoreAgainstSpec(
  score: ScoreCoherenceCandidate,
  spec: LeanCalculatorCatalogEntry,
): string | null {
  if (!isEngineCalculatorId(spec.id) || score.calculatorId !== spec.id) {
    return "O instrumento do escore diverge do descritor clínico.";
  }
  if (
    score.calculatorVersion !== spec.clinicalVersion ||
    score.engineStamp.calculatorVersion !== spec.clinicalVersion
  ) {
    return "A versão clínica do escore diverge da versão atual do catálogo Lean.";
  }
  if (score.engineStamp.engineVersion !== spec.engineVersion) {
    return "A versão do motor do escore diverge da versão atual do motor Lean.";
  }
  if (!score.trace) {
    return "Novos escores aceitos exigem traço durável de rastreabilidade.";
  }

  const baseError = validateAcceptedScoreCoherence(score);
  if (baseError) return baseError;

  const canonical = extractCanonicalEngineResult(spec.id, score.engineResult);
  if (!canonical) return "Resultado do motor clínico inválido.";

  const effectiveInputObject: Record<string, JsonValue> = Object.fromEntries(
    score.trace.effectiveInputs
      .filter((entry) => entry.origin === "explicit")
      .map((entry) => [entry.field, entry.value]),
  );

  // Also check every known input passed to the calculator against the Effect schema.
  const known = knownInputs(score.inputs);
  const inputToValidate =
    spec.id === "curb-65" && canonical.mode === "crb-65"
      ? Object.fromEntries(Object.entries(known).filter(([key]) => key !== "urea"))
      : known;
  if (
    Schema.decodeUnknownResult(getCalculatorInputSchema(spec.id))(inputToValidate)._tag ===
    "Failure"
  ) {
    return "As entradas do escore não satisfazem o esquema clínico do instrumento.";
  }

  const proposalSchema = scoreProposalInputSchema(spec.id, spec.inputSchema);
  if (missingInputs(proposalSchema, inputToValidate).length > 0) {
    return "Faltam entradas obrigatórias para concluir este escore.";
  }
  if (conflictingInputs(proposalSchema, known).length > 0) {
    return "As entradas contêm alternativas mutuamente exclusivas incompatíveis.";
  }

  const expected = resolveVariantContext(spec, canonical, effectiveInputObject);
  if (score.trace.calculatorName !== spec.name) {
    return "O nome canônico do instrumento no traço diverge do catálogo Lean.";
  }
  if (score.trace.variantId !== expected.variantId) {
    return "A variante no traço diverge do descritor clínico.";
  }
  if (
    score.trace.variantLabel !== expected.variantLabel ||
    score.calculatorName !== expected.variantLabel
  ) {
    return "O rótulo documental do escore diverge do rótulo oficial da variante.";
  }
  if (
    score.trace.method !== expected.method ||
    score.trace.population !== expected.population ||
    score.trace.variantDescription !== expected.variantDescription
  ) {
    return "Método, população ou variante no traço divergem do descritor clínico.";
  }
  if (score.trace.verificationStatus !== spec.verification.status) {
    return "O estado de verificação formal no traço diverge do descritor Lean.";
  }

  return null;
}
