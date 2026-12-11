import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  goldmanInputSchema,
  type GoldmanInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-goldman/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    placeholder: "60",
    unit: "anos",
    min: 40,
    max: 120,
    step: 1,
    helper:
      "O estudo original incluiu pacientes com mais de 40 anos em cirurgia não cardíaca; use idade ≥40.",
  },
  {
    kind: "yes-no",
    name: "hasS3GallopOrJvd",
    label: "B3 ou turgência jugular",
    helper: "Marque se qualquer um dos dois achados estiver presente.",
  },
  {
    kind: "yes-no",
    name: "hasMiWithinSixMonths",
    label: "Infarto nos últimos 6 meses",
    helper: "Inclui o limite de 6 meses.",
  },
  {
    kind: "yes-no",
    name: "hasMoreThanFivePvcsPerMinute",
    label: ">5 extrassístoles ventriculares/min",
    helper: "Qualquer registro pré-operatório com mais de cinco por minuto.",
  },
  {
    kind: "yes-no",
    name: "hasNonSinusRhythmOrPacs",
    label: "Ritmo não sinusal ou extrassístoles atriais",
    helper:
      "ECG pré-operatório: qualquer ritmo não sinusal ou ritmo sinusal com extrassístoles atriais.",
  },
  { kind: "yes-no", name: "hasEmergencyOperation", label: "Cirurgia de emergência" },
  {
    kind: "yes-no",
    name: "hasIntraperitonealIntrathoracicOrAorticOperation",
    label: "Cirurgia intraperitoneal, intratorácica ou aórtica",
  },
  {
    kind: "yes-no",
    name: "hasImportantAorticStenosis",
    label: "Estenose aórtica importante",
    helper:
      "Use o critério histórico de estenose aórtica importante/grave documentada ou suspeita.",
  },
  {
    kind: "yes-no",
    name: "hasPoorGeneralMedicalCondition",
    label: "Estado geral ruim",
    helper:
      "Critério histórico; marque se qualquer um estiver presente: PaO₂ <60 mmHg, PaCO₂ >50 mmHg, K <3 mmol/L, HCO₃ <20 mmol/L, BUN >50 mg/dL, creatinina >3 mg/dL, AST anormal, hepatopatia crônica ou restrição ao leito por causa não cardíaca.",
  },
];

export function buildInput(form: SimpleFormState): GoldmanInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, goldmanInputSchema);
}
