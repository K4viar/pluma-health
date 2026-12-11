import { Schema } from "effect";
import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  leeVascInputSchema,
  type LeeVascInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee-vasc/schema";

export const leeVascFields: SimpleCalculatorField[] = [
  { kind: "number", name: "ageYears", label: "Idade", unit: "anos", min: 18, max: 120, step: 1 },
  {
    kind: "checkbox",
    name: "hasCoronaryArteryDisease",
    label: "Doença arterial coronariana",
    helper: "Antecedente de IAM, angina ou DAC documentada.",
  },
  {
    kind: "checkbox",
    name: "hasCongestiveHeartFailure",
    label: "Insuficiência cardíaca",
    helper: "Diagnóstico prévio de insuficiência cardíaca.",
  },
  { kind: "checkbox", name: "hasCopd", label: "DPOC", helper: "Diagnóstico prévio de DPOC." },
  {
    kind: "checkbox",
    name: "hasCreatinineGreaterThan1Point8MgDl",
    label: "Creatinina >1,8 mg/dL",
    helper:
      "Use a creatinina pré-operatória. A tabela SBC 2024 usa >1,8 mg/dL. O resumo de Bertges usa ≥1,8 mg/dL.",
  },
  {
    kind: "checkbox",
    name: "hasEverSmoked",
    label: "Tabagismo atual ou prévio",
    helper: "Inclua quem já fumou, independentemente do tempo desde a cessação.",
  },
  {
    kind: "checkbox",
    name: "hasInsulinDependentDiabetes",
    label: "Diabetes dependente de insulina",
    helper: "Diabetes tratado com insulina no pré-operatório.",
  },
  {
    kind: "checkbox",
    name: "hasLongTermBetaBlockerTherapy",
    label: "Betabloqueador crônico",
    helper: "Uso crônico antes da cirurgia; este item não é indicação para iniciar o fármaco.",
  },
  {
    kind: "checkbox",
    name: "hasPriorCabgOrPci",
    label: "CRM ou ICP prévias",
    helper: "Revascularização coronária prévia.",
  },
];

export function buildLeeVascInput(form: SimpleFormState): LeeVascInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, leeVascFields, leeVascInputSchema);
}

const formDescriptor = Schema.Struct({
  properties: Schema.Struct({ hasPriorCabgOrPci: Schema.Struct({ description: Schema.String }) }),
});

export function leeVascFieldHelpFromSchema(inputSchema: unknown): SimpleCalculatorField[] {
  const { properties } = Schema.decodeUnknownSync(formDescriptor)(inputSchema);

  return leeVascFields.map((field) =>
    field.name === "hasPriorCabgOrPci"
      ? { ...field, helper: properties.hasPriorCabgOrPci.description }
      : field,
  );
}
