import type { CalculatorCategory, CalculatorIntent, CalculatorMetadata } from "./contracts";

export { calculatorIntents, type CalculatorIntent } from "./contracts";

export interface CalculatorNavigation {
  primaryCategory: CalculatorCategory;
  secondaryCategories: CalculatorCategory[];
  intents: CalculatorIntent[];
  searchAliases: string[];
}

export const NAVIGATION_CATEGORY_LABELS: Record<CalculatorCategory, string> = {
  cardiovascular: "Cardiovascular",
  "thrombosis-bleeding": "Trombose, anticoagulação e sangramento",
  "critical-care-sepsis": "UTI, sepse e deterioração",
  "respiratory-oxygenation": "Respiratório e oxigenação",
  "renal-electrolytes-acid-base": "Rim, eletrólitos e ácido-base",
  "gastro-hepatology": "Gastroenterologia e fígado",
  "emergency-trauma": "Emergência, trauma e queimaduras",
  "neurology-stroke-coma": "Neurologia, AVC e coma",
  "obstetrics-fetal": "Obstetrícia e feto",
  "neonatal-pediatrics": "Pediatria e neonatologia",
  "pharmacology-dosing-conversions": "Farmacologia, doses e conversões",
  "oncology-hematology": "Oncologia e hematologia",
  "rheumatology-dermatology": "Reumatologia e dermatologia",
  "endocrine-metabolic-nutrition": "Endócrino, metabólico e nutrição",
  "perioperative-anesthesia": "Perioperatório e anestesia",
  "functional-palliative": "Funcionalidade e paliativos",
  "habits-screening-prevention": "Hábitos, rastreio e prevenção",
};

export const CALCULATOR_INTENT_LABELS: Record<CalculatorIntent, string> = {
  "risk-prognosis": "Risco/prognóstico",
  "diagnosis-triage": "Diagnóstico/triagem",
  "severity-classification": "Gravidade/classificação",
  "dosing-infusion": "Dose/infusão",
  conversion: "Conversão",
  "growth-percentiles": "Crescimento/percentis",
  "laboratory-equation": "Equação laboratorial",
  "procedure-support": "Apoio a procedimento",
  "monitoring-follow-up": "Monitoramento/seguimento",
};

export const NAVIGATION_OVERRIDES = {
  "light-criteria": {
    intents: ["diagnosis-triage", "laboratory-equation"],
    searchAliases: ["derrame pleural", "critérios de Light"],
  },
  "ciwa-ar": {
    secondaryCategories: ["emergency-trauma", "habits-screening-prevention"],
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["abstinência alcoólica", "delirium tremens"],
  },
  "rox-index": {
    secondaryCategories: ["critical-care-sepsis", "emergency-trauma"],
    intents: ["monitoring-follow-up", "risk-prognosis"],
    searchAliases: ["ROX", "CNAF", "HFNC", "cânula nasal de alto fluxo"],
  },
  "atrial-fibrillation-risk": {
    secondaryCategories: ["thrombosis-bleeding"],
    intents: ["risk-prognosis", "severity-classification"],
    searchAliases: [
      "CHA2DS2-VASc",
      "CHA₂DS₂-VASc",
      "CHADS",
      "CHADS2",
      "HAS-BLED",
      "FA",
      "fibrilação atrial",
    ],
  },
  "das28-rheumatoid-arthritis": {
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["DAS28", "DAS-28", "PCR", "VHS", "artrite reumatoide"],
  },
  "coma-scales": {
    secondaryCategories: ["critical-care-sepsis", "neonatal-pediatrics"],
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["Glasgow", "GCS", "GCS-P", "FOUR", "Raimondi", "coma pediátrico"],
  },
  "upper-gi-bleeding-risk": {
    secondaryCategories: ["gastro-hepatology", "emergency-trauma"],
    intents: ["risk-prognosis", "diagnosis-triage"],
    searchAliases: [
      "AIMS65",
      "Rockall",
      "Blatchford",
      "Glasgow-Blatchford",
      "sangramento digestivo alto",
      "HDA",
    ],
  },
  "acute-appendicitis-risk": {
    secondaryCategories: ["gastro-hepatology"],
    intents: ["diagnosis-triage", "risk-prognosis"],
    searchAliases: ["Alvarado", "AIR", "appendicitis", "apendicite"],
  },
  "acute-pancreatitis-risk": {
    secondaryCategories: ["emergency-trauma"],
    intents: ["risk-prognosis", "severity-classification"],
    searchAliases: ["BISAP", "Ranson", "pancreatite"],
  },
  "capurro-gestational-age": {
    secondaryCategories: ["obstetrics-fetal"],
    intents: ["severity-classification", "procedure-support"],
    searchAliases: ["Capurro", "New Ballard", "idade gestacional", "IG", "somático", "neurológico"],
  },
  "vte-pe-risk": {
    secondaryCategories: ["emergency-trauma", "cardiovascular", "oncology-hematology"],
    intents: ["diagnosis-triage", "risk-prognosis"],
    searchAliases: [
      "TEP",
      "EP",
      "TVP",
      "TEV",
      "Wells",
      "PERC",
      "PESI",
      "sPESI",
      "Padua",
      "Caprini",
      "Khorana",
    ],
  },
  "renal-function-and-dosing": {
    secondaryCategories: ["pharmacology-dosing-conversions"],
    intents: [
      "laboratory-equation",
      "dosing-infusion",
      "severity-classification",
      "monitoring-follow-up",
    ],
    searchAliases: [
      "CKD-EPI",
      "MDRD",
      "clearance",
      "eGFR",
      "dose renal",
      "vancomicina",
      "KDIGO LRA",
      "KDIGO DRC",
    ],
  },
  "drug-conversions": {
    intents: ["conversion", "dosing-infusion"],
    searchAliases: ["opioides", "benzodiazepínicos", "corticoides", "equivalência", "conversão"],
  },
  "infusion-conversions": {
    secondaryCategories: ["critical-care-sepsis", "neonatal-pediatrics"],
    intents: ["conversion", "dosing-infusion"],
    searchAliases: ["gotas/min", "mL/h", "mcg/kg/min", "mg/kg/h", "infusão"],
  },
  "sedation-delirium": {
    secondaryCategories: ["perioperative-anesthesia", "neurology-stroke-coma"],
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["RASS", "SAS", "Ramsay", "CAM-ICU", "delirium", "sedação"],
  },
  "acid-base-oxygenation": {
    secondaryCategories: ["respiratory-oxygenation", "critical-care-sepsis"],
    intents: ["laboratory-equation", "diagnosis-triage"],
    searchAliases: [
      "gasometria",
      "anion gap",
      "ânion gap",
      "PaO2/FiO2",
      "P/F",
      "SpO2/FiO2",
      "bicarbonato",
    ],
  },
  "pneumonia-severity": {
    secondaryCategories: ["emergency-trauma", "critical-care-sepsis"],
    intents: ["risk-prognosis", "diagnosis-triage"],
    searchAliases: ["CURB-65", "CRB-65", "PSI", "PORT", "CPIS", "pneumonia"],
  },
  "perioperative-cardiac-risk": {
    secondaryCategories: ["cardiovascular"],
    intents: ["risk-prognosis", "procedure-support"],
    searchAliases: [
      "Lee",
      "RCRI",
      "Lee-Vasc",
      "Goldman",
      "Detsky",
      "EuroSCORE II",
      "perioperatório",
    ],
  },
  "acute-coronary-syndrome-risk": {
    secondaryCategories: ["emergency-trauma", "thrombosis-bleeding"],
    intents: ["risk-prognosis", "diagnosis-triage"],
    searchAliases: ["HEART", "GRACE", "TIMI", "IAM", "SCA", "CRUSADE", "NSTEMI", "STEMI"],
  },
  "heart-failure-risk": {
    intents: ["risk-prognosis", "severity-classification"],
    searchAliases: ["NYHA", "MAGGIC", "GWTG", "insuficiência cardíaca", "IC"],
  },
  "qtc-arrhythmia-risk": {
    secondaryCategories: ["pharmacology-dosing-conversions"],
    intents: ["risk-prognosis", "laboratory-equation"],
    searchAliases: ["QTc", "Tisdale", "arritmia ventricular", "torsades"],
  },
  "cardiovascular-risk-lipids": {
    secondaryCategories: ["endocrine-metabolic-nutrition"],
    intents: ["risk-prognosis", "laboratory-equation"],
    searchAliases: [
      "Framingham",
      "Friedewald",
      "Sampson",
      "LDL",
      "colesterol",
      "risco cardiovascular",
    ],
  },
  "gold-abe": {
    intents: ["severity-classification"],
    searchAliases: ["DPOC", "COPD", "GOLD ABE", "mMRC", "CAAT"],
  },
  "liver-cirrhosis-assessment": {
    secondaryCategories: ["renal-electrolytes-acid-base"],
    intents: ["risk-prognosis", "laboratory-equation"],
    searchAliases: ["Child-Pugh", "MELD", "MELD-Na", "GASA", "SAAG", "cirrose", "ascite"],
  },
  "alcoholic-hepatitis-risk": {
    intents: ["risk-prognosis", "monitoring-follow-up"],
    searchAliases: ["Maddrey", "Lille", "hepatite alcoólica", "hepatopatia alcoólica"],
  },
  "liver-fibrosis-risk": {
    secondaryCategories: ["endocrine-metabolic-nutrition"],
    intents: ["risk-prognosis", "laboratory-equation"],
    searchAliases: ["FIB-4", "NAFLD", "DHGNA", "fibrose hepática"],
  },
  "ibd-activity": {
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["CDAI", "Harvey-Bradshaw", "Mayo", "UCEIS", "Crohn", "retocolite", "DII"],
  },
  "functional-performance-status": {
    secondaryCategories: ["oncology-hematology"],
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["ECOG", "Karnofsky", "KPS", "Lawton", "performance", "Barthel", "Katz", "AVD"],
  },
  "phq-9": {
    intents: ["diagnosis-triage", "severity-classification", "monitoring-follow-up"],
    searchAliases: ["PHQ9", "depressão", "saúde mental"],
  },
  "gad-7": {
    intents: ["diagnosis-triage", "severity-classification", "monitoring-follow-up"],
    searchAliases: ["GAD7", "TAG", "ansiedade generalizada"],
  },
  "audit-c": {
    intents: ["diagnosis-triage"],
    searchAliases: ["AUDIT3", "AUDIT-3", "consumo de álcool"],
  },
  "braden-scale": {
    intents: ["risk-prognosis"],
    searchAliases: ["Braden", "LPP", "lesão por pressão"],
  },
  "palliative-prognosis": {
    secondaryCategories: ["oncology-hematology"],
    intents: ["risk-prognosis"],
    searchAliases: ["PaP", "PPI", "paliativo", "prognóstico paliativo"],
  },
  "dermatology-severity": {
    intents: ["severity-classification", "monitoring-follow-up"],
    searchAliases: ["SCORAD", "PASI", "dermatite atópica", "psoríase"],
  },
  "spine-metastasis-prognosis": {
    secondaryCategories: ["functional-palliative"],
    intents: ["risk-prognosis", "procedure-support"],
    searchAliases: ["Tokuhashi", "Tomita", "metástase vertebral", "coluna"],
  },
  "pregnancy-dating-biometry": {
    secondaryCategories: ["neonatal-pediatrics"],
    intents: ["growth-percentiles", "procedure-support"],
    searchAliases: ["gest-calc", "DPP", "idade gestacional", "biometria fetal", "fetal biometry"],
  },
  "diabetes-acute-metabolic": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["severity-classification", "laboratory-equation"],
    searchAliases: ["DKA", "CAD", "cetoacidose diabética", "HbA1c", "glicemia média estimada"],
  },
  "pediatric-bedside-support": {
    secondaryCategories: ["pharmacology-dosing-conversions", "critical-care-sepsis"],
    intents: ["procedure-support", "dosing-infusion"],
    searchAliases: ["fluidos pediátricos", "TOT", "tubo orotraqueal", "pediatria"],
  },
  "abcd2-ait": {
    secondaryCategories: ["cardiovascular"],
    intents: ["risk-prognosis", "diagnosis-triage"],
  },
  "aldrete-e-kroulik": {
    intents: ["severity-classification", "procedure-support"],
  },
  "apache-ii": {
    intents: ["risk-prognosis", "severity-classification"],
  },
  "apgar-score": {
    secondaryCategories: ["obstetrics-fetal"],
    intents: ["severity-classification"],
  },
  "bishop-score": {
    intents: ["severity-classification", "procedure-support"],
  },
  "bmi-universal": {
    secondaryCategories: ["endocrine-metabolic-nutrition"],
    intents: ["growth-percentiles", "monitoring-follow-up"],
  },
  cage: {
    secondaryCategories: ["functional-palliative"],
    intents: ["diagnosis-triage"],
  },
  "candida-escore": {
    secondaryCategories: ["oncology-hematology"],
    intents: ["risk-prognosis"],
  },
  "carga-tabagica": {
    secondaryCategories: ["respiratory-oxygenation"],
    intents: ["laboratory-equation", "monitoring-follow-up"],
  },
  "classificacao-do-controle-da-asma-gina-2025": {
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "criterios-gelf-linfoma-folicular": {
    intents: ["severity-classification", "procedure-support"],
  },
  "deficit-de-ferro-corporal": {
    secondaryCategories: ["oncology-hematology"],
    intents: ["laboratory-equation", "dosing-infusion"],
  },
  "doses-para-sequencia-rapida-de-iot": {
    secondaryCategories: ["critical-care-sepsis", "pharmacology-dosing-conversions"],
    intents: ["dosing-infusion", "procedure-support"],
  },
  "estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk": {
    intents: ["risk-prognosis"],
  },
  "fisher-hemorragia-subaracnoide": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["severity-classification"],
  },
  "graduacao-na-angina-de-peito-ccs": {
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "hipertermia-maligna": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["diagnosis-triage", "severity-classification"],
  },
  "imc-e-superficie-corporal": {
    intents: ["laboratory-equation"],
  },
  "iss-gravidade-no-trauma": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["severity-classification", "risk-prognosis"],
  },
  "nacional-para-alerta-precoce-2-news-2": {
    secondaryCategories: ["emergency-trauma"],
    intents: ["diagnosis-triage", "monitoring-follow-up"],
  },
  "neonatal-bilirubin": {
    intents: ["risk-prognosis", "procedure-support"],
  },
  nihss: {
    secondaryCategories: ["emergency-trauma"],
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "nivel-serico-total-de-fenitoina": {
    secondaryCategories: ["neurology-stroke-coma"],
    intents: ["laboratory-equation", "dosing-infusion"],
  },
  "parkland-queimadura": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["dosing-infusion", "procedure-support"],
  },
  "pressao-arterial-media-pam": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["laboratory-equation", "monitoring-follow-up"],
  },
  "pressao-arterial-na-pediatria-1-a-13-anos": {
    secondaryCategories: ["cardiovascular"],
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "prognostico-no-mieloma-multiplo-r-iss": {
    intents: ["risk-prognosis"],
  },
  "relacao-proteina-creatinina-urinaria-amostra-isolada": {
    intents: ["laboratory-equation"],
  },
  "risco-de-embolia-paradoxal-rope": {
    secondaryCategories: ["cardiovascular"],
    intents: ["risk-prognosis"],
  },
  "risco-de-neutropenia-febril-mascc": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["risk-prognosis"],
  },
  "rodwell-sepse-neonatal": {
    secondaryCategories: ["critical-care-sepsis"],
    intents: ["diagnosis-triage", "severity-classification"],
  },
  "san-francisco-sincope": {
    secondaryCategories: ["cardiovascular"],
    intents: ["risk-prognosis", "diagnosis-triage"],
  },
  "saps-ii-gravidade-em-cti": {
    intents: ["risk-prognosis", "severity-classification"],
  },
  "saturacao-de-transferrina-ist": {
    secondaryCategories: ["endocrine-metabolic-nutrition"],
    intents: ["laboratory-equation"],
  },
  "sevilla-candidemia": {
    secondaryCategories: ["oncology-hematology"],
    intents: ["risk-prognosis"],
  },
  "sic-sepsis-induced-coagulopathy": {
    secondaryCategories: ["thrombosis-bleeding"],
    intents: ["severity-classification", "risk-prognosis"],
  },
  sofa: {
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "sore-throat": {
    secondaryCategories: ["respiratory-oxygenation"],
    intents: ["diagnosis-triage"],
  },
  "tash-risco-de-transfusao-macica": {
    secondaryCategories: ["thrombosis-bleeding"],
    intents: ["risk-prognosis", "procedure-support"],
  },
  "tc-precoce-aspects": {
    secondaryCategories: ["emergency-trauma"],
    intents: ["severity-classification", "diagnosis-triage"],
  },
  "teste-de-fagerstrom": {
    secondaryCategories: ["respiratory-oxygenation"],
    intents: ["severity-classification", "monitoring-follow-up"],
  },
  "testosterona-livre-e-biodisponivel": {
    intents: ["laboratory-equation"],
  },
  "trauma-imaging-rules": {
    secondaryCategories: ["neurology-stroke-coma", "neonatal-pediatrics"],
    intents: ["diagnosis-triage", "procedure-support"],
    searchAliases: ["PECARN", "TCE pediátrico"],
  },
  "volemia-estimada": {
    secondaryCategories: ["emergency-trauma", "critical-care-sepsis"],
    intents: ["laboratory-equation", "procedure-support"],
  },
} satisfies Record<string, Partial<Omit<CalculatorNavigation, "primaryCategory">>>;

const NAVIGATION_OVERRIDE_LOOKUP: Record<
  string,
  Partial<Omit<CalculatorNavigation, "primaryCategory">>
> = NAVIGATION_OVERRIDES;

export function formatNavigationCategory(category: CalculatorCategory): string {
  return NAVIGATION_CATEGORY_LABELS[category];
}

export function formatCalculatorIntent(intent: CalculatorIntent): string {
  return CALCULATOR_INTENT_LABELS[intent];
}

export function getCalculatorNavigation(metadata: CalculatorMetadata): CalculatorNavigation {
  const override = NAVIGATION_OVERRIDE_LOOKUP[metadata.id];

  return {
    primaryCategory: metadata.category,
    secondaryCategories: override?.secondaryCategories ?? [],
    intents: override?.intents ?? [],
    searchAliases: override?.searchAliases ?? [],
  };
}

export function getNavigationCategoriesForCalculator(
  metadata: CalculatorMetadata,
): CalculatorCategory[] {
  const navigation = getCalculatorNavigation(metadata);
  return [navigation.primaryCategory, ...navigation.secondaryCategories];
}
