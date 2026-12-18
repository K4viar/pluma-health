import type { LeanCalculatorCatalogEntry } from "@pluma/medcalc-core/lean/index";
import type { InputShape } from "@pluma/medcalc-core/calculator-fields";
import type { JsonValue } from "@pluma/contracts/shared";

const booleanLabels: Readonly<Record<string, readonly string[]>> = {
  confusion: ["confusão", "confusão mental"],
  guilty: ["culpa relacionada ao consumo de álcool"],
  activeCancer: ["câncer ativo"],
};

const cageStatements: Readonly<Record<string, RegExp>> = {
  cutDown:
    /^(?:ja )?(?:pensou em|sentiu (?:que deveria|necessidade de)) (?:reduzir|diminuir) (?:(?:o )?consumo de (?:alcool|bebida)|a bebida)$/u,
  annoyed:
    /^(?:sentiu irritacao|ficou (?:irritad[oa]|aborrecid[oa])) com (?:criticas ao consumo(?: de alcool)?|comentarios sobre (?:o|seu) modo de beber)$/u,
  guilty: /^(?:ja )?(?:sentiu culpa|sentiu-se culpad[oa]) (?:por beber|pelo consumo de alcool)$/u,
  eyeOpener: /^bebeu pela manha para (?:se sentir melhor|superar (?:a )?ressaca)$/u,
};

const measurements: Readonly<Record<string, RegExp>> = {
  ageYears: /^(?:idade[:= ]+(\d+)(?: anos)?|(\d+) anos|paciente de (\d+) anos(?: com .+)?)$/u,
  respiratoryRate:
    /^(?:fr|frequencia respiratoria)[:= ]+(\d+(?:[.,]\d+)?)(?: irpm| rpm| incursoes\/min)?$/u,
  heartRate: /^(?:fc|frequencia cardiaca)[:= ]+(\d+(?:[.,]\d+)?)(?: bpm)?$/u,
  systolicBloodPressure: /^(?:pas|pressao arterial sistolica)[:= ]+(\d+(?:[.,]\d+)?)(?: mmhg)?$/u,
  diastolicBloodPressure: /^(?:pad|pressao arterial diastolica)[:= ]+(\d+(?:[.,]\d+)?)(?: mmhg)?$/u,
  temperatureC: /^temperatura(?: corporal)?[:= ]+(\d+(?:[.,]\d+)?)\s*°c$/u,
  oxygenSaturation: /^(?:spo2|saturacao de oxigenio)[:= ]+(\d+(?:[.,]\d+)?)\s*%$/u,
  weightKg: /^peso[:= ]+(\d+(?:[.,]\d+)?)\s*kg$/u,
  heightCm: /^altura[:= ]+(\d+(?:[.,]\d+)?)\s*cm$/u,
  serumCreatinineMgDl:
    /^creatinina(?: serica)?(?: de |[:= ]+)(\d+(?:[.,]\d+)?)\s*mg\/dl(?: no exame de hoje)?$/u,
  eye: /^(?:glasgow[: ]+)?(?:abertura ocular|resposta ocular|eye)[:= ]+([1-4])$/u,
  motor: /^(?:resposta motora|motor)[:= ]+([1-6])$/u,
  verbal: /^(?:resposta verbal|verbal)[:= ]+([1-5])$/u,
  qrsDurationMs: /^(?:duracao (?:do )?qrs|qrs)[:= ]+(\d+(?:[.,]\d+)?)\s*ms$/u,
  hba1cPercent: /^(?:hba1c|hemoglobina glicada)(?: atual)?[:= ]+(\d+(?:[.,]\d+)?)\s*%$/u,
  rassScore: /^rass[:= ]+([-+]?\d+)$/u,
};

function normalized(text: string) {
  return text
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[.!]$/u, "")
    .trimEnd();
}

const numberIs = (number: string | undefined, value: unknown) =>
  number !== undefined && Number(number.replace(",", ".")) === value;

const measurementPatterns = Object.entries(measurements);

function listedObservation(text: string, field: string) {
  if (!text.includes(", ") || (field !== "sex" && !Object.hasOwn(measurements, field))) return text;
  const seen = new Set<string>();
  let selected: string | undefined;
  for (const item of text.split(", ")) {
    const key = /^sexo[:= ]+(?:masculino|feminino)$/u.test(item)
      ? "sex"
      : measurementPatterns.find(([, pattern]) => pattern.test(item))?.[0];
    if (!key || seen.has(key) || (key === "ageYears" && item.includes(" com "))) return undefined;
    seen.add(key);
    if (key === field) selected = item;
  }
  return selected;
}

function identifiesBoolean(
  calculator: string,
  field: string,
  positive: boolean,
  text: string,
  names: readonly string[],
  observations: readonly string[],
) {
  if (
    positive &&
    calculator === "cage" &&
    Object.hasOwn(cageStatements, field) &&
    cageStatements[field]?.test(text)
  )
    return true;
  const marked = /^(.+?)\s*[:=]\s*(sim|presente|true|nao|ausente|false)$/u.exec(text);
  if (marked)
    return (
      (names.includes(marked[1] ?? "") ||
        (calculator === "cage" &&
          Object.hasOwn(cageStatements, field) &&
          cageStatements[field]?.test(marked[1] ?? ""))) &&
      positive === ["sim", "presente", "true"].includes(marked[2] ?? "")
    );
  if (!positive) {
    const denied = /^(?:paciente )?(?:nega|negou|sem|nao ha|nao apresenta) (.+)$/u.exec(text);
    return !!denied?.[1] && names.includes(denied[1]);
  }
  const affirmed = /^(?:paciente )?(?:apresenta|refere|relata) (.+)$/u.exec(text);
  if (affirmed?.[1]) return names.includes(affirmed[1]);
  return calculator !== "cage" && observations.includes(text);
}

const record = (value: unknown): InputShape =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

const unitSuffixes: Readonly<Record<string, string>> = {
  Ms: "ms",
  Kg: "kg",
  Cm: "cm",
  MmHg: "mmHg",
  Percent: "%",
  MgDl: "mg/dL",
  MmolL: "mmol/L",
  Bpm: "bpm",
};

const words = (id: string) => id.replace(/([a-z0-9])([A-Z])/gu, "$1 $2");

function descriptorEvidence(spec: LeanCalculatorCatalogEntry, field: string, rule: InputShape) {
  const display = record(rule["x-medcalc-display"]);
  const aliases = Object.hasOwn(booleanLabels, field) ? (booleanLabels[field] ?? []) : [];
  const observations = [rule.title, display.label, ...aliases]
    .filter((label): label is string => typeof label === "string")
    .map(normalized);
  const labels = [
    field,
    words(field),
    ...observations,
    ...observations.map((label) => label.replace(/^(?:item\s+)?\d+\.\s+/u, "")),
  ].map(normalized);
  const suffix = Object.entries(unitSuffixes).find(([id]) => field.endsWith(id));
  if (suffix) labels.push(normalized(words(field.slice(0, -suffix[0].length))));
  if (typeof rule.description === "string") {
    const description = normalized(rule.description.replace(/^[CAGE] — /u, ""));
    if (spec.id === "cage") labels.push(description);
  }
  const documented = spec.evidence?.publicDocs
    ?.flatMap(({ inputs }) => inputs)
    .filter(({ label }) => labels.includes(normalized(label)));
  const units = new Set(documented?.map(({ unit }) => normalized(unit)));
  const unit =
    typeof display.unit === "string"
      ? normalized(display.unit)
      : suffix
        ? normalized(suffix[1])
        : units.size === 1
          ? [...units][0]
          : undefined;
  const options = [
    rule,
    ...[rule.oneOf, rule.anyOf].flatMap((items) => (Array.isArray(items) ? items.map(record) : [])),
  ];
  return { labels, observations, unit, options };
}

export function scoreEvidenceRules(
  spec: LeanCalculatorCatalogEntry,
  schemas: readonly [string, InputShape][],
) {
  const rules = new Map<
    string,
    { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[]
  >();
  const owners = new Map<string, string | null>();
  for (const [field, rule] of schemas) {
    const terms = descriptorEvidence(spec, field, rule);
    for (const label of terms.labels)
      owners.set(label, owners.has(label) && owners.get(label) !== field ? null : field);
    const items = rules.get(field) ?? [];
    items.push({ rule, terms });
    rules.set(field, items);
  }
  for (const [field, items] of rules)
    for (const { terms } of items) {
      terms.labels = terms.labels
        .filter((label) => label.length && owners.get(label) === field)
        .toSorted((a, b) => b.length - a.length);
      terms.observations = terms.observations.filter((label) => owners.get(label) === field);
    }
  return rules;
}

function acceptsNumericOption(options: readonly InputShape[], value: number) {
  return options.some(
    (option) =>
      (option.type === "number" || (option.type === "integer" && Number.isInteger(value))) &&
      !option.oneOf &&
      !option.anyOf &&
      !option.enum &&
      (typeof option.minimum !== "number" || value >= option.minimum) &&
      (typeof option.maximum !== "number" || value <= option.maximum) &&
      (typeof option.exclusiveMinimum !== "number" || value > option.exclusiveMinimum) &&
      (typeof option.exclusiveMaximum !== "number" || value < option.exclusiveMaximum),
  );
}

function identifies(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  value: JsonValue,
  text: string,
  rule: InputShape,
  terms: ReturnType<typeof descriptorEvidence>,
) {
  const label = listedObservation(normalized(text), field);
  if (!label) return false;
  const calculator = spec.id;
  const { labels, observations, unit, options } = terms;
  if (typeof value === "boolean")
    return (
      rule.type === "boolean" &&
      identifiesBoolean(calculator, field, value, label, labels, observations)
    );
  if (calculator === "gcs" && field === "verbal" && value === "intubated")
    return /^(?:resposta verbal|verbal)[:= ]+(?:nao testavel por intubacao|intubad[oa]|intubated)$/u.test(
      label,
    );
  const name = labels.find(
    (term) => label.startsWith(term) && /^[ :=]/u.test(label.slice(term.length)),
  );
  if (name) {
    const answer = label.slice(name.length).replace(/^\s*[:=]?\s*/u, "");
    const choices = options.filter(
      ({ title }) =>
        typeof title === "string" &&
        (normalized(title) === answer ||
          normalized(title).replace(/\s*\(\d+(?: pontos?)?\)$/u, "") === answer),
    );
    if (choices.length && choices.every((option) => option.const === value)) return true;
    if (
      typeof value === "string" &&
      Array.isArray(rule.enum) &&
      rule.enum.includes(value) &&
      normalized(value) === answer
    )
      return true;
    if (
      typeof value === "number" &&
      (rule.type === "number" || rule.type === "integer") &&
      !rule.oneOf &&
      !rule.anyOf &&
      !rule.enum
    ) {
      const measured = /^([-+]?\d+(?:[.,]\d+)?)\s*(.*)$/u.exec(answer);
      const unitless =
        unit === "razao" || unit === "adimensional" || /(?:count|score|points)$/iu.test(field);
      if (
        measured &&
        numberIs(measured[1], value) &&
        (unit === measured[2] || (unitless && !measured[2]))
      )
        return true;
    }
  }
  if (calculator === "curb-65" && field === "mode" && (value === "curb-65" || value === "crb-65"))
    return (
      /^(?:(?:avaliar|calcular|solicitado|modo[:=]?) (?:escore )?)?(curb-65|crb-65)(?:, .+)?$/u.exec(
        label,
      )?.[1] === value
    );
  if (
    field === "urea" &&
    calculator === "curb-65" &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    const match = /^(ureia|bun)[:= ]+(\d+(?:[.,]\d+)?)\s*(mmol\/l|mg\/dl)$/u.exec(label);
    if (!match || !numberIs(match[2], value.value) || Object.keys(value).length !== 2) return false;
    if (match[1] === "bun") return match[3] === "mg/dl" && value.unit === "bun-mg-dl";
    return value.unit === (match[3] === "mg/dl" ? "mg-dl" : "mmol-l");
  }
  if (typeof value === "number" && acceptsNumericOption(options, value)) {
    const pressure = /^(?:pa|pressao arterial)[:= ]+(\d+)\s*(?:[/x]|por)\s*(\d+)(?: mmhg)?$/u.exec(
      label,
    );
    if (
      pressure &&
      (field === "systolicBloodPressure" ||
        (spec.id === "pressao-arterial-media-pam" && field === "systolicBpMmHg"))
    )
      return numberIs(pressure[1], value);
    if (
      pressure &&
      (field === "diastolicBloodPressure" ||
        (spec.id === "pressao-arterial-media-pam" && field === "diastolicBpMmHg"))
    )
      return numberIs(pressure[2], value);
    const measurementField =
      spec.id === "pressao-arterial-media-pam" && field === "systolicBpMmHg"
        ? "systolicBloodPressure"
        : spec.id === "pressao-arterial-media-pam" && field === "diastolicBpMmHg"
          ? "diastolicBloodPressure"
          : field;
    const match =
      Object.hasOwn(measurements, measurementField) && measurements[measurementField]?.exec(label);
    if (match && numberIs(match[1] ?? match[2] ?? match[3], value)) return true;
  }
  if (field === "sex" && (value === "male" || value === "female"))
    return label.replace(/^sexo[:= ]+/u, "") === (value === "male" ? "masculino" : "feminino");
  return false;
}

// Request-scoped index: reuse only exact source text, not a model's interpretation.
// No patient text or extracted observations survive an extraction request.
export function createScoreEvidenceTextIndex() {
  const cache = new Map<string, readonly { excerpt: string; numbers: readonly number[] }[]>();
  return (text: string) => {
    const existing = cache.get(text);
    if (existing) return existing;
    const clauses = text
      .split(/[;\n]+|(?<=\.)\s+/u)
      .map((statement) => statement.trim())
      .filter(Boolean)
      .map((excerpt) => ({
        excerpt,
        numbers: [...excerpt.matchAll(/[-+]?\d+(?:[.,]\d+)?/gu)].map(([number]) =>
          Number(number.replace(",", ".")),
        ),
      }));
    cache.set(text, clauses);
    return clauses;
  };
}

export type ScoreEvidenceTextIndex = ReturnType<typeof createScoreEvidenceTextIndex>;

/** Resolve only an actual complete supporting clause inside the cited source.
 * A long quote is never stored as evidence for an unrelated value. */
export function supportedScoreExcerpt(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: readonly { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[],
  value: JsonValue,
  excerpt: string,
  source: string,
  index?: ScoreEvidenceTextIndex,
): string | undefined {
  const quote = excerpt.trim().replace(/[.]$/u, "");
  if (!quote || !source.includes(excerpt)) return undefined;
  const statements = index
    ? index(source).map((clause) => clause.excerpt)
    : source
        .split(/[;\n]+|(?<=\.)\s+/u)
        .map((statement) => statement.trim())
        .filter(Boolean);
  const candidates = statements.filter((statement) => {
    const clause = statement.replace(/[.]$/u, "");
    if (!quote.includes(clause) && !clause.includes(quote)) return false;
    return rules.some(
      ({ rule, terms }) =>
        identifies(spec, field, value, statement, rule, terms) &&
        (quote.includes(clause) ||
          (clause.includes(quote) && identifies(spec, field, value, excerpt, rule, terms))),
    );
  });
  const distinct = [...new Set(candidates)];
  return distinct.length === 1 ? distinct[0] : undefined;
}

export function supportsScoreEvidence(
  spec: LeanCalculatorCatalogEntry,
  field: string,
  rules: readonly { rule: InputShape; terms: ReturnType<typeof descriptorEvidence> }[],
  value: JsonValue,
  excerpt: string,
  source: string,
  index?: ScoreEvidenceTextIndex,
) {
  return supportedScoreExcerpt(spec, field, rules, value, excerpt, source, index) !== undefined;
}
