import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  leeInputSchema,
  type LeeInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee/schema";

export const leeFields: SimpleCalculatorField[] = [
  {
    kind: "checkbox",
    name: "hasHighRiskSurgery",
    label: "Cirurgia de alto risco",
    helper: "Intraperitoneal, intratorácica ou vascular suprainguinal.",
  },
  {
    kind: "checkbox",
    name: "hasIschemicHeartDisease",
    label: "Doença cardíaca isquêmica",
    helper:
      "IAM prévio, prova funcional positiva, angina isquêmica, uso de nitrato ou onda Q patológica.",
  },
  {
    kind: "checkbox",
    name: "hasCongestiveHeartFailure",
    label: "Insuficiência cardíaca",
    helper:
      "História de edema pulmonar, estertores bilaterais ou B3, dispneia paroxística noturna ou redistribuição vascular na radiografia.",
  },
  {
    kind: "checkbox",
    name: "hasCerebrovascularDisease",
    label: "Doença cerebrovascular",
    helper: "AVC ou ataque isquêmico transitório (AIT) prévio.",
  },
  {
    kind: "checkbox",
    name: "hasInsulinTherapyForDiabetes",
    label: "Diabetes em uso de insulina",
    helper: "Insulinoterapia no pré-operatório.",
  },
  {
    kind: "checkbox",
    name: "hasCreatinineGreaterThan2MgDl",
    label: "Creatinina >2,0 mg/dL",
    helper: "Use o valor pré-operatório.",
  },
];

export function buildLeeInput(form: SimpleFormState): LeeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, leeFields, leeInputSchema);
}
