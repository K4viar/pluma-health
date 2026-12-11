import { Schema } from "effect";
import { fieldSchemas } from "@pluma/medcalc-core/calculator-fields";
import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";
import {
  isAmbiguousThousandsGrouping,
  parseFiniteNumber,
} from "@pluma/medcalc-core/shared/lib/numbers";
import { specializedFieldHints } from "@pluma/medcalc-presentation/native-form";
import { PEDIATRIC_GCS_OPTIONS_BY_AGE } from "@pluma/medcalc-presentation/instruments/glasgow-pediatrica";
import {
  CATEGORY_NAMES,
  fetalMeasurementDisplays,
} from "@pluma/medcalc-presentation/instruments/fetal-biometry";

export const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isTextList = Schema.is(Schema.Array(Schema.String));
const scalarSchema = Schema.Union([Schema.String, Schema.Number, Schema.Boolean, Schema.Null]);
const isScalar = Schema.is(scalarSchema);
const hintsSchema = Schema.Struct({
  fields: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        label: Schema.String,
        helper: Schema.optional(Schema.String),
        section: Schema.optional(Schema.String),
        mode: Schema.optional(Schema.String),
        options: Schema.optional(
          Schema.Array(Schema.Struct({ value: Schema.String, label: Schema.String })),
        ),
        scale: Schema.optional(
          Schema.Array(
            Schema.Struct({
              value: scalarSchema,
              label: Schema.String,
              detail: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
});
const readHints = Schema.decodeUnknownOption(hintsSchema);
type Scalar = string | number | boolean | null;
type RecordValue = Readonly<Record<string, unknown>>;
type Hints = NonNullable<typeof hintsSchema.Type.fields>;
export type Draft = Readonly<Record<string, string>>;

interface BaseField {
  label: string;
  helper: string | undefined;
  required: boolean;
  section?: string | undefined;
}

export type FieldNode = BaseField &
  (
    | { kind: "object"; fields: readonly { name: string; node: FieldNode }[] }
    | { kind: "array"; item: FieldNode; limit: number | undefined }
    | { kind: "number"; integer: boolean; signed: boolean; minimum?: number; maximum?: number }
    | { kind: "local-minute" }
    | { kind: "text"; format: string | undefined }
    | {
        kind: "choice";
        options: readonly { value: Scalar; label: string; detail?: string | undefined }[];
      }
    | { kind: "variant"; options: readonly FieldNode[] }
    | { kind: "fixed"; value: Scalar }
  );

const vocabulary: Readonly<Record<string, string>> = {
  age: "Idade",
  ageYears: "Idade (anos)",
  ageMonths: "Idade (meses)",
  ageHours: "Idade (h)",
  sex: "Sexo",
  weightKg: "Peso (kg)",
  heightCm: "Altura (cm)",
  gestationalAgeWeeks: "Idade gestacional (semanas)",
  gestationalAgeDays: "Idade gestacional (dias)",
  gaWeeks: "Idade gestacional (semanas)",
  gaDays: "Idade gestacional (dias)",
  birthDate: "Data de nascimento",
  referenceDate: "Data de referência",
  birthWeightGrams: "Peso ao nascer (g)",
  gestationalAge: "Idade gestacional",
  headCircumferenceCm: "Perímetro cefálico (cm)",
  measurements: "Medidas",
  edd: "Data provável do parto",
  dumDate: "Data da última menstruação",
  usgDate: "Data da ultrassonografia",
  usgDays: "Dias na ultrassonografia",
  usgWeeks: "Semanas na ultrassonografia",
  manualDays: "Dias informados",
  manualWeeks: "Semanas informadas",
  isFirstUltrasound: "É a primeira ultrassonografia?",
  qtMs: "Intervalo QT (ms)",
  qrsDurationMs: "Duração do QRS (ms)",
  rrMs: "Intervalo RR (ms)",
  heartRate: "Frequência cardíaca (bpm)",
  rhythmContext: "Contexto do ritmo",
  oxygenSaturation: "Saturação de oxigênio",
  respiratoryRate: "Frequência respiratória",
  diastolicBloodPressure: "Pressão arterial diastólica",
  systolicBloodPressure: "Pressão arterial sistólica",
  diastolicMmHg: "Pressão diastólica (mmHg)",
  systolicMmHg: "Pressão sistólica (mmHg)",
  baselineCreatinine: "Creatinina basal",
  currentCreatinine: "Creatinina atual",
  recentCreatinine: "Creatinina recente",
  serumCreatinineMgDl: "Creatinina sérica (mg/dL)",
  mgDl: "Concentração (mg/dL)",
  collectedAtUnixMinute: "Data e hora da coleta",
  urineWindows: "Janelas de diurese",
  startedKrtForAki: "Início de terapia renal substitutiva por LRA",
  isPregnant: "Gestação",
  urea: "Ureia",
  glucose: "Glicemia",
  sodium: "Sódio",
  potassium: "Potássio",
  bicarbonate: "Bicarbonato",
  chloride: "Cloreto",
  bilirubin: "Bilirrubina",
  bilirubinTotal: "Bilirrubina total",
  platelets: "Plaquetas",
  albumin: "Albumina",
  confusion: "Confusão",
  pulse: "Pulso",
  eye: "Abertura ocular",
  verbal: "Resposta verbal",
  motor: "Resposta motora",
  appearance: "Cor",
  grimace: "Resposta a estímulo",
  activity: "Tônus muscular",
  respiration: "Respiração",
  timeMinute: "Minuto de vida",
  operation: "Operação",
  mode: "Modo",
  protocol: "Protocolo",
  phase: "Fase",
  respiratory: "Respiratório",
  coagulation: "Coagulação",
  hepatic: "Hepático",
  cardiovascular: "Cardiovascular",
  neurologic: "Neurológico",
  renal: "Renal",
  inUse: "Em uso",
  respiratorySupport: "Suporte respiratório",
  population: "População",
  "regular-unpaced": "Ritmo regular sem estimulação",
  "irregular-or-ventricular-paced": "Ritmo irregular ou estimulado por marcapasso ventricular",
  standard: "Referência geral",
  "down-syndrome": "Síndrome de Down",
  "turner-syndrome": "Síndrome de Turner",
  achondroplasia: "Acondroplasia",
  preterm: "Prematuros",
  "williams-beuren": "Síndrome de Williams-Beuren",
  bmi: "IMC",
  height: "Altura",
  weight: "Peso",
  headCircumference: "Perímetro cefálico",
  length: "Comprimento",
  zscore: "Escore Z",
  "post-endoscopy": "Pós-endoscopia",
  "wells-pe": "Wells para TEP",
  "wells-dvt": "Wells para TVP",
  "age-adjusted-d-dimer": "D-dímero ajustado pela idade",
  perc: "PERC",
  years: "YEARS",
  "canadian-ct-head": "Canadian CT Head Rule",
  "canadian-c-spine": "Canadian C-Spine Rule",
  "nexus-c-spine": "NEXUS cervical",
  "ottawa-ankle": "Ottawa para tornozelo",
  "ottawa-knee": "Ottawa para joelho",
  "feu-ng-ml": "ng/mL FEU",
  "ddu-ng-ml": "ng/mL DDU",
  "bun-mg-dl": "BUN (mg/dL)",
  "urea-mg-dl": "Ureia (mg/dL)",
  "urea-mmol-l": "Ureia (mmol/L)",
  "pao2-mm-hg": "PaO₂ (mmHg)",
  "spo2-percent": "SpO₂ (%)",
  ga: "Idade gestacional (semanas)",
  measureType: "Método de medição",
  isUnderPhototherapy: "Fototerapia em curso",
  risk: "Fatores de risco presentes",
  noRisk: "Ausência de fatores confirmada",
  confirmedAbsent: "Confirmo ausência dos fatores aplicáveis",
  factors: "Fatores de risco",
  intermediate: "Intermediário",
  chartType: "Tipo de curva",
  displayMode: "Visualização",
  pao2: "PaO₂",
  fio2: "FiO₂",
  score: "Pontuação",
  totalScore: "Pontuação total",
  severity: "Gravidade",
  severityBand: "Faixa de gravidade",
  warning: "Aviso",
  summary: "Resumo",
  assessment: "Avaliação",
  interpretation: "Interpretação",
  recommendationLevel: "Nível de recomendação",
  recommendations: "Orientações",
  warnings: "Avisos",
  message: "Mensagem",
  value: "Valor",
  mean: "Média",
  sd: "Desvio padrão",
  zScore: "Escore Z",
  percentile: "Percentil",
  results: "Resultados",
  label: "Nome",
  unit: "Unidade",
  scoreCompleteness: "Completude do escore",
  untestableItems: "Itens não testáveis",
  guidanceNotes: "Orientações",
  untestableJustification: "Justificativa para itens não testáveis",
  item1a: "1a. Nível de consciência",
  item1b: "1b. Perguntas de orientação",
  item1c: "1c. Comandos",
  item2: "2. Melhor olhar conjugado",
  item3: "3. Campos visuais",
  item4: "4. Paralisia facial",
  item5a: "5a. Motor do braço esquerdo",
  item5b: "5b. Motor do braço direito",
  item6a: "6a. Motor da perna esquerda",
  item6b: "6b. Motor da perna direita",
  item7: "7. Ataxia de membros",
  item8: "8. Sensibilidade",
  item9: "9. Melhor linguagem",
  item10: "10. Disartria",
  item11: "11. Extinção e desatenção",
  male: "Masculino",
  female: "Feminino",
  M: "Masculino",
  F: "Feminino",
  "not-testable": "Não testável",
  intubated: "Intubado",
  none: "Nenhum",
  mild: "Leve",
  moderate: "Moderado",
  severe: "Grave",
  "very-severe": "Muito grave",
  low: "Baixo",
  high: "Alto",
  critical: "Crítico",
  partial: "Parcial",
  complete: "Completo",
  "partial-with-untestable-items": "Parcial, com itens não testáveis",
  "pre-endoscopy": "Pré-endoscopia",
  qsofa: "qSOFA",
  sofa: "SOFA",
  "crb-65": "CRB-65",
  "curb-65": "CURB-65",
  aap: "AAP",
  sbp: "SBP",
  bhutani: "Bhutani",
  chart: "Curva",
  adult: "Adulto",
  olderAdult: "Idoso",
  prepregnancy: "Pré-gestacional",
  applicability: "Aplicabilidade",
  IG_MANUAL: "Idade gestacional informada",
  DUM: "Data da última menstruação",
  USG: "Ultrassonografia",
  "dose-to-rate": "Dose para vazão",
  "rate-to-dose": "Vazão para dose",
  "drops-to-rate": "Gotas/min para mL/h",
  "rate-to-drops": "mL/h para gotas/min",
  correctedSodiumKatz: "Sódio corrigido por Katz",
  correctedSodiumHillier: "Sódio corrigido por Hillier",
  serumOsmolality: "Osmolalidade sérica",
  effectiveOsmolality: "Osmolalidade efetiva",
  anionGap: "Ânion gap",
  albuminCorrectedAnionGap: "Ânion gap corrigido pela albumina",
  deltaRatio: "Delta ratio",
  deltaGap: "Delta gap",
  albuminCorrectedCalcium: "Cálcio corrigido pela albumina",
  freeWaterDeficit: "Déficit de água livre",
};

export function labelOf(value: string) {
  if (Object.hasOwn(vocabulary, value)) return vocabulary[value] ?? value;
  const words = value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function displayValue(value: Scalar) {
  if (value === null) return "Não informado";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (typeof value === "number") return String(value).replace(".", ",");
  return vocabulary[value] ?? value;
}

export function fieldHints(calculatorId: string, value: unknown, schema?: unknown): Hints {
  const fields = specializedFieldHints[calculatorId];
  const parsed = readHints(fields ? { fields } : value);
  const hints = parsed._tag === "Some" ? (parsed.value.fields ?? []) : [];
  if (calculatorId !== "fetal-biometry") return hints;
  return [
    ...hints,
    ...(fetalMeasurementDisplays(schema) ?? []).map((measurement) => ({
      name: measurement.id,
      label: measurement.namePt,
      section: CATEGORY_NAMES[measurement.category],
      helper: `Faixa de referência: ${measurement.minGa}–${measurement.maxGa} semanas.`,
    })),
  ];
}

function readProperties(source: RecordValue) {
  return isRecord(source.properties) ? source.properties : {};
}

function readRequired(source: RecordValue) {
  return isTextList(source.required) ? source.required : [];
}

function lit(source: unknown) {
  if (!isRecord(source)) return undefined;
  if (isScalar(source.const)) return source.const;
  if (Array.isArray(source.enum) && source.enum.length === 1 && isScalar(source.enum[0]))
    return source.enum[0];
  return undefined;
}

function branchTargets(source: RecordValue) {
  const members = source.oneOf ?? source.anyOf;
  return Array.isArray(members) ? members.filter(isRecord) : [];
}

function acceptsScalar(source: RecordValue, value: Scalar): boolean {
  if (isScalar(source.const) && source.const !== value) return false;
  if (Array.isArray(source.enum) && !source.enum.includes(value)) return false;
  if (source.type === "integer" && (typeof value !== "number" || !Number.isInteger(value)))
    return false;
  if (source.type === "number" && typeof value !== "number") return false;
  if (source.type === "boolean" && typeof value !== "boolean") return false;
  if (source.type === "string" && typeof value !== "string") return false;
  if (source.type === "null" && value !== null) return false;
  if (typeof source.minimum === "number" && (typeof value !== "number" || value < source.minimum))
    return false;
  if (typeof source.maximum === "number" && (typeof value !== "number" || value > source.maximum))
    return false;
  const branches = branchTargets(source);
  return !branches.length || branches.some((branch) => acceptsScalar(branch, value));
}

function branchLabel(branch: RecordValue, index: number, siblings: readonly RecordValue[]) {
  if (typeof branch.title === "string") return branch.title;
  if (branch.type === "null") return "Não informado";
  const properties = readProperties(branch);
  const fixed = ["mode", "phase", "operation", "protocol"].flatMap((key) => {
    const value = lit(properties[key]);
    return typeof value === "string" ? [displayValue(value)] : [];
  });
  const unique = readRequired(branch).filter((name) =>
    siblings.some((other) => !readRequired(other).includes(name)),
  );
  if (fixed.length) {
    const prefix = fixed.join(" · ");
    const duplicate =
      siblings.filter((other) =>
        ["mode", "phase", "operation", "protocol"].every(
          (key) => lit(readProperties(other)[key]) === lit(properties[key]),
        ),
      ).length > 1;
    if (!duplicate) return prefix;
    const ranged = Object.entries(properties).find(
      ([key, property]) =>
        isRecord(property) &&
        (typeof property.minimum === "number" || typeof property.maximum === "number") &&
        siblings.some((other) => {
          const candidate = readProperties(other)[key];
          return (
            isRecord(candidate) &&
            (candidate.minimum !== property.minimum || candidate.maximum !== property.maximum)
          );
        }),
    );
    if (ranged && isRecord(ranged[1])) {
      const { minimum, maximum } = ranged[1];
      const range =
        typeof minimum === "number" && typeof maximum === "number"
          ? `${minimum}–${maximum}`
          : typeof minimum === "number"
            ? `≥ ${minimum}`
            : `≤ ${String(maximum)}`;
      return `${prefix} · ${labelOf(ranged[0])} ${range}`;
    }
    return unique.length
      ? `${prefix} · ${unique.map(labelOf).join(", ")}`
      : `${prefix} (${index + 1})`;
  }
  const choice = Object.entries(properties).find(([, value]) => lit(value) !== undefined);
  if (choice) {
    const value = lit(choice[1]);
    if (value !== undefined)
      return choice[0] === "unit"
        ? displayValue(value)
        : `${labelOf(choice[0])} = ${displayValue(value)}`;
  }
  if (unique.length) return unique.map(labelOf).join(", ");
  if (branch.type === "integer" || branch.type === "number") return "Valor numérico";
  if (branch.type === "string") {
    const vals = Array.isArray(branch.enum) ? branch.enum.filter(isScalar) : [];
    return vals.length ? vals.map(displayValue).join(" / ") : "Texto";
  }
  if (branch.type === "boolean") return "Sim ou Não";
  return index === 0 ? "Avaliação" : `Modo ${index + 1}`;
}

function combineBranch(source: RecordValue, branch: RecordValue, siblings: readonly RecordValue[]) {
  const { oneOf: _oneOf, anyOf: _anyOf, ...base } = source;
  const props = readProperties(base);
  if (!Object.keys(props).length) return { ...base, ...branch };
  const alternativeNames = new Set(siblings.flatMap(readRequired));
  const required = [...new Set([...readRequired(base), ...readRequired(branch)])];
  const retained = Object.fromEntries(
    Object.entries(props).filter(
      ([key]) =>
        !alternativeNames.has(key) ||
        required.includes(key) ||
        Object.hasOwn(readProperties(branch), key),
    ),
  );
  const overrides = Object.fromEntries(
    Object.entries(readProperties(branch)).map(([key, value]) => [
      key,
      value === true ? props[key] : value,
    ]),
  );
  return { ...base, ...branch, properties: { ...retained, ...overrides }, required };
}

function compile(
  source: RecordValue,
  label: string,
  required: boolean,
  hints: Hints,
  name?: string,
  branchConstant = false,
  mode?: string,
): FieldNode {
  const hint =
    hints.find((candidate) => candidate.name === name && candidate.mode === mode) ??
    hints.find((candidate) => candidate.name === name && candidate.mode === undefined);
  const display = isRecord(source["x-medcalc-display"]) ? source["x-medcalc-display"] : undefined;
  const unit = typeof display?.unit === "string" ? display.unit : undefined;
  const base = {
    label: [hint?.label ?? (typeof source.title === "string" ? source.title : label), unit]
      .filter(Boolean)
      .join(" · "),
    helper: typeof source.description === "string" ? source.description : hint?.helper,
    section: hint?.section,
    required,
  };
  if (isScalar(source.const)) {
    return branchConstant || name === undefined
      ? { ...base, kind: "fixed", value: source.const }
      : {
          ...base,
          kind: "choice",
          options: [{ value: source.const, label: displayValue(source.const) }],
        };
  }
  if (source.type === "null") return { ...base, kind: "fixed", value: null };
  if (name === "collectedAtUnixMinute" && source.type === "integer") {
    return { ...base, kind: "local-minute", helper: "Use data e hora no fuso do aparelho." };
  }
  if (hint?.scale) {
    const options = hint.scale.filter(({ value }) => acceptsScalar(source, value));
    if (options.length) return { ...base, kind: "choice", options };
  }
  if (Array.isArray(source.enum)) {
    return {
      ...base,
      kind: "choice",
      options: source.enum.filter(isScalar).map((value) => ({
        value,
        label:
          hint?.options?.find((option) => option.value === String(value))?.label ??
          displayValue(value),
      })),
    };
  }
  const alternatives = branchTargets(source);
  if (
    alternatives.some((branch) => branch.type === "boolean") &&
    alternatives.every((branch) => branch.type === "boolean" || branch.type === "null")
  ) {
    return {
      ...base,
      kind: "choice",
      options: [
        { value: true, label: "Sim" },
        { value: false, label: "Não" },
        { value: null, label: "Não informado" },
      ].filter(({ value }) => acceptsScalar(source, value)),
    };
  }
  if (
    !required &&
    alternatives.length === 2 &&
    alternatives.some((branch) => branch.type === "null")
  ) {
    const text = alternatives.find((branch) => branch.type === "string");
    if (text)
      return compile(
        combineBranch(source, text, alternatives),
        label,
        false,
        hints,
        name,
        branchConstant,
        mode,
      );
  }
  const literalOptions = alternatives.flatMap((branch) => {
    const value = lit(branch);
    return value === undefined
      ? []
      : [
          {
            value,
            label: typeof branch.title === "string" ? branch.title : displayValue(value),
            detail: typeof branch.description === "string" ? branch.description : undefined,
          },
        ];
  });
  if (literalOptions.length && literalOptions.length === alternatives.length) {
    return { ...base, kind: "choice", options: literalOptions };
  }
  if (
    alternatives.length &&
    !alternatives.every(
      (branch) =>
        branch.type === "number" ||
        branch.type === "integer" ||
        ((source.type === "number" || source.type === "integer") &&
          branch.type === undefined &&
          typeof branch.minimum === "number" &&
          typeof branch.maximum === "number"),
    )
  ) {
    return {
      ...base,
      kind: "variant",
      options: alternatives.map((branch, index) => {
        const nameLocal = branchLabel(branch, index, alternatives);
        const option = compile(
          combineBranch(source, branch, alternatives),
          nameLocal,
          true,
          hints,
          undefined,
          true,
          ["mode", "protocol", "phase", "operation"]
            .map((key) => lit(readProperties(branch)[key]))
            .find((value): value is string => typeof value === "string") ?? mode,
        );
        return { ...option, label: nameLocal };
      }),
    };
  }
  if (source.type === "object" || isRecord(source.properties)) {
    const essential = readRequired(source);
    return {
      ...base,
      kind: "object",
      fields: Object.entries(readProperties(source)).flatMap(([key, property]) => {
        if (!isRecord(property)) return [];
        const constant = lit(property);
        const isMode = ["mode", "phase", "operation", "protocol"].includes(key);
        const derived =
          branchConstant && ((isMode && typeof constant === "string") || constant === 0);
        return [
          {
            name: key,
            node: compile(
              derived ? { const: constant } : property,
              labelOf(key),
              essential.includes(key),
              hints,
              key,
              derived,
              mode,
            ),
          },
        ];
      }),
    };
  }
  if (source.type === "array" && isRecord(source.items)) {
    const limit = typeof source.maxItems === "number" ? source.maxItems : undefined;
    return { ...base, kind: "array", item: compile(source.items, "Medição", true, hints), limit };
  }
  if (source.type === "boolean") {
    return {
      ...base,
      kind: "choice",
      options: [
        { value: true, label: "Sim" },
        { value: false, label: "Não" },
      ],
    };
  }
  if (source.type === "number" || source.type === "integer" || alternatives.length) {
    const lowerBounds = [source.minimum, source.exclusiveMinimum].filter(
      (bound) => typeof bound === "number",
    );
    return {
      ...base,
      kind: "number",
      integer:
        source.type === "integer" ||
        (alternatives.every((branch) => branch.type === "integer") && alternatives.length > 0),
      signed: lowerBounds.length ? Math.max(...lowerBounds) < 0 : !alternatives.length,
      ...(typeof source.minimum === "number" ? { minimum: source.minimum } : {}),
      ...(typeof source.maximum === "number" ? { maximum: source.maximum } : {}),
    };
  }
  if (source.type === "string")
    return {
      ...base,
      kind: "text",
      format: typeof source.format === "string" ? source.format : undefined,
    };
  throw new Error(`Campo indisponível na descrição do instrumento (${label}).`);
}

export function compileScoreForm(schema: RecordValue, calculatorId: string) {
  const rules = new Map<string, RecordValue[]>();
  for (const [id, rule] of fieldSchemas(schema)) {
    const choices = rules.get(id) ?? [];
    if (!choices.some((choice) => JSON.stringify(choice) === JSON.stringify(rule)))
      choices.push(rule);
    rules.set(id, choices);
  }
  const properties = Object.fromEntries(
    [...rules].map(([id, choices]) => {
      if (choices.length === 1) return [id, choices[0]];
      if (choices.every((choice) => Array.isArray(choice.enum)))
        return [
          id,
          {
            enum: [
              ...new Set(
                choices.flatMap((choice) => (Array.isArray(choice.enum) ? choice.enum : [])),
              ),
            ],
          },
        ];
      return [id, { anyOf: choices }];
    }),
  );
  return compileForm({ type: "object", properties }, fieldHints(calculatorId, undefined, schema));
}

export function compileForm(schema: RecordValue, hints: Hints) {
  const root = compile(schema, "Método de avaliação", true, hints);
  if (root.kind !== "variant") return root;
  const options = root.options.filter((option) => {
    if (option.kind !== "object") return true;
    const operation = option.fields.find(({ name }) => name === "operation")?.node;
    return (
      operation?.kind !== "fixed" ||
      !["chart", "applicability", "catalog"].includes(String(operation.value))
    );
  });
  return options.length === 1 ? (options[0] ?? root) : { ...root, options };
}

export function numberOfItems(draft: Draft, path: string) {
  return Number(draft[path + "/count"] ?? 0);
}

export function removeBranch(current: Draft, path: string) {
  return Object.fromEntries(
    Object.entries(current).filter(([key]) => !key.startsWith(path + "/") && key !== path),
  );
}

export function buildInput(root: FieldNode, draft: Draft) {
  const errors: Record<string, string> = {};
  const review: { path: string; label: string; value: string }[] = [];

  function encode(node: FieldNode, path: string): unknown {
    const raw = draft[path];
    if (node.kind === "fixed") return node.value;
    if (node.kind === "object") {
      if (!node.required && !Object.keys(draft).some((key) => key.startsWith(path + "/")))
        return undefined;
      return Object.fromEntries(
        node.fields.flatMap(({ name, node: field }) => {
          const value = encode(field, path + "/" + name);
          return value === undefined ? [] : [[name, value]];
        }),
      );
    }
    if (node.kind === "array") {
      const count = numberOfItems(draft, path);
      if (count === 0 && !node.required) return undefined;
      return Array.from({ length: count }, (_, index) => encode(node.item, path + "/" + index));
    }
    if (raw === undefined || raw.trim() === "") {
      if (node.required) errors[path] = `Informe ${node.label.toLocaleLowerCase("pt-BR")}.`;
      return undefined;
    }
    if (node.kind === "variant") {
      const option = node.options[Number(raw)];
      if (!option) {
        errors[path] = "Seleção inválida.";
        return undefined;
      }
      if (option.kind === "object" || option.kind === "fixed")
        review.push({ path, label: node.label, value: option.label });
      return encode(option, path + "/option");
    }
    if (node.kind === "choice") {
      const option = node.options[Number(raw)];
      if (!option) {
        errors[path] = "Seleção inválida.";
        return undefined;
      }
      review.push({ path, label: node.label, value: option.label });
      return option.value;
    }
    if (node.kind === "text") {
      review.push({ path, label: node.label, value: raw.trim() });
      return raw.trim();
    }
    if (node.kind === "local-minute") {
      const date = parseLocalDateTime(raw.trim().replace(" ", "T"));
      if (!date) {
        errors[path] = "Informe data e hora válidas.";
        return undefined;
      }
      review.push({ path, label: node.label, value: date.toLocaleString("pt-BR") });
      return Math.floor(date.getTime() / 60_000);
    }
    const number = parseFiniteNumber(raw);
    if (number === null || (node.integer && !Number.isInteger(number))) {
      errors[path] = node.integer ? "Informe um número inteiro." : "Informe um número válido.";
      return undefined;
    }
    if (node.minimum !== undefined && number < node.minimum) {
      errors[path] = `Valor mínimo: ${displayValue(node.minimum)}.`;
      return undefined;
    }
    if (node.maximum !== undefined && number > node.maximum) {
      errors[path] = `Valor máximo: ${displayValue(node.maximum)}.`;
      return undefined;
    }
    if (isAmbiguousThousandsGrouping(raw)) {
      errors[path] = "Use vírgula para decimais e retire o separador de milhar.";
      return undefined;
    }
    review.push({ path, label: node.label, value: displayValue(number) });
    return number;
  }

  const input = encode(root, "");
  if (review.length === 0) errors[""] = "Informe pelo menos um dado para calcular.";
  return {
    input: !Object.keys(errors).length && isRecord(input) ? input : null,
    candidate: isRecord(input) ? input : null,
    errors,
    review,
  };
}

export function activeFieldPaths(root: FieldNode, draft: Draft, path = ""): readonly string[] {
  if (root.kind === "object")
    return root.fields.flatMap(({ name, node }) =>
      activeFieldPaths(node, draft, path + "/" + name),
    );
  if (root.kind === "variant") {
    const raw = draft[path];
    const option = raw === undefined ? undefined : root.options[Number(raw)];
    return option ? activeFieldPaths(option, draft, path + "/option") : [];
  }
  if (root.kind === "fixed") return [];
  return [path];
}

export function pediatricAgeGroup(
  schema: RecordValue,
  raw: string | undefined,
): "infant" | "child" | undefined {
  if (!raw) return undefined;
  const value = parseFiniteNumber(raw);
  if (value === null || !Number.isInteger(value)) return undefined;
  const age = readProperties(schema).ageMonths;
  if (!isRecord(age)) return undefined;
  const title = branchTargets(age).find(
    (branch) =>
      typeof branch.minimum === "number" &&
      typeof branch.maximum === "number" &&
      value >= branch.minimum &&
      value <= branch.maximum &&
      (branch.title === "infant" || branch.title === "child"),
  )?.title;
  return title === "infant" || title === "child" ? title : undefined;
}

export function pediatricFields(
  root: FieldNode,
  schema: RecordValue,
  raw: string | undefined,
): FieldNode {
  if (root.kind !== "object") return root;
  const ageGroup = pediatricAgeGroup(schema, raw);
  const options =
    ageGroup === "infant" || ageGroup === "child"
      ? PEDIATRIC_GCS_OPTIONS_BY_AGE[ageGroup]
      : undefined;
  return {
    ...root,
    fields: root.fields.flatMap(({ name, node }) => {
      if (name !== "verbal" && name !== "motor") return [{ name, node }];
      return options && node.kind === "choice"
        ? [{ name, node: { ...node, options: options[name] } }]
        : [];
    }),
  };
}
