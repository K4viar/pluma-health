import type { SimpleCalculatorField, SimpleFormState } from "../index";
import { parseSchemaForm } from "../index";

import { pecarnInputSchema } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/pecarn-head-trauma/schema";

const eligibility = "Aplicabilidade e exclusões";
const shared = "Achados em qualquer idade";
const younger = "Achados em menores de 2 anos";
const older = "Achados de 2 a 17 anos";

function answer(
  name: string,
  label: string,
  section: string,
  helper?: string,
): Extract<SimpleCalculatorField, { kind: "yes-no" }> {
  return {
    kind: "yes-no",
    name,
    label,
    section,
    booleanPolicy: "optional-unknown",
    ...(helper ? { helper } : {}),
  };
}

const requiredFields: SimpleCalculatorField[] = [
  { kind: "integer", name: "ageMonths", label: "Idade", min: 0, unit: "meses completos" },
  { kind: "number", name: "hoursSinceInjury", label: "Tempo desde o trauma", min: 0, unit: "h" },
  { kind: "integer", name: "gcs", label: "Glasgow na avaliação", min: 3, max: 15 },
];

export const fields: SimpleCalculatorField[] = [
  ...requiredFields,
  answer("bluntInjury", "Trauma craniano contuso?", eligibility),
  answer("penetratingInjury", "Trauma penetrante?", eligibility),
  answer(
    "trivialInjury",
    "Mecanismo trivial com apenas escoriação ou laceração no couro cabeludo?",
    eligibility,
    "Queda da própria altura ou impacto contra objeto imóvel ao caminhar ou correr.",
  ),
  answer("brainTumor", "Tumor cerebral conhecido?", eligibility),
  answer(
    "neurologicalDisorder",
    "Condição neurológica prévia que compromete o exame?",
    eligibility,
  ),
  answer("priorNeuroimaging", "Neuroimagem prévia no hospital de origem?", eligibility),
  answer("ventricularShunt", "Derivação ventricular?", eligibility),
  answer("bleedingDisorder", "Distúrbio hemorrágico?", eligibility),
  answer("suspectedAbuse", "Suspeita de violência ou trauma abusivo?", eligibility),
  answer(
    "alteredMentalStatus",
    "Alteração do estado mental?",
    shared,
    "Agitação, sonolência, perguntas repetitivas ou resposta verbal lenta.",
  ),
  {
    kind: "select",
    name: "mechanism",
    label: "Mecanismo do trauma",
    options: [
      { value: "fall", label: "Queda" },
      { value: "severe", label: "Outro mecanismo grave descrito abaixo" },
      { value: "other", label: "Outro mecanismo não grave" },
    ],
    helper:
      "Grave: ejeção do paciente, morte de outro passageiro ou capotamento, pedestre ou ciclista sem capacete atingido por veículo motorizado, ou impacto craniano por objeto de alta energia.",
    section: shared,
    clearFieldsOnChange: ["fallHeightMeters"],
  },
  {
    kind: "number",
    name: "fallHeightMeters",
    label: "Altura da queda",
    min: 0,
    unit: "m",
    section: shared,
  },
  {
    ...answer("lossOfConsciousness", "Houve perda de consciência?", shared),
    clearFieldsOnChange: ["lossOfConsciousnessSeconds"],
  },
  answer(
    "palpableSkullFracture",
    "Fratura craniana palpável ou palpação prejudicada por edema ou deformação do couro cabeludo?",
    younger,
    "Marque desconhecido apenas se o exame não foi realizado.",
  ),
  answer("nonFrontalScalpHematoma", "Hematoma occipital, parietal ou temporal?", younger),
  answer("notActingNormally", "Comportamento fora do habitual segundo o responsável?", younger),
  {
    kind: "number",
    name: "lossOfConsciousnessSeconds",
    label: "Duração da perda de consciência em menores de 2 anos",
    min: 0,
    unit: "s",
    section: younger,
  },
  answer("basilarSkullFractureSigns", "Sinais de fratura de base do crânio?", older),
  answer("vomiting", "Houve vômito?", older),
  answer("severeHeadache", "Cefaleia intensa?", older),
];

const optionalFields = ["mechanism", "fallHeightMeters", "lossOfConsciousnessSeconds"];

export function parseInput(form: SimpleFormState) {
  const activeFields = fields.filter(
    ({ name }) =>
      (name !== "fallHeightMeters" || form["mechanism"] === "fall") &&
      (name !== "lossOfConsciousnessSeconds" || form["lossOfConsciousness"] === "yes"),
  );
  return {
    ...parseSchemaForm(form, activeFields, pecarnInputSchema, { optionalFields }),
    activeFieldNames: activeFields.map(({ name }) => name),
  };
}
