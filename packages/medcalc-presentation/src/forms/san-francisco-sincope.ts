import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  sanFranciscoSyncopeInputSchema,
  type SanFranciscoSyncopeInput,
} from "@pluma/medcalc-core/apps/emergency-trauma/san-francisco-sincope/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "yes-no",
    name: "alteredMentalStatus",
    label: "Alteração do estado mental na avaliação",
    helper: "A regra só se aplica quando o paciente retornou ao estado neurológico basal.",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "alcoholOrDrugRelatedLossOfConsciousness",
    label: "Perda de consciência relacionada a álcool ou drogas",
    helper: "Inclua intoxicação ou uso de substância como causa provável do episódio.",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "definiteSeizure",
    label: "Crise convulsiva definida",
    helper:
      "Uma crise definida torna a regra não aplicável; não use para diferenciar síncope de convulsão.",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "headTraumaRelatedLossOfConsciousness",
    label: "Perda de consciência relacionada a trauma craniano",
    helper: "Se o trauma causou a perda de consciência, não aplique CHESS.",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "chfHistory",
    label: "História de insuficiência cardíaca congestiva",
    helper: "História pregressa de insuficiência cardíaca; não substitua por dispneia atual.",
    placeholder: "Selecione",
  },
  {
    kind: "number",
    name: "hematocritPercent",
    label: "Hematócrito",
    placeholder: "38",
    helper:
      "Informe o hematócrito do hemograma em %, não a hemoglobina; o corte original é estritamente <30%.",
    min: 5,
    max: 70,
    step: 0.1,
    unit: "%",
  },
  {
    kind: "yes-no",
    name: "abnormalEcg",
    label: "ECG anormal (ritmo não sinusal ou alteração nova)",
    helper: "Considere qualquer ritmo não sinusal ou alteração nova em relação ao ECG anterior.",
    placeholder: "Selecione",
  },
  {
    kind: "yes-no",
    name: "shortnessOfBreath",
    label: "Queixa de falta de ar",
    helper:
      "Sintoma relatado pelo paciente na avaliação inicial, não apenas uma saturação alterada.",
    placeholder: "Selecione",
  },
  {
    kind: "number",
    name: "systolicBp",
    label: "PAS na triagem",
    placeholder: "120",
    helper:
      "Primeira pressão arterial sistólica registrada na triagem; o corte original é estritamente <90 mmHg.",
    min: 40,
    max: 300,
    unit: "mmHg",
  },
];

export function buildInput(form: SimpleFormState): SanFranciscoSyncopeInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, sanFranciscoSyncopeInputSchema);
}
