import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import {
  tomitaInputSchema,
  type TomitaInput,
} from "@pluma/medcalc-core/apps/oncology-hematology/spine-metastasis-prognosis/modes/tomita/schema";

const primaryTumorGrowthOptions = [
  { value: "1", label: "crescimento lento" },
  { value: "2", label: "crescimento moderado" },
  { value: "4", label: "crescimento rápido" },
];

const visceralMetastasesOptions = [
  { value: "0", label: "ausentes" },
  { value: "2", label: "tratáveis" },
  { value: "4", label: "intratáveis" },
];

const boneMetastasesOptions = [
  { value: "1", label: "solitária ou isolada" },
  { value: "2", label: "múltiplas" },
];

export const tomitaFields: SimpleCalculatorField[] = [
  {
    kind: "select",
    name: "primaryTumorGrowthPoints",
    label: "Crescimento do tumor primário",
    placeholder: "Selecione crescimento...",
    helper:
      "Exemplos históricos de tabelas de aplicação: lento — mama, tireoide, próstata e carcinoide; moderado — rim, útero e outros; rápido — pulmão, fígado, estômago, cólon e primário desconhecido. Confirme a velocidade com histologia e oncologia atuais.",
    options: primaryTumorGrowthOptions,
  },
  {
    kind: "select",
    name: "visceralMetastasesPoints",
    label: "Metástases viscerais",
    placeholder: "Selecione metástases viscerais...",
    helper:
      "Classificação original: ausentes, tratáveis ou intratáveis. A tratabilidade depende do tumor, terapias disponíveis e avaliação oncológica atual; não é decidida pelo escore.",
    options: visceralMetastasesOptions,
  },
  {
    kind: "select",
    name: "boneMetastasesPoints",
    label: "Metástases ósseas (incluindo coluna)",
    placeholder: "Selecione metástases ósseas...",
    helper:
      "Conte a carga óssea metastática total, incluindo a lesão vertebral índice: solitária/isolada ou múltiplas. Não confunda com o domínio extraespinhal do Tokuhashi.",
    options: boneMetastasesOptions,
  },
];

export function buildTomitaInput(form: SimpleFormState): TomitaInput | null {
  return parseInput(form).input;
}

export function parseInput(form: SimpleFormState) {
  return parseSchemaForm(form, tomitaFields, tomitaInputSchema, {
    numericSelects: [
      "primaryTumorGrowthPoints",
      "visceralMetastasesPoints",
      "boneMetastasesPoints",
    ],
  });
}
