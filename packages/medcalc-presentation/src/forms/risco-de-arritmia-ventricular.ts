import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  ventricularArrhythmiaRiskInputSchema,
  type VentricularArrhythmiaRiskInput,
} from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/risco-de-arritmia-ventricular/schema";

export const fields: SimpleCalculatorField[] = [
  {
    kind: "integer",
    name: "ageYears",
    label: "Idade",
    placeholder: "68",
    unit: "anos",
    min: 18,
    max: 120,
    step: 1,
  },
  {
    kind: "yes-no",
    name: "isInCardiacCareUnit",
    label: "Paciente internado em unidade de cuidados cardíacos?",
    helper:
      "O Tisdale original foi derivado e validado em pacientes admitidos em unidades de cuidados cardíacos.",
  },
  {
    kind: "yes-no",
    name: "qtcIsAdmissionBazett",
    label: "QTc de admissão calculado por Bazett?",
    helper:
      "Informe o QTc basal/admissional pelo mesmo método do estudo original; não substitua por QTc de seguimento.",
  },
  {
    kind: "yes-no",
    name: "hasFullyPacedVentricularRhythm",
    label: "Ritmo ventricular totalmente estimulado?",
    helper:
      "QTc em ritmo ventricular estimulado requer abordagem específica e fica fora deste fluxo.",
  },
  {
    kind: "select",
    name: "sex",
    label: "Sexo",
    placeholder: "Selecione o sexo",
    options: [
      { value: "male", label: "Masculino" },
      { value: "female", label: "Feminino" },
    ],
  },
  {
    kind: "number",
    name: "potassiumMeqL",
    label: "Potássio sérico",
    placeholder: "4",
    unit: "mEq/L",
    min: 1,
    max: 8,
    step: 0.1,
  },
  {
    kind: "number",
    name: "qtcMs",
    label: "QTc de admissão",
    placeholder: "440",
    unit: "ms",
    min: 250,
    max: 700,
    step: 1,
    helper: "QTc de admissão por Bazett, antes do desfecho previsto pelo escore.",
  },
  {
    kind: "select",
    name: "qtcProlongingDrugCount",
    label: "Fármacos que prolongam QTc",
    placeholder: "Selecione a quantidade",
    options: [
      { value: "none", label: "Nenhum" },
      { value: "one", label: "1 fármaco" },
      { value: "two-or-more", label: "2 ou mais" },
    ],
  },
  { kind: "yes-no", name: "isTakingLoopDiuretic", label: "Uso de diurético de alça" },
  { kind: "yes-no", name: "hasAcuteMyocardialInfarction", label: "Infarto agudo do miocárdio" },
  { kind: "yes-no", name: "hasSepsis", label: "Sepse" },
  { kind: "yes-no", name: "hasHeartFailure", label: "Insuficiência cardíaca" },
];

export function buildInput(form: SimpleFormState): VentricularArrhythmiaRiskInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, fields, ventricularArrhythmiaRiskInputSchema);
}
