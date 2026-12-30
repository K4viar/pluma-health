import type { ClinicalTrigger } from "@pluma/contracts/medcalc/catalog";
import { registerExpectedClinicalVersionLookup } from "./lean/index";
import { portedMetadata, publicMetadata } from "./ported-metadata";
import type { portedSchemas } from "./ported-schemas";
import { calculatorCategorySchema, type CalculatorMetadata } from "./registry/contracts";

export const calculatorCategories = calculatorCategorySchema.literals;
export const calculatorMetadata = Object.values(portedMetadata);
export const publicCalculatorMetadata = Object.values(publicMetadata);

export type CalculatorId = keyof typeof portedSchemas;

export interface PlumaClinicalTrigger extends ClinicalTrigger {
  readonly contexts: readonly string[];
  readonly vitals: readonly string[];
  readonly labs: readonly string[];
}

function trigger(
  description: string,
  keywords: ClinicalTrigger["keywords"],
  vitals: readonly string[] = [],
  labs: readonly string[] = [],
): PlumaClinicalTrigger {
  return { description, keywords, contexts: [description], vitals, labs };
}

const priorityTriggers: Partial<Record<CalculatorId, PlumaClinicalTrigger>> = {
  "clearance-de-creatinina-ckd-epi": trigger(
    "Estimativa da função renal",
    ["CKD-EPI", "TFGe"],
    [],
    ["creatinina sérica"],
  ),
  "renal-drug-dosing": trigger(
    "Revisão de dose na disfunção renal",
    ["Cockcroft-Gault", "ajuste renal"],
    [],
    ["creatinina sérica"],
  ),
  "conversao-entre-mcg-kg-min-e-ml-h": trigger("Conversão de velocidade de infusão", [
    "bomba de infusão",
    "mcg/kg/min",
    "mL/h",
  ]),
  "acid-base-electrolytes": trigger(
    "Interpretação de distúrbio eletrolítico ou ácido-base",
    ["sódio corrigido", "Katz", "ânion gap corrigido"],
    [],
    ["sódio", "glicemia", "cloro", "bicarbonato", "albumina"],
  ),
  "interpretador-de-gasometria-arterial": trigger(
    "Interpretação de gasometria arterial",
    ["gasometria arterial", "fórmula de Winter"],
    [],
    ["pH", "PaCO₂", "bicarbonato"],
  ),
  "heart-score": trigger(
    "Avaliação de dor torácica",
    ["HEART", "dor torácica", "síndrome coronariana aguda"],
    [],
    ["troponina"],
  ),
  "vte-diagnostic": trigger(
    "Suspeita de tromboembolismo venoso",
    ["Wells TEP", "Wells TVP", "PERC", "YEARS"],
    ["frequência cardíaca", "SpO₂"],
    ["D-dímero"],
  ),
  "pneumonia-disposition": trigger(
    "Avaliação de pneumonia adquirida na comunidade",
    ["PSI", "PORT", "pneumonia"],
    ["pressão arterial", "frequência respiratória", "temperatura", "frequência cardíaca", "SpO₂"],
    ["ureia", "sódio", "glicemia", "hematócrito", "pH arterial"],
  ),
  "upper-gi-bleed": trigger(
    "Avaliação de hemorragia digestiva alta",
    ["Glasgow-Blatchford", "melena", "hematêmese"],
    ["pressão sistólica", "frequência cardíaca"],
    ["ureia", "hemoglobina"],
  ),
  padua: trigger("Avaliação de risco de tromboembolismo na internação clínica", [
    "Pádua",
    "Padua",
    "risco de TEV",
    "imobilidade",
  ]),
  "chads-vasc": trigger("Avaliação de risco tromboembólico na fibrilação atrial", [
    "CHA₂DS₂-VA",
    "CHA2DS2-VASc",
    "fibrilação atrial",
  ]),
  qtc: trigger(
    "Avaliação do intervalo QT corrigido",
    ["QTc", "QT prolongado", "intervalo QT"],
    ["frequência cardíaca"],
  ),
  "nacional-para-alerta-precoce-2-news-2": trigger(
    "Avaliação de deterioração clínica aguda",
    ["NEWS2", "deterioração clínica"],
    [
      "frequência respiratória",
      "SpO₂",
      "pressão sistólica",
      "pulso",
      "temperatura",
      "nível de consciência",
    ],
  ),
  sofa: trigger(
    "Avaliação de disfunção orgânica em paciente crítico",
    ["SOFA", "qSOFA", "sepse", "disfunção orgânica"],
    ["frequência respiratória", "pressão arterial", "Glasgow", "diurese"],
    ["PaO₂", "plaquetas", "bilirrubina", "creatinina"],
  ),
  "curb-65": trigger(
    "Estratificação de gravidade em pneumonia adquirida na comunidade",
    ["CURB-65", "pneumonia"],
    ["frequência respiratória", "pressão arterial"],
    ["ureia"],
  ),
  "has-bled": trigger(
    "Avaliação de risco hemorrágico em anticoagulação",
    ["HAS-BLED", "sangramento", "anticoagulação", "fibrilação atrial"],
    ["pressão arterial"],
    ["INR", "creatinina sérica", "bilirrubina"],
  ),
  "kdigo-ckd": trigger(
    "Estadiamento de doença renal crônica (KDIGO)",
    ["KDIGO DRC", "estadiamento DRC", "albuminúria", "TFGe"],
    [],
    ["TFGe", "relação albumina/creatinina urinária"],
  ),
  "kdigo-aki": trigger(
    "Estadiamento de lesão renal aguda (KDIGO)",
    ["KDIGO LRA", "lesão renal aguda", "IRA", "oligúria"],
    ["diurese"],
    ["creatinina sérica"],
  ),
  "meld-meld-na-cirrose": trigger(
    "Estratificação de gravidade na cirrose hepática",
    ["MELD", "MELD-Na", "cirrose", "insuficiência hepática"],
    [],
    ["bilirrubina", "INR", "creatinina sérica", "sódio"],
  ),
};

export interface CalculatorRegistryEntry extends CalculatorMetadata {
  readonly id: CalculatorId;
  readonly priority: boolean;
  readonly clinicalTriggers: readonly PlumaClinicalTrigger[];
}

// Multi-mode hub containers that group individual engine calculators but are
// not themselves Lean engine calculator IDs. Keeping this static list avoids
// pulling all 151 Effect input schemas into catalog/workspace/Omni bundles.
const nonEngineHubIds = new Set<string>([
  "acute-coronary-syndrome-risk",
  "atrial-fibrillation-risk",
  "cardiovascular-risk-lipids",
  "heart-failure-risk",
  "qtc-arrhythmia-risk",
  "sedation-delirium",
  "acute-appendicitis-risk",
  "diabetes-acute-metabolic",
  "functional-performance-status",
  "palliative-prognosis",
  "acute-pancreatitis-risk",
  "alcoholic-hepatitis-risk",
  "ibd-activity",
  "liver-cirrhosis-assessment",
  "liver-fibrosis-risk",
  "capurro-gestational-age",
  "pediatric-bedside-support",
  "coma-scales",
  "pregnancy-dating-biometry",
  "spine-metastasis-prognosis",
  "perioperative-cardiac-risk",
  "drug-conversions",
  "infusion-conversions",
  "acid-base-oxygenation",
  "renal-function-and-dosing",
  "pneumonia-severity",
  "das28-rheumatoid-arthritis",
  "dermatology-severity",
  "upper-gi-bleeding-risk",
  "vte-pe-risk",
]);

const engineCalculatorIds = new Set<string>(
  calculatorMetadata.map(({ id }) => id).filter((id) => !nonEngineHubIds.has(id)),
);

export function isEngineCalculatorId(id: string): id is CalculatorId {
  return engineCalculatorIds.has(id);
}

export const calculatorRegistry: readonly CalculatorRegistryEntry[] = calculatorMetadata.flatMap(
  (metadata) => {
    if (!isEngineCalculatorId(metadata.id)) return [];
    const clinicalTrigger = priorityTriggers[metadata.id];
    return [
      {
        ...metadata,
        id: metadata.id,
        priority: clinicalTrigger !== undefined,
        clinicalTriggers: clinicalTrigger ? [clinicalTrigger] : [],
      },
    ];
  },
);

const calculatorsById = new Map(calculatorRegistry.map((entry) => [entry.id, entry]));
export function getCalculator(id: string): CalculatorRegistryEntry | undefined {
  return isEngineCalculatorId(id) ? calculatorsById.get(id) : undefined;
}

export const priorityCalculators = calculatorRegistry.filter((entry) => entry.priority);

registerExpectedClinicalVersionLookup((id) => getCalculator(id)?.version);
