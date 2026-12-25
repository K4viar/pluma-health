import { Schema } from "effect";
import { calendarDateSchema, isoDateTimeSchema } from "../shared";

export const OcrLabAnalyte = Schema.Literals([
  "creatinine",
  "egfr",
  "urea",
  "hemoglobin",
  "platelets",
  "leukocytes",
  "sodium",
  "potassium",
  "hba1c",
  "glucose",
  "tsh",
  "ast",
  "alt",
  "bilirubin_total",
  "bilirubin_direct",
  "bilirubin_indirect",
  "crp",
  "inr",
]);

export const ocrLabAnalyteLabels: Record<typeof OcrLabAnalyte.Type, string> = {
  egfr: "TFGe",
  creatinine: "Creatinina sérica",
  urea: "Ureia",
  hemoglobin: "Hemoglobina",
  platelets: "Plaquetas",
  leukocytes: "Leucócitos",
  sodium: "Sódio",
  potassium: "Potássio",
  hba1c: "HbA1c",
  glucose: "Glicemia",
  tsh: "TSH",
  ast: "Aspartato aminotransferase (AST/TGO)",
  alt: "Alanina aminotransferase (ALT/TGP)",
  bilirubin_total: "Bilirrubina total",
  bilirubin_direct: "Bilirrubina direta",
  bilirubin_indirect: "Bilirrubina indireta",
  crp: "Proteína C reativa",
  inr: "INR",
};

const labText = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120));
const exactNumber = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const LabCensorOperator = Schema.Literals(["<", "≤", ">", "≥"]);

/** Additive: existing numeric and qualitative fact payloads keep their exact encoding. */
export const LabValue = Schema.Union([
  exactNumber,
  Schema.Struct({ kind: Schema.Literal("qualitative"), text: labText }),
  Schema.Struct({
    kind: Schema.Literal("censored"),
    operator: LabCensorOperator,
    threshold: exactNumber,
  }),
]);
export const LabMeasuredAt = Schema.Union([isoDateTimeSchema, calendarDateSchema]);

export type LabObservationValue = typeof LabValue.Type;
export type LabValueKind = "numeric" | "qualitative" | "censored";

export function labValueKind(value: LabObservationValue): LabValueKind {
  return typeof value === "number" ? "numeric" : value.kind;
}

/** Numerical evidence is an observed point, never a detection/reporting bound. */
export function numericLabValue(value: LabObservationValue): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function formatLabValue(
  value: LabObservationValue,
  formatNumber: (number: number) => string = String,
): string {
  if (typeof value === "number") return formatNumber(value);
  return value.kind === "qualitative" ? value.text : value.operator + formatNumber(value.threshold);
}

const decimal = /^\d+(?:[.,]\d+)?$/u;
const censoredDecimal = /^(<=|>=|<|≤|>|≥)\s*(\d+(?:[.,]\d+)?)$/u;
const decimalFormatter = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumSignificantDigits: 21,
});
export function decimalLabText(value: number) {
  return decimalFormatter.format(value);
}
function parseDecimal(text: string): number | null {
  if (!decimal.test(text)) return null;
  const normalized = text
    .replace(",", ".")
    .replace(/^0+(?=\d)/u, "")
    .replace(/(\.\d*?)0+$/u, "$1")
    .replace(/\.$/u, "");
  const value = Number(normalized);
  return Number.isFinite(value) && decimalLabText(value) === normalized ? value : null;
}

/** Editor syntax, not OCR tokenization: dot/comma are decimal separators, never grouping. */
export function parseLabValue(raw: string, kind: LabValueKind): LabObservationValue | null {
  const text = raw.trim();
  if (kind === "numeric") return parseDecimal(text);
  if (kind === "censored") {
    const match = censoredDecimal.exec(text);
    if (!match?.[1] || !match[2]) return null;
    const operator = match[1] === "<=" ? "≤" : match[1] === ">=" ? "≥" : match[1];
    const threshold = parseDecimal(match[2]);
    if (threshold === null || !Schema.is(LabCensorOperator)(operator)) return null;
    return { kind, operator, threshold };
  }
  if (!text || text.length > 120 || decimal.test(text) || censoredDecimal.test(text)) return null;
  return { kind, text };
}

export const absoluteRenalAnalytes = [
  ["creatinine_clearance", "Depuração de creatinina (ClCr)"],
  ["absolute_gfr", "TFG absoluta"],
] as const;
export const lipidAnalytes = [
  ["total_cholesterol", "Colesterol total"],
  ["ldl", "Colesterol LDL"],
  ["hdl", "Colesterol HDL"],
  ["triglycerides", "Triglicerídeos"],
] as const;

type KnownAnalyte =
  | typeof OcrLabAnalyte.Type
  | (typeof absoluteRenalAnalytes)[number][0]
  | (typeof lipidAnalytes)[number][0];
type LabAnalyteDefinition = {
  readonly label: string;
  readonly aliases: readonly string[];
  /** Spelling/notation aliases only; alternative dimensions stay separate numerical series. */
  readonly units: readonly string[];
  readonly unitless?: true;
};

const labels: Readonly<Record<string, string>> = {
  ...ocrLabAnalyteLabels,
  ...Object.fromEntries(absoluteRenalAnalytes),
  ...Object.fromEntries(lipidAnalytes),
};
const analyte = (
  key: KnownAnalyte,
  units: readonly string[],
  aliases: readonly string[] = [],
): LabAnalyteDefinition => ({
  label: labels[key]!,
  aliases,
  units,
});
export const labAnalyteDefinitions: Readonly<Record<KnownAnalyte, LabAnalyteDefinition>> = {
  creatinine: analyte("creatinine", ["mg/dL", "µmol/L"], ["Creatinina", "Creatinina sérica"]),
  egfr: analyte("egfr", ["mL/min/1.73 m²"], ["TFGe", "Taxa de filtração glomerular estimada"]),
  creatinine_clearance: analyte(
    "creatinine_clearance",
    ["mL/min"],
    ["ClCr", "Depuração de creatinina"],
  ),
  absolute_gfr: analyte("absolute_gfr", ["mL/min"]),
  urea: analyte("urea", ["mg/dL", "mmol/L"]),
  hemoglobin: analyte("hemoglobin", ["g/dL", "g/L"]),
  platelets: analyte(
    "platelets",
    ["células/mm³", "células/µL", "10³/µL", "10³/mm³"],
    ["Contagem de plaquetas"],
  ),
  leukocytes: analyte(
    "leukocytes",
    ["células/mm³", "células/µL", "10³/µL", "10³/mm³"],
    ["Leucócitos totais"],
  ),
  sodium: analyte("sodium", ["mEq/L", "mmol/L"], ["Sódio (Na+)", "Na sérico"]),
  potassium: analyte("potassium", ["mEq/L", "mmol/L"], ["Potássio (K+)", "K sérico"]),
  hba1c: analyte("hba1c", ["%", "mmol/mol"], ["Hemoglobina glicada", "Hemoglobina glicosilada"]),
  glucose: analyte("glucose", ["mg/dL", "mmol/L"], ["Glicose"]),
  tsh: analyte("tsh", ["mIU/L", "µIU/mL"], ["TSH ultrassensível", "Hormônio tireoestimulante"]),
  ast: analyte("ast", ["U/L"], ["AST", "TGO", "Aspartato aminotransferase"]),
  alt: analyte("alt", ["U/L"], ["ALT", "TGP", "Alanina aminotransferase"]),
  bilirubin_total: analyte("bilirubin_total", ["mg/dL", "µmol/L"]),
  bilirubin_direct: analyte("bilirubin_direct", ["mg/dL", "µmol/L"]),
  bilirubin_indirect: analyte("bilirubin_indirect", ["mg/dL", "µmol/L"]),
  crp: analyte("crp", ["mg/L", "mg/dL"], ["Proteína C-reativa"]),
  inr: { ...analyte("inr", [], ["RNI", "Razão normalizada internacional"]), unitless: true },
  total_cholesterol: analyte("total_cholesterol", ["mg/dL", "mmol/L"]),
  ldl: analyte("ldl", ["mg/dL", "mmol/L"]),
  hdl: analyte("hdl", ["mg/dL", "mmol/L"]),
  triglycerides: analyte("triglycerides", ["mg/dL", "mmol/L"]),
};

function analyteKey(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/gu, " ");
}
const definitionsByKey = new Map<string, LabAnalyteDefinition>(
  Object.entries(labAnalyteDefinitions),
);
const knownAnalyteAliases = new Map(
  Object.entries(labAnalyteDefinitions).flatMap(([key, definition]) =>
    [key, definition.label, ...definition.aliases].map(
      (label) => [analyteKey(label), key] as const,
    ),
  ),
);

/** Exact known aliases only. Unrecognized labels retain their original meaning. */
export function normalizeLabAnalyte(raw: string): string {
  return knownAnalyteAliases.get(analyteKey(raw)) ?? raw.trim();
}
export function labAnalyteDefinition(raw: string): LabAnalyteDefinition | undefined {
  return definitionsByKey.get(normalizeLabAnalyte(raw));
}
export function labAnalyteLabel(raw: string): string {
  return labAnalyteDefinition(raw)?.label ?? raw;
}

// Do not case-fold SI prefixes. These aliases represent identical notation, never conversion.
const unitAliases = new Map<string, string>(
  [
    ["mg/dL", "mg/dL"],
    ["mg/dl", "mg/dL"],
    ["mg/L", "mg/L"],
    ["mg/l", "mg/L"],
    ["g/dL", "g/dL"],
    ["g/dl", "g/dL"],
    ["g/L", "g/L"],
    ["g/l", "g/L"],
    ["mmol/L", "mmol/L"],
    ["mmol/l", "mmol/L"],
    ["mEq/L", "mEq/L"],
    ["mEq/l", "mEq/L"],
    ["meq/L", "mEq/L"],
    ["meq/l", "mEq/L"],
    ["µmol/L", "µmol/L"],
    ["µmol/l", "µmol/L"],
    ["umol/L", "µmol/L"],
    ["umol/l", "µmol/L"],
    ["mIU/L", "mIU/L"],
    ["mIU/l", "mIU/L"],
    ["mUI/L", "mIU/L"],
    ["mUI/l", "mIU/L"],
    ["µIU/mL", "µIU/mL"],
    ["µUI/mL", "µIU/mL"],
    ["µIU/ml", "µIU/mL"],
    ["µUI/ml", "µIU/mL"],
    ["uIU/mL", "µIU/mL"],
    ["uUI/mL", "µIU/mL"],
    ["U/L", "U/L"],
    ["U/l", "U/L"],
    ["UI/L", "U/L"],
    ["IU/L", "U/L"],
    ["mL/min", "mL/min"],
    ["ml/min", "mL/min"],
    ["mL/min/1.73m2", "mL/min/1.73 m²"],
    ["ml/min/1.73m2", "mL/min/1.73 m²"],
    ["células/mm3", "células/mm³"],
    ["/mm3", "células/mm³"],
    ["células/µL", "células/µL"],
    ["/µL", "células/µL"],
    ["/uL", "células/µL"],
    ["10^3/µL", "10³/µL"],
    ["10^3/uL", "10³/µL"],
    ["10^3/mm3", "10³/mm³"],
    ["%", "%"],
    ["mmol/mol", "mmol/mol"],
  ].map(([key, value]) => [key!, value!]),
);
export function normalizeLabUnit(rawUnit: string | null): string | null {
  const raw = rawUnit?.trim();
  if (!raw || /^(?:sem unidade|adimensional)$/iu.test(raw)) return null;
  const key = raw
    .normalize("NFC")
    .replace(/\s+/gu, "")
    .replace(/μ/gu, "µ")
    .replace(/10³/gu, "10^3")
    .replace(/m(?:²|\^2)/gu, "m2")
    .replace(/mm(?:³|\^3)/gu, "mm3")
    .replace("1,73", "1.73");
  return unitAliases.get(key) ?? raw;
}

/** For known dimensional values, missing/wrong units require deliberate clinician correction. */
export function labUnitCompatible(
  analyteName: string,
  value: LabObservationValue,
  unit: string | null,
): boolean {
  const definition = labAnalyteDefinition(analyteName);
  const canonical = normalizeLabUnit(unit);
  if (!definition) return true;
  if (definition.unitless) return canonical === null;
  if (canonical === null) return labValueKind(value) === "qualitative";
  return definition.units.includes(canonical);
}

/** A peer correction may change the analyte as well as the value, unit, or date.
 * Do not replace an unresolved branch with an older value of either analyte. */
export function disputedLabAnalytes(
  labs: readonly { pendingConflict?: { readonly analytes: readonly string[] } }[],
) {
  return new Set(labs.flatMap((lab) => lab.pendingConflict?.analytes ?? []));
}
