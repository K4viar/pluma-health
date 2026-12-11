import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm, type ParsedFormValues } from "../index";
import { parseLocalDateTime } from "@pluma/medcalc-core/shared/lib/localDateTime";

import {
  patientContext,
  type KdigoAkiInput,
} from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-aki/schema";

const creatinineSection = "Creatinina sérica";
const pediatricSection = "Avaliação pediátrica";
const clinicalSection = "Contexto clínico";

const currentCreatinineField: SimpleCalculatorField = {
  kind: "number",
  name: "serumCreatinineMgDl",
  label: "Creatinina atual",
  unit: "mg/dL",
  min: 0,
  section: creatinineSection,
};

const ageField: SimpleCalculatorField = {
  kind: "integer",
  name: "ageYears",
  label: "Idade",
  unit: "anos",
  min: 0,
  section: clinicalSection,
};
const weightField: SimpleCalculatorField = {
  kind: "number",
  name: "weightKg",
  label: "Peso de referência",
  helper: "Usado nas janelas por volume sem um peso próprio.",
  unit: "kg",
  min: 0,
  section: "Diurese",
};

export const transferFields = [ageField, currentCreatinineField, weightField];

const clinicalFields: SimpleCalculatorField[] = [
  ageField,
  {
    kind: "yes-no",
    name: "startedKrtForAki",
    label: "Iniciou terapia renal substitutiva por LRA?",
    booleanPolicy: "optional-unknown",
    section: clinicalSection,
  },
  {
    kind: "yes-no",
    name: "priorQualifyingCreatinineRise",
    label: "Já houve elevação qualificante da creatinina neste episódio de LRA?",
    helper:
      "Confirme apenas se a elevação da creatinina foi documentada como critério diagnóstico de LRA neste episódio.",
    booleanPolicy: "optional-unknown",
    section: clinicalSection,
  },
];

const pediatricFields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "pediatricEgfrDeclined",
    label: "Houve queda aguda da TFGe pediátrica?",
    booleanPolicy: "optional-unknown",
    section: pediatricSection,
    helper: "Preencha esta via para menores de 18 anos.",
  },
  {
    kind: "number",
    name: "pediatricEgfrMlMin173m2",
    label: "TFGe pediátrica após a queda",
    unit: "mL/min/1,73 m²",
    min: 0,
    section: pediatricSection,
  },
];

const samples = [
  [
    "baselineCreatinine",
    "baselineCreatinineMgDl",
    "baselineCollectedAt",
    "Creatinina basal",
    "Coleta basal",
  ],

  [
    "currentCreatinine",
    "serumCreatinineMgDl",
    "currentCollectedAt",
    "Creatinina atual",
    "Coleta atual",
  ],

  [
    "recentCreatinine",
    "recentCreatinineMgDl",
    "recentCollectedAt",
    "Creatinina comparadora recente",
    "Coleta comparadora",
  ],
] as const;

const creatinineFields: SimpleCalculatorField[] = [
  ...samples.flatMap(([, name, date, label, dateLabel]): SimpleCalculatorField[] => [
    name === currentCreatinineField.name
      ? currentCreatinineField
      : { kind: "number", name, label, unit: "mg/dL", min: 0, section: creatinineSection },
    {
      kind: "datetime-local",
      name: date,
      label: dateLabel,
      section: creatinineSection,
      helper: "Use o mesmo fuso horário em todas as coletas.",
    },
  ]),
  {
    kind: "yes-no",
    name: "riseKnownWithinSevenDays",
    label: "Elevação relativa conhecida ou presumida nos últimos sete dias?",
    helper:
      "Use quando a coleta do basal é antiga, mas o início recente é conhecido pela história clínica.",
    booleanPolicy: "optional-unknown",
    section: creatinineSection,
  },
];

const baseFields = [...clinicalFields, ...pediatricFields, ...creatinineFields];

export function getUrineFields(index: number): SimpleCalculatorField[] {
  const section = `Janela de diurese ${index + 1}`;
  return [
    {
      kind: "select",
      name: `urineMethod${index}`,
      label: "Forma de entrada",
      options: [
        { value: "rate", label: "Taxa já calculada" },
        { value: "volume", label: "Volume coletado" },
      ],

      clearFieldsOnChange: [`urineRate${index}`, `urineVolume${index}`, `urineWeight${index}`],
      section,
    },
    {
      kind: "number",
      name: `urineHours${index}`,
      label: "Duração da janela",
      unit: "h",
      min: 0,
      section,
    },
    {
      kind: "number",
      name: `urineRate${index}`,
      label: "Diurese",
      unit: "mL/kg/h",
      min: 0,
      section,
    },
    {
      kind: "number",
      name: `urineVolume${index}`,
      label: "Volume coletado",
      unit: "mL",
      min: 0,
      section,
    },
    {
      kind: "number",
      name: `urineWeight${index}`,
      label: "Peso nesta janela (opcional)",
      unit: "kg",
      min: 0,
      section,
    },
  ];
}

export function buildFields(windowFields: SimpleCalculatorField[][]) {
  return [...baseFields, weightField, ...windowFields.flat()];
}

const sampleDraft = Schema.Struct({
  mgDl: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  collectedAtUnixMinute: Schema.optional(Schema.Finite.check(Schema.isInt())),
});

const urineDraft = Schema.Struct({
  hours: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
  rateMlKgH: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  volumeMl: Schema.optional(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
  weightKg: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
});

const draftSchema = Schema.Struct({
  ...patientContext,
  baselineCreatinine: sampleDraft,
  currentCreatinine: sampleDraft,
  recentCreatinine: sampleDraft,
  urineWindows: Schema.Array(urineDraft),
  weightKg: Schema.optional(Schema.Finite.check(Schema.isGreaterThan(0))),
}).check(
  Schema.makeFilter((draft) => {
    const issues: Schema.FilterIssue[] = [];
    const current = draft.currentCreatinine.collectedAtUnixMinute;
    if (current === undefined) return issues;
    for (const key of ["baselineCreatinine", "recentCreatinine"] as const) {
      const earlier = draft[key].collectedAtUnixMinute;
      if (earlier !== undefined && earlier >= current) {
        issues.push({
          path: [key, "collectedAtUnixMinute"],
          issue: "a coleta deve ser anterior à coleta atual.",
        });
      }
    }

    return issues;
  }),
);

function completeSample(sample: typeof sampleDraft.Type) {
  const { mgDl, collectedAtUnixMinute } = sample;
  return mgDl === undefined || collectedAtUnixMinute === undefined
    ? undefined
    : { mgDl, collectedAtUnixMinute };
}

export function parseInput(form: SimpleFormState, windowFields: SimpleCalculatorField[][]) {
  const hasVolume = windowFields.some((_, index) => form[`urineMethod${index}`] === "volume");
  const activeFields = [
    ...baseFields,
    ...(hasVolume ? [weightField] : []),
    ...windowFields.flatMap((fields, index) => {
      const method = form[`urineMethod${index}`];
      return fields.filter((field) => {
        if (field.name === `urineRate${index}`) return method === "rate";
        if (field.name === `urineVolume${index}` || field.name === `urineWeight${index}`)
          return method === "volume";
        return true;
      });
    }),
  ];

  const activeFieldNames = activeFields.map((field) => field.name);
  const fieldPaths = Object.fromEntries([
    ...samples.flatMap(([key, mgDl, time]) => [
      [`${key}.mgDl`, mgDl],
      [`${key}.collectedAtUnixMinute`, time],
    ]),
    ...windowFields.flatMap((_, i) => [
      [`urineWindows.${i}.hours`, `urineHours${i}`],
      [`urineWindows.${i}.rateMlKgH`, `urineRate${i}`],
      [`urineWindows.${i}.volumeMl`, `urineVolume${i}`],
      [`urineWindows.${i}.weightKg`, `urineWeight${i}`],
    ]),
  ]);
  const parsed = parseSchemaForm(form, activeFields, draftSchema, {
    fieldPaths,
    optionalFields: activeFieldNames,
    integerFields: ["ageYears"],
    mapInput: (values: ParsedFormValues) => ({
      ...values,
      ...Object.fromEntries(
        samples.map(([key, value, time]) => {
          const raw = values[time];
          const at = typeof raw === "string" ? parseLocalDateTime(raw) : null;
          return [
            key,
            { mgDl: values[value], collectedAtUnixMinute: at ? at.getTime() / 60_000 : undefined },
          ];
        }),
      ),
      urineWindows: windowFields.map((_, i) => ({
        hours: values[`urineHours${i}`],
        rateMlKgH: values[`urineRate${i}`],
        volumeMl: values[`urineVolume${i}`],
        weightKg: values[`urineWeight${i}`],
      })),
    }),
  });
  if (!parsed.input) return { ...parsed, activeFieldNames, input: null };

  const {
    baselineCreatinine,
    currentCreatinine,
    recentCreatinine,
    weightKg,
    urineWindows,
    ...context
  } = parsed.input;
  const lastEnteredWindow = urineWindows.findLastIndex(
    ({ hours, rateMlKgH, volumeMl, weightKg: weightKgLocal }, index) =>
      !!form[`urineMethod${index}`] ||
      [hours, rateMlKgH, volumeMl, weightKgLocal].some((value) => value !== undefined),
  );
  const consecutiveWindows: NonNullable<KdigoAkiInput["urineWindows"]> = [];
  for (const [
    index,
    { hours, rateMlKgH, volumeMl, weightKg: windowWeight },
  ] of urineWindows.entries()) {
    if (index > lastEnteredWindow) break;
    const measurementWeight = windowWeight ?? weightKg;
    if (hours !== undefined && rateMlKgH !== undefined)
      consecutiveWindows.push({ hours, rateMlKgH });
    else if (hours !== undefined && volumeMl !== undefined && measurementWeight !== undefined)
      consecutiveWindows.push({ hours, volumeMl, weightKg: measurementWeight });
    else {
      return {
        ...parsed,
        status: "invalid" as const,
        input: null,
        activeFieldNames,
        formErrors: [
          `Complete ou remova a janela de diurese ${index + 1}. Registre as janelas sem lacunas.`,
        ],
      };
    }
  }
  const input: KdigoAkiInput = {
    ...context,
    baselineCreatinine: completeSample(baselineCreatinine),
    currentCreatinine: completeSample(currentCreatinine),
    recentCreatinine: completeSample(recentCreatinine),
    urineWindows: consecutiveWindows,
  };
  return { ...parsed, input, activeFieldNames };
}
