import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  rodwellSepsisInputSchema,
  rodwellTotalNeutrophilCountSchema,
  type RodwellSepsisInput,
} from "@pluma/medcalc-core/apps/neonatal-pediatrics/rodwell-sepse-neonatal/schema";

type RodwellBooleanCriterionKey = Exclude<keyof RodwellSepsisInput, "totalNeutrophilCount">;

interface RodwellBooleanCriterion {
  kind: "boolean";
  key: RodwellBooleanCriterionKey;
  label: string;
  helper: string;
}

interface RodwellTotalNeutrophilCriterion {
  kind: "total-neutrophil-count";
  key: "totalNeutrophilCount";
  label: string;
  helper: string;
}

type RodwellCriterion = RodwellBooleanCriterion | RodwellTotalNeutrophilCriterion;

const rodwellCriteria: RodwellCriterion[] = [
  {
    kind: "boolean",
    key: "hasAbnormalTotalLeukocyteCount",
    label: "Leucócitos totais anormais",
    helper:
      "Use contagem corrigida por hemácias nucleadas: ≤5.000/mm³; ≥25.000 ao nascer; ≥30.000 entre 12–24 h; >21.000 a partir de 48 h.",
  },
  {
    kind: "total-neutrophil-count",
    key: "totalNeutrophilCount",
    label: "Contagem total de neutrófilos (PMN)",
    helper: "Classifique pela faixa de neutrófilos por peso ao nascer e hora de vida.",
  },
  {
    kind: "boolean",
    key: "hasElevatedImmatureNeutrophilCount",
    label: "Neutrófilos imaturos elevados",
    helper: "Use o limite por peso ao nascer e hora de vida; a unidade é células/mm³.",
  },
  {
    kind: "boolean",
    key: "hasElevatedImmatureToTotalRatio",
    label: "Relação imaturos/totais (I:T) elevada",
    helper:
      "Razão sem unidade; compare com o limite neonatal da hora de vida (por exemplo, >0,16 ao nascer e >0,12 após 120 h).",
  },
  {
    kind: "boolean",
    key: "hasImmatureToMatureRatioAtLeastPoint3",
    label: "Relação imaturos/maduros (I:M) ≥0,30",
    helper: "Razão sem unidade. Só marque se a razão puder ser calculada no esfregaço diferencial.",
  },
  {
    kind: "boolean",
    key: "hasPlateletsAtMost150000",
    label: "Plaquetas ≤150.000/mm³",
    helper:
      "Corte do instrumento original; a adaptação ANVISA 2017 descreve plaquetopenia <150.000/mm³.",
  },
  {
    kind: "boolean",
    key: "hasDegenerativeNeutrophilChanges",
    label: "Alterações degenerativas pronunciadas em neutrófilos",
    helper: "Esfregaço com granulação tóxica, vacuolização citoplasmática ou corpúsculos de Döhle.",
  },
];

const presenceOptions = [
  { value: "present", label: "Presente" },
  { value: "absent", label: "Ausente" },
];

const totalNeutrophilCountOptions = [
  { value: "normal", label: "Normal para idade/peso" },
  { value: "abnormal", label: "Aumentada ou diminuída" },
  { value: "no-mature", label: "Sem neutrófilos maduros" },
];

export const rodwellSepsisFields: SimpleCalculatorField[] = rodwellCriteria.map((criterion) => ({
  kind: "select",
  name: criterion.key,
  label: criterion.label,
  helper: criterion.helper,
  placeholder: "Selecione a classificação",
  options:
    criterion.kind === "total-neutrophil-count" ? totalNeutrophilCountOptions : presenceOptions,
}));

const definitionSchema = Schema.Struct({
  properties: Schema.Struct({
    totalNeutrophilCount: Schema.Struct({
      description: Schema.String,
      oneOf: Schema.Array(
        Schema.Struct({ const: rodwellTotalNeutrophilCountSchema, title: Schema.String }),
      ),
    }),
  }),
});

export function rodwellSepsisFieldsFromSchema(inputSchema: unknown): SimpleCalculatorField[] {
  const { description, oneOf } =
    Schema.decodeUnknownSync(definitionSchema)(inputSchema).properties.totalNeutrophilCount;
  return rodwellSepsisFields.map((field) =>
    field.kind === "select" && field.name === "totalNeutrophilCount"
      ? {
          ...field,
          helper: description,
          options: oneOf.map(({ const: value, title }) => ({
            value,
            label: value === "abnormal" ? "Aumentada ou diminuída" : title,
          })),
        }
      : field,
  );
}

export function buildRodwellSepsisInput(form: SimpleFormState): RodwellSepsisInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, rodwellSepsisFields, rodwellSepsisInputSchema, {
    mapInput: (values) => ({
      ...values,
      hasAbnormalTotalLeukocyteCount: values["hasAbnormalTotalLeukocyteCount"] === "present",
      hasElevatedImmatureNeutrophilCount:
        values["hasElevatedImmatureNeutrophilCount"] === "present",
      hasElevatedImmatureToTotalRatio: values["hasElevatedImmatureToTotalRatio"] === "present",
      hasImmatureToMatureRatioAtLeastPoint3:
        values["hasImmatureToMatureRatioAtLeastPoint3"] === "present",
      hasPlateletsAtMost150000: values["hasPlateletsAtMost150000"] === "present",
      hasDegenerativeNeutrophilChanges: values["hasDegenerativeNeutrophilChanges"] === "present",
    }),
  });
}
