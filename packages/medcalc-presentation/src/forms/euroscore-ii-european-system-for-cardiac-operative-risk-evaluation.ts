import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  euroscoreIiInputSchema,
  type EuroscoreIiInput,
} from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/schema";

const nyhaOptions = [
  { value: "1", label: "I" },
  { value: "2", label: "II" },
  { value: "3", label: "III" },
  { value: "4", label: "IV" },
];

export const INITIAL_EUROSCORE_II_FORM_STATE: Record<keyof EuroscoreIiInput, string> = {
  ageYears: "",
  sex: "",
  nyhaClass: "",
  hasCcsClass4Angina: "",
  hasInsulinDiabetes: "",
  hasExtracardiacArteriopathy: "",
  hasChronicPulmonaryDisease: "",
  hasPoorMobility: "",
  hasPreviousCardiacSurgery: "",
  renalFunction: "",
  hasActiveEndocarditis: "",
  hasCriticalPreoperativeState: "",
  lvFunction: "",
  hasRecentMi: "",
  pulmonaryPressure: "",
  urgency: "",
  procedureWeight: "",
  hasThoracicAortaSurgery: "",
};

export const euroscoreIiFields: SimpleCalculatorField[] = [
  {
    kind: "number",
    name: "ageYears",
    section: "Fatores do paciente",
    label: "Idade",
    min: 18,
    max: 95,
    step: 1,
    unit: "anos",
    helper: "O modelo original não foi validado acima de 95 anos.",
  },
  {
    kind: "select",
    name: "sex",
    section: "Fatores do paciente",
    label: "Sexo",
    placeholder: "Selecione o sexo",
    options: [
      { value: "male", label: "Masculino" },
      { value: "female", label: "Feminino" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasInsulinDiabetes",
    section: "Fatores do paciente",
    label: "Diabetes em uso de insulina",
    placeholder: "Selecione",
    helper:
      "Considere diabetes tratada com insulina; dieta ou antidiabético oral isoladamente não recebem este coeficiente.",
  },
  {
    kind: "yes-no",
    name: "hasExtracardiacArteriopathy",
    section: "Fatores do paciente",
    label: "Arteriopatia extracardíaca",
    placeholder: "Selecione",
    helper:
      "Claudicação, carótida ocluída ou com estenose >50%, amputação arterial ou intervenção prévia/planejada em aorta abdominal, artérias dos membros ou carótidas.",
  },
  {
    kind: "yes-no",
    name: "hasChronicPulmonaryDisease",
    section: "Fatores do paciente",
    label: "Doença pulmonar crônica",
    placeholder: "Selecione",
    helper: "Uso prolongado de broncodilatador ou corticoide por doença pulmonar.",
  },
  {
    kind: "yes-no",
    name: "hasPoorMobility",
    section: "Fatores do paciente",
    label: "Mobilidade limitada",
    placeholder: "Selecione",
    helper: "Comprometimento grave por disfunção neurológica ou musculoesquelética.",
  },
  {
    kind: "yes-no",
    name: "hasPreviousCardiacSurgery",
    section: "Fatores do paciente",
    label: "Cirurgia cardíaca prévia",
    placeholder: "Selecione",
    helper: "Operação cardíaca maior prévia com abertura do pericárdio.",
  },
  {
    kind: "select",
    name: "renalFunction",
    section: "Fatores do paciente",
    label: "Função renal",
    placeholder: "Selecione a função renal",
    options: [
      { value: "normal", label: "Normal" },
      { value: "moderate", label: "Moderada" },
      { value: "severe", label: "Grave" },
      { value: "dialysis", label: "Diálise" },
    ],
    helper:
      "Use Cockcroft–Gault. A calculadora oficial inclui 50 mL/min na categoria moderada. Se houver diálise, selecione diálise.",
  },
  {
    kind: "yes-no",
    name: "hasActiveEndocarditis",
    section: "Fatores do paciente",
    label: "Endocardite ativa",
    placeholder: "Selecione",
    helper: "Em antibiótico para endocardite no momento da cirurgia.",
  },
  {
    kind: "yes-no",
    name: "hasCriticalPreoperativeState",
    section: "Fatores do paciente",
    label: "Estado pré-operatório crítico",
    placeholder: "Selecione",
    helper:
      "Na mesma internação: TV/FV ou morte súbita abortada, massagem cardíaca, ventilação antes da sala anestésica, inotrópico, BIA/VAD ou IRA com anúria/oligúria <10 mL/h.",
  },
  {
    kind: "select",
    name: "nyhaClass",
    section: "Fatores cardíacos",
    label: "Classe NYHA",
    placeholder: "Selecione a classe",
    options: nyhaOptions,
    helper:
      "I: sem limitação ou sintomas com atividade habitual; II: limitação leve, sintomas com atividade habitual; III: limitação marcada, sintomas com esforço menor que o habitual; IV: sintomas em repouso.",
  },
  {
    kind: "yes-no",
    name: "hasCcsClass4Angina",
    section: "Fatores cardíacos",
    label: "Angina CCS classe IV",
    placeholder: "Selecione",
    helper: "Incapacidade de realizar qualquer atividade sem angina ou angina em repouso.",
  },
  {
    kind: "select",
    name: "lvFunction",
    section: "Fatores cardíacos",
    label: "Função ventricular esquerda",
    placeholder: "Selecione a FEVE",
    options: [
      { value: "good", label: "Boa" },
      { value: "moderate", label: "Moderada" },
      { value: "poor", label: "Ruim" },
      { value: "very-poor", label: "Muito ruim" },
    ],
  },
  {
    kind: "yes-no",
    name: "hasRecentMi",
    section: "Fatores cardíacos",
    label: "Infarto do miocárdio recente",
    placeholder: "Selecione",
    helper: "Dentro de 90 dias antes da operação.",
  },
  {
    kind: "select",
    name: "pulmonaryPressure",
    section: "Fatores cardíacos",
    label: "Pressão pulmonar",
    placeholder: "Selecione a pressão pulmonar",
    options: [
      { value: "normal", label: "Sem hipertensão" },
      { value: "moderate", label: "Moderada" },
      { value: "severe", label: "Grave" },
    ],
    helper: "Classifique pela pressão sistólica da artéria pulmonar (PASP).",
  },
  {
    kind: "select",
    name: "urgency",
    section: "Fatores do procedimento",
    label: "Urgência",
    placeholder: "Selecione a urgência",
    options: [
      { value: "elective", label: "Eletiva" },
      { value: "urgent", label: "Urgente" },
      { value: "emergency", label: "Emergência" },
      { value: "salvage", label: "Salvamento" },
    ],
    helper:
      "Urgente: durante a internação atual, sem possibilidade de alta; emergência: antes do próximo dia útil; salvamento: RCP a caminho da sala ou antes da anestesia (não após a indução).",
  },
  {
    kind: "select",
    name: "procedureWeight",
    section: "Fatores do procedimento",
    label: "Peso do procedimento",
    placeholder: "Selecione o procedimento",
    options: [
      { value: "isolated-cabg", label: "CRM isolada" },
      { value: "single-non-cabg", label: "Procedimento único não CRM" },
      { value: "two-procedures", label: "Dois procedimentos" },
      { value: "three-or-more", label: "Três ou mais procedimentos" },
    ],
    helper:
      "Conte apenas procedimentos cardíacos abertos maiores (CRM, reparo/troca valvar, aorta, defeito estrutural, maze ou tumor cardíaco); TAVI e outras intervenções transcateter não foram validadas.",
  },
  {
    kind: "yes-no",
    name: "hasThoracicAortaSurgery",
    section: "Fatores do procedimento",
    label: "Cirurgia de aorta torácica",
    placeholder: "Selecione",
    helper: "Cirurgia por doença da aorta ascendente, arco ou descendente.",
  },
];

export function buildEuroscoreIiInput(form: SimpleFormState): EuroscoreIiInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, euroscoreIiFields, euroscoreIiInputSchema, {
    numericSelects: ["nyhaClass"],
  });
}
