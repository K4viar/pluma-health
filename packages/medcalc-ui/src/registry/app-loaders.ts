import type { CalculatorComponent } from "./contracts";
import { publicMetadata } from "@pluma/medcalc-core/ported-metadata";
export { publicMetadata as metadataModules };
export const appLoaders: Record<string, () => Promise<{ default: CalculatorComponent }>> = {
  "apps/cardiovascular/acute-coronary-syndrome-risk/App.tsx": () =>
    import("../apps/cardiovascular/acute-coronary-syndrome-risk/App"),
  "apps/cardiovascular/atrial-fibrillation-risk/App.tsx": () =>
    import("../apps/cardiovascular/atrial-fibrillation-risk/App"),
  "apps/cardiovascular/cardiovascular-risk-lipids/App.tsx": () =>
    import("../apps/cardiovascular/cardiovascular-risk-lipids/App"),
  "apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/App.tsx":
    () =>
      import("../apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/App"),
  "apps/cardiovascular/graduacao-na-angina-de-peito-ccs/App.tsx": () =>
    import("../apps/cardiovascular/graduacao-na-angina-de-peito-ccs/App"),
  "apps/cardiovascular/heart-failure-risk/App.tsx": () =>
    import("../apps/cardiovascular/heart-failure-risk/App"),
  "apps/cardiovascular/pressao-arterial-media-pam/App.tsx": () =>
    import("../apps/cardiovascular/pressao-arterial-media-pam/App"),
  "apps/cardiovascular/qtc-arrhythmia-risk/App.tsx": () =>
    import("../apps/cardiovascular/qtc-arrhythmia-risk/App"),
  "apps/critical-care-sepsis/apache-ii/App.tsx": () =>
    import("../apps/critical-care-sepsis/apache-ii/App"),
  "apps/critical-care-sepsis/candida-escore/App.tsx": () =>
    import("../apps/critical-care-sepsis/candida-escore/App"),
  "apps/critical-care-sepsis/ciwa-ar/App.tsx": () =>
    import("../apps/critical-care-sepsis/ciwa-ar/App"),
  "apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/App.tsx": () =>
    import("../apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/App"),
  "apps/critical-care-sepsis/saps-ii-gravidade-em-cti/App.tsx": () =>
    import("../apps/critical-care-sepsis/saps-ii-gravidade-em-cti/App"),
  "apps/critical-care-sepsis/sedation-delirium/App.tsx": () =>
    import("../apps/critical-care-sepsis/sedation-delirium/App"),
  "apps/critical-care-sepsis/sevilla-candidemia/App.tsx": () =>
    import("../apps/critical-care-sepsis/sevilla-candidemia/App"),
  "apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/App.tsx": () =>
    import("../apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/App"),
  "apps/critical-care-sepsis/sofa/App.tsx": () => import("../apps/critical-care-sepsis/sofa/App"),
  "apps/emergency-trauma/acute-appendicitis-risk/App.tsx": () =>
    import("../apps/emergency-trauma/acute-appendicitis-risk/App"),
  "apps/emergency-trauma/iss-gravidade-no-trauma/App.tsx": () =>
    import("../apps/emergency-trauma/iss-gravidade-no-trauma/App"),
  "apps/emergency-trauma/parkland-queimadura/App.tsx": () =>
    import("../apps/emergency-trauma/parkland-queimadura/App"),
  "apps/emergency-trauma/san-francisco-sincope/App.tsx": () =>
    import("../apps/emergency-trauma/san-francisco-sincope/App"),
  "apps/emergency-trauma/sore-throat/App.tsx": () =>
    import("../apps/emergency-trauma/sore-throat/App"),
  "apps/emergency-trauma/tash-risco-de-transfusao-macica/App.tsx": () =>
    import("../apps/emergency-trauma/tash-risco-de-transfusao-macica/App"),
  "apps/emergency-trauma/trauma-imaging-rules/App.tsx": () =>
    import("../apps/emergency-trauma/trauma-imaging-rules/App"),
  "apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/App.tsx": () =>
    import("../apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/App"),
  "apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/App.tsx": () =>
    import("../apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/App"),
  "apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/App.tsx": () =>
    import("../apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/App"),
  "apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/App.tsx": () =>
    import("../apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/App"),
  "apps/endocrine-metabolic-nutrition/volemia-estimada/App.tsx": () =>
    import("../apps/endocrine-metabolic-nutrition/volemia-estimada/App"),
  "apps/functional-palliative/braden-scale/App.tsx": () =>
    import("../apps/functional-palliative/braden-scale/App"),
  "apps/functional-palliative/functional-performance-status/App.tsx": () =>
    import("../apps/functional-palliative/functional-performance-status/App"),
  "apps/functional-palliative/palliative-prognosis/App.tsx": () =>
    import("../apps/functional-palliative/palliative-prognosis/App"),
  "apps/gastro-hepatology/acute-pancreatitis-risk/App.tsx": () =>
    import("../apps/gastro-hepatology/acute-pancreatitis-risk/App"),
  "apps/gastro-hepatology/alcoholic-hepatitis-risk/App.tsx": () =>
    import("../apps/gastro-hepatology/alcoholic-hepatitis-risk/App"),
  "apps/gastro-hepatology/ibd-activity/App.tsx": () =>
    import("../apps/gastro-hepatology/ibd-activity/App"),
  "apps/gastro-hepatology/liver-cirrhosis-assessment/App.tsx": () =>
    import("../apps/gastro-hepatology/liver-cirrhosis-assessment/App"),
  "apps/gastro-hepatology/liver-fibrosis-risk/App.tsx": () =>
    import("../apps/gastro-hepatology/liver-fibrosis-risk/App"),
  "apps/habits-screening-prevention/audit-c/App.tsx": () =>
    import("../apps/habits-screening-prevention/audit-c/App"),
  "apps/habits-screening-prevention/cage/App.tsx": () =>
    import("../apps/habits-screening-prevention/cage/App"),
  "apps/habits-screening-prevention/carga-tabagica/App.tsx": () =>
    import("../apps/habits-screening-prevention/carga-tabagica/App"),
  "apps/habits-screening-prevention/gad-7/App.tsx": () =>
    import("../apps/habits-screening-prevention/gad-7/App"),
  "apps/habits-screening-prevention/phq-9/App.tsx": () =>
    import("../apps/habits-screening-prevention/phq-9/App"),
  "apps/habits-screening-prevention/teste-de-fagerstrom/App.tsx": () =>
    import("../apps/habits-screening-prevention/teste-de-fagerstrom/App"),
  "apps/neonatal-pediatrics/apgar-score/App.tsx": () =>
    import("../apps/neonatal-pediatrics/apgar-score/App"),
  "apps/neonatal-pediatrics/bmi-universal/App.tsx": () =>
    import("../apps/neonatal-pediatrics/bmi-universal/App"),
  "apps/neonatal-pediatrics/capurro-gestational-age/App.tsx": () =>
    import("../apps/neonatal-pediatrics/capurro-gestational-age/App"),
  "apps/neonatal-pediatrics/neonatal-bilirubin/App.tsx": () =>
    import("../apps/neonatal-pediatrics/neonatal-bilirubin/App"),
  "apps/neonatal-pediatrics/pediatric-bedside-support/App.tsx": () =>
    import("../apps/neonatal-pediatrics/pediatric-bedside-support/App"),
  "apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/App.tsx": () =>
    import("../apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/App"),
  "apps/neonatal-pediatrics/rodwell-sepse-neonatal/App.tsx": () =>
    import("../apps/neonatal-pediatrics/rodwell-sepse-neonatal/App"),
  "apps/neurology-stroke-coma/abcd2-ait/App.tsx": () =>
    import("../apps/neurology-stroke-coma/abcd2-ait/App"),
  "apps/neurology-stroke-coma/coma-scales/App.tsx": () =>
    import("../apps/neurology-stroke-coma/coma-scales/App"),
  "apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/App.tsx": () =>
    import("../apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/App"),
  "apps/neurology-stroke-coma/nihss/App.tsx": () =>
    import("../apps/neurology-stroke-coma/nihss/App"),
  "apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/App.tsx": () =>
    import("../apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/App"),
  "apps/neurology-stroke-coma/tc-precoce-aspects/App.tsx": () =>
    import("../apps/neurology-stroke-coma/tc-precoce-aspects/App"),
  "apps/obstetrics-fetal/bishop-score/App.tsx": () =>
    import("../apps/obstetrics-fetal/bishop-score/App"),
  "apps/obstetrics-fetal/pregnancy-dating-biometry/App.tsx": () =>
    import("../apps/obstetrics-fetal/pregnancy-dating-biometry/App"),
  "apps/oncology-hematology/criterios-gelf-linfoma-folicular/App.tsx": () =>
    import("../apps/oncology-hematology/criterios-gelf-linfoma-folicular/App"),
  "apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/App.tsx": () =>
    import("../apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/App"),
  "apps/oncology-hematology/risco-de-neutropenia-febril-mascc/App.tsx": () =>
    import("../apps/oncology-hematology/risco-de-neutropenia-febril-mascc/App"),
  "apps/oncology-hematology/saturacao-de-transferrina-ist/App.tsx": () =>
    import("../apps/oncology-hematology/saturacao-de-transferrina-ist/App"),
  "apps/oncology-hematology/spine-metastasis-prognosis/App.tsx": () =>
    import("../apps/oncology-hematology/spine-metastasis-prognosis/App"),
  "apps/perioperative-anesthesia/aldrete-e-kroulik/App.tsx": () =>
    import("../apps/perioperative-anesthesia/aldrete-e-kroulik/App"),
  "apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/App.tsx": () =>
    import("../apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/App"),
  "apps/perioperative-anesthesia/hipertermia-maligna/App.tsx": () =>
    import("../apps/perioperative-anesthesia/hipertermia-maligna/App"),
  "apps/perioperative-anesthesia/perioperative-cardiac-risk/App.tsx": () =>
    import("../apps/perioperative-anesthesia/perioperative-cardiac-risk/App"),
  "apps/pharmacology-dosing-conversions/drug-conversions/App.tsx": () =>
    import("../apps/pharmacology-dosing-conversions/drug-conversions/App"),
  "apps/pharmacology-dosing-conversions/infusion-conversions/App.tsx": () =>
    import("../apps/pharmacology-dosing-conversions/infusion-conversions/App"),
  "apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/App.tsx": () =>
    import("../apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/App"),
  "apps/renal-electrolytes-acid-base/acid-base-oxygenation/App.tsx": () =>
    import("../apps/renal-electrolytes-acid-base/acid-base-oxygenation/App"),
  "apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/App.tsx":
    () =>
      import("../apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/App"),
  "apps/renal-electrolytes-acid-base/renal-function-and-dosing/App.tsx": () =>
    import("../apps/renal-electrolytes-acid-base/renal-function-and-dosing/App"),
  "apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/App.tsx": () =>
    import("../apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/App"),
  "apps/respiratory-oxygenation/gold-abe/App.tsx": () =>
    import("../apps/respiratory-oxygenation/gold-abe/App"),
  "apps/respiratory-oxygenation/light-criteria/App.tsx": () =>
    import("../apps/respiratory-oxygenation/light-criteria/App"),
  "apps/respiratory-oxygenation/pneumonia-severity/App.tsx": () =>
    import("../apps/respiratory-oxygenation/pneumonia-severity/App"),
  "apps/respiratory-oxygenation/rox-index/App.tsx": () =>
    import("../apps/respiratory-oxygenation/rox-index/App"),
  "apps/rheumatology-dermatology/das28-rheumatoid-arthritis/App.tsx": () =>
    import("../apps/rheumatology-dermatology/das28-rheumatoid-arthritis/App"),
  "apps/rheumatology-dermatology/dermatology-severity/App.tsx": () =>
    import("../apps/rheumatology-dermatology/dermatology-severity/App"),
  "apps/thrombosis-bleeding/upper-gi-bleeding-risk/App.tsx": () =>
    import("../apps/thrombosis-bleeding/upper-gi-bleeding-risk/App"),
  "apps/thrombosis-bleeding/vte-pe-risk/App.tsx": () =>
    import("../apps/thrombosis-bleeding/vte-pe-risk/App"),
};
