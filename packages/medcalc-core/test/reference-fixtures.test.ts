import { describe, expect, it } from "bun:test";
import { evaluateLeanEnvelope, getLeanCatalog } from "../src/lean/index";
import { portedSchemas } from "../src/ported-schemas";
import { calculatorRegistry, priorityCalculators } from "../src/registry";
import {
  evaluateBmiApplicability,
  evaluateBmiGrowthChart,
  evaluateBmiUniversal,
} from "../src/apps/neonatal-pediatrics/bmi-universal/calculate";
import { growthReferenceFixtures } from "../src/apps/neonatal-pediatrics/bmi-universal/utils/lms/reference.fixtures";
import { evaluateCaprini } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/calculate";
import {
  baselineInput as capriniBaseline,
  cumulativeCountFixtures,
} from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/fixtures";
import { evaluateFetalBiometry } from "../src/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/calculate";
import { fixtures as fetalBiometryFixtures } from "../src/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/fixtures";
import { evaluateSampson } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/sampson-nih-ldl/calculate";
import { triglycerideCases } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/sampson-nih-ldl/fixtures";
import { evaluateCiwaAr } from "../src/apps/critical-care-sepsis/ciwa-ar/calculate";
import {
  asamCases,
  assessable as ciwaAssessable,
} from "../src/apps/critical-care-sepsis/ciwa-ar/fixtures";
import { evaluatePecarn } from "../src/apps/emergency-trauma/trauma-imaging-rules/pecarn-head-trauma/calculate";
import {
  baseline as pecarnBaseline,
  eligibilityCases as pecarnEligibility,
  predictorCases as pecarnPredictors,
} from "../src/apps/emergency-trauma/trauma-imaging-rules/pecarn-head-trauma/fixtures";
import { evaluateNewBallard } from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/new-ballard-score/calculate";
import {
  earliest as ballardEarliest,
  latest as ballardLatest,
  maturityCases as ballardCases,
} from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/new-ballard-score/fixtures";
import { evaluateKdigoAki } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-aki/calculate";
import {
  adultWithNormalUrine,
  creatinine as kdigoCreatinine,
  creatinineCases as kdigoAkiCreatinineCases,
  pediatricCases as kdigoAkiPediatricCases,
  urineCases as kdigoAkiUrineCases,
} from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-aki/fixtures";
import { evaluateKdigoCkd } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-ckd/calculate";
import {
  albuminuriaCases as kdigoCkdAlbuminuriaCases,
  gfrCases as kdigoCkdGfrCases,
} from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-ckd/fixtures";
import { evaluateGoldAbe } from "../src/apps/respiratory-oxygenation/gold-abe/calculate";
import {
  abeCases as goldAbeCases,
  baseline as goldBaseline,
  gradeCases as goldGradeCases,
} from "../src/apps/respiratory-oxygenation/gold-abe/fixtures";
import { evaluateLightCriteria } from "../src/apps/respiratory-oxygenation/light-criteria/calculate";
import {
  albuminCases as lightAlbuminCases,
  btsCases as lightBtsCases,
  proteinCases as lightProteinCases,
} from "../src/apps/respiratory-oxygenation/light-criteria/fixtures";
import { evaluateRevisedGeneva } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/revised-geneva/calculate";
import {
  criteriaCases as genevaCriteriaCases,
  revisedCases as genevaRevisedCases,
  simplifiedCases as genevaSimplifiedCases,
  stableAdult as genevaStableAdult,
} from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/revised-geneva/fixtures";
import { evaluateCrusade as eval_0 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/crusade-sangramento-pos-iam/calculate";
import { fixtures as fix_0 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/crusade-sangramento-pos-iam/fixtures";
import { evaluateGrace as eval_1 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/grace-escore-infarto-do-miocardio/calculate";
import { fixtures as fix_1 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/grace-escore-infarto-do-miocardio/fixtures";
import { evaluateHeartScore as eval_2 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/calculate";
import { fixtures as fix_2 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/fixtures";
import { evaluateTimiStemi as eval_3 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-com-supra/calculate";
import { fixtures as fix_3 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-com-supra/fixtures";
import { evaluateTimiNste as eval_4 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-sem-supra/calculate";
import { fixtures as fix_4 } from "../src/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-sem-supra/fixtures";
import { evaluateChadsVasc as eval_5 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/calculate";
import { fixtures as fix_5 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/fixtures";
import { evaluateChads2 as eval_6 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/chads2-escore/calculate";
import { fixtures as fix_6 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/chads2-escore/fixtures";
import { evaluateHasBled as eval_7 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/calculate";
import { fixtures as fix_7 } from "../src/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/fixtures";
import { evaluateFramingham as eval_8 } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/framingham-risco-de-doenca-cardiovascular/calculate";
import { fixtures as fix_8 } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/framingham-risco-de-doenca-cardiovascular/fixtures";
import { evaluateFriedewald as eval_9 } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/friedewald-ldl-colesterol/calculate";
import { fixtures as fix_9 } from "../src/apps/cardiovascular/cardiovascular-risk-lipids/modes/friedewald-ldl-colesterol/fixtures";
import { evaluateHcmRiskScd as eval_10 } from "../src/apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/calculate";
import { fixtures as fix_10 } from "../src/apps/cardiovascular/estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk/fixtures";
import { evaluateCcsAngina as eval_11 } from "../src/apps/cardiovascular/graduacao-na-angina-de-peito-ccs/calculate";
import { fixtures as fix_11 } from "../src/apps/cardiovascular/graduacao-na-angina-de-peito-ccs/fixtures";
import { evaluateNyha as eval_12 } from "../src/apps/cardiovascular/heart-failure-risk/modes/classificacao-funcional-nyha/calculate";
import { fixtures as fix_12 } from "../src/apps/cardiovascular/heart-failure-risk/modes/classificacao-funcional-nyha/fixtures";
import { evaluateMaggic as eval_13 } from "../src/apps/cardiovascular/heart-failure-risk/modes/maggic-insuficiencia-cardiaca/calculate";
import { fixtures as fix_13 } from "../src/apps/cardiovascular/heart-failure-risk/modes/maggic-insuficiencia-cardiaca/fixtures";
import { evaluateGwtgHf as eval_14 } from "../src/apps/cardiovascular/heart-failure-risk/modes/risco-de-mortalidade-na-ic-gwtg/calculate";
import { fixtures as fix_14 } from "../src/apps/cardiovascular/heart-failure-risk/modes/risco-de-mortalidade-na-ic-gwtg/fixtures";
import { evaluateMeanArterialPressure as eval_15 } from "../src/apps/cardiovascular/pressao-arterial-media-pam/calculate";
import { fixtures as fix_15 } from "../src/apps/cardiovascular/pressao-arterial-media-pam/fixtures";
import { evaluateQtc as eval_16 } from "../src/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/calculate";
import { fixtures as fix_16 } from "../src/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/fixtures";
import { evaluateVentricularArrhythmiaRisk as eval_17 } from "../src/apps/cardiovascular/qtc-arrhythmia-risk/modes/risco-de-arritmia-ventricular/calculate";
import { fixtures as fix_17 } from "../src/apps/cardiovascular/qtc-arrhythmia-risk/modes/risco-de-arritmia-ventricular/fixtures";
import { evaluateApache as eval_18 } from "../src/apps/critical-care-sepsis/apache-ii/calculate";
import { fixtures as fix_18 } from "../src/apps/critical-care-sepsis/apache-ii/fixtures";
import { evaluateCandidaScore as eval_19 } from "../src/apps/critical-care-sepsis/candida-escore/calculate";
import { fixtures as fix_19 } from "../src/apps/critical-care-sepsis/candida-escore/fixtures";
import { evaluateNews2 as eval_20 } from "../src/apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/calculate";
import { fixtures as fix_20 } from "../src/apps/critical-care-sepsis/nacional-para-alerta-precoce-2-news-2/fixtures";
import { evaluateSapsIi as eval_21 } from "../src/apps/critical-care-sepsis/saps-ii-gravidade-em-cti/calculate";
import { fixtures as fix_21 } from "../src/apps/critical-care-sepsis/saps-ii-gravidade-em-cti/fixtures";
import { evaluateCamIcu as eval_22 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/cam-icu-delirium/calculate";
import { fixtures as fix_22 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/cam-icu-delirium/fixtures";
import { evaluateRamsay as eval_23 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/ramsay-sedacao/calculate";
import { fixtures as fix_23 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/ramsay-sedacao/fixtures";
import { evaluateRass as eval_24 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/rass-agitacao-sedacao/calculate";
import { fixtures as fix_24 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/rass-agitacao-sedacao/fixtures";
import { evaluateSas as eval_25 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/sas-agitacao-sedacao/calculate";
import { fixtures as fix_25 } from "../src/apps/critical-care-sepsis/sedation-delirium/modes/sas-agitacao-sedacao/fixtures";
import { evaluateSeville as eval_26 } from "../src/apps/critical-care-sepsis/sevilla-candidemia/calculate";
import { fixtures as fix_26 } from "../src/apps/critical-care-sepsis/sevilla-candidemia/fixtures";
import { evaluateSic as eval_27 } from "../src/apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/calculate";
import { fixtures as fix_27 } from "../src/apps/critical-care-sepsis/sic-sepsis-induced-coagulopathy/fixtures";
import { evaluateSofa as eval_28 } from "../src/apps/critical-care-sepsis/sofa/calculate";
import { fixtures as fix_28 } from "../src/apps/critical-care-sepsis/sofa/fixtures";
import { evaluateAlvarado as eval_29 } from "../src/apps/emergency-trauma/acute-appendicitis-risk/modes/alvarado-apendicite/calculate";
import { fixtures as fix_29 } from "../src/apps/emergency-trauma/acute-appendicitis-risk/modes/alvarado-apendicite/fixtures";
import { evaluateAppendicitisRisk as eval_30 } from "../src/apps/emergency-trauma/acute-appendicitis-risk/modes/appendicitis-risk/calculate";
import { fixtures as fix_30 } from "../src/apps/emergency-trauma/acute-appendicitis-risk/modes/appendicitis-risk/fixtures";
import { evaluateIss as eval_31 } from "../src/apps/emergency-trauma/iss-gravidade-no-trauma/calculate";
import { fixtures as fix_31 } from "../src/apps/emergency-trauma/iss-gravidade-no-trauma/fixtures";
import { evaluateParkland as eval_32 } from "../src/apps/emergency-trauma/parkland-queimadura/calculate";
import { fixtures as fix_32 } from "../src/apps/emergency-trauma/parkland-queimadura/fixtures";
import { evaluateSanFranciscoSyncope as eval_33 } from "../src/apps/emergency-trauma/san-francisco-sincope/calculate";
import { fixtures as fix_33 } from "../src/apps/emergency-trauma/san-francisco-sincope/fixtures";
import { evaluateSoreThroat as eval_34 } from "../src/apps/emergency-trauma/sore-throat/calculate";
import { fixtures as fix_34 } from "../src/apps/emergency-trauma/sore-throat/fixtures";
import { evaluateTash as eval_35 } from "../src/apps/emergency-trauma/tash-risco-de-transfusao-macica/calculate";
import { fixtures as fix_35 } from "../src/apps/emergency-trauma/tash-risco-de-transfusao-macica/fixtures";
import { evaluateTraumaImagingRules as eval_36 } from "../src/apps/emergency-trauma/trauma-imaging-rules/calculate";
import { fixtures as fix_36 } from "../src/apps/emergency-trauma/trauma-imaging-rules/fixtures";
import { evaluateIronDeficit as eval_37 } from "../src/apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/calculate";
import { fixtures as fix_37 } from "../src/apps/endocrine-metabolic-nutrition/deficit-de-ferro-corporal/fixtures";
import { evaluateEstimatedAverageGlucose as eval_38 } from "../src/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/glicemia-media-estimada-pela-hba1c/calculate";
import { fixtures as fix_38 } from "../src/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/glicemia-media-estimada-pela-hba1c/fixtures";
import { evaluateDkaSeverity as eval_39 } from "../src/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/gravidade-da-cetoacidose-diabetica/calculate";
import { fixtures as fix_39 } from "../src/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/gravidade-da-cetoacidose-diabetica/fixtures";
import { evaluateAdultBodySize as eval_40 } from "../src/apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/calculate";
import { fixtures as fix_40 } from "../src/apps/endocrine-metabolic-nutrition/imc-e-superficie-corporal/fixtures";
import { evaluateTestosterone as eval_41 } from "../src/apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/calculate";
import { fixtures as fix_41 } from "../src/apps/endocrine-metabolic-nutrition/testosterona-livre-e-biodisponivel/fixtures";
import { evaluateEstimatedBloodVolume as eval_42 } from "../src/apps/endocrine-metabolic-nutrition/volemia-estimada/calculate";
import { fixtures as fix_42 } from "../src/apps/endocrine-metabolic-nutrition/volemia-estimada/fixtures";
import { evaluateBradenScale as eval_43 } from "../src/apps/functional-palliative/braden-scale/calculate";
import { fixtures as fix_43 } from "../src/apps/functional-palliative/braden-scale/fixtures";
import { evaluateBarthelIndex as eval_44 } from "../src/apps/functional-palliative/functional-performance-status/modes/barthel-index/calculate";
import { fixtures as fix_44 } from "../src/apps/functional-palliative/functional-performance-status/modes/barthel-index/fixtures";
import { evaluateKatzAdl as eval_45 } from "../src/apps/functional-palliative/functional-performance-status/modes/katz-adl/calculate";
import { fixtures as fix_45 } from "../src/apps/functional-palliative/functional-performance-status/modes/katz-adl/fixtures";
import { evaluateLawton as eval_46 } from "../src/apps/functional-palliative/functional-performance-status/modes/lawton/calculate";
import { fixtures as fix_46 } from "../src/apps/functional-palliative/functional-performance-status/modes/lawton/fixtures";
import { evaluateEcog as eval_47 } from "../src/apps/functional-palliative/functional-performance-status/modes/performance-ecog/calculate";
import { fixtures as fix_47 } from "../src/apps/functional-palliative/functional-performance-status/modes/performance-ecog/fixtures";
import { evaluateKps as eval_48 } from "../src/apps/functional-palliative/functional-performance-status/modes/performance-karnofsky-kps/calculate";
import { fixtures as fix_48 } from "../src/apps/functional-palliative/functional-performance-status/modes/performance-karnofsky-kps/fixtures";
import { evaluatePap as eval_49 } from "../src/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-pap/calculate";
import { fixtures as fix_49 } from "../src/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-pap/fixtures";
import { evaluatePpi as eval_50 } from "../src/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-ppi/calculate";
import { fixtures as fix_50 } from "../src/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-ppi/fixtures";
import { evaluateBisap as eval_51 } from "../src/apps/gastro-hepatology/acute-pancreatitis-risk/modes/bisap-mortalidade-de-pancreatite/calculate";
import { fixtures as fix_51 } from "../src/apps/gastro-hepatology/acute-pancreatitis-risk/modes/bisap-mortalidade-de-pancreatite/fixtures";
import { evaluateRanson as eval_52 } from "../src/apps/gastro-hepatology/acute-pancreatitis-risk/modes/ranson-pancreatite/calculate";
import { fixtures as fix_52 } from "../src/apps/gastro-hepatology/acute-pancreatitis-risk/modes/ranson-pancreatite/fixtures";
import { evaluateMaddrey as eval_53 } from "../src/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/maddrey-hepatopatia-alcoolica/calculate";
import { fixtures as fix_53 } from "../src/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/maddrey-hepatopatia-alcoolica/fixtures";
import { evaluateLille as eval_54 } from "../src/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/modelo-de-risco-de-lille/calculate";
import { fixtures as fix_54 } from "../src/apps/gastro-hepatology/alcoholic-hepatitis-risk/modes/modelo-de-risco-de-lille/fixtures";
import { evaluateCdai as eval_55 } from "../src/apps/gastro-hepatology/ibd-activity/modes/atividade-da-doenca-de-crohn-cdai/calculate";
import { fixtures as fix_55 } from "../src/apps/gastro-hepatology/ibd-activity/modes/atividade-da-doenca-de-crohn-cdai/fixtures";
import { evaluateUceis as eval_56 } from "../src/apps/gastro-hepatology/ibd-activity/modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/calculate";
import { fixtures as fix_56 } from "../src/apps/gastro-hepatology/ibd-activity/modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/fixtures";
import { evaluateHarveyBradshaw as eval_57 } from "../src/apps/gastro-hepatology/ibd-activity/modes/harvey-bradshaw-para-doenca-de-crohn/calculate";
import { fixtures as fix_57 } from "../src/apps/gastro-hepatology/ibd-activity/modes/harvey-bradshaw-para-doenca-de-crohn/fixtures";
import { evaluateMayo as eval_58 } from "../src/apps/gastro-hepatology/ibd-activity/modes/mayo-completo-para-ucu/calculate";
import { fixtures as fix_58 } from "../src/apps/gastro-hepatology/ibd-activity/modes/mayo-completo-para-ucu/fixtures";
import { evaluateChildPugh as eval_59 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/child-pugh-cirrose/calculate";
import { fixtures as fix_59 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/child-pugh-cirrose/fixtures";
import { evaluateSaag as eval_60 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/gradiente-de-abumina-soro-ascite-gasa/calculate";
import { fixtures as fix_60 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/gradiente-de-abumina-soro-ascite-gasa/fixtures";
import { evaluateMeld as eval_61 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/meld-meld-na-cirrose/calculate";
import { fixtures as fix_61 } from "../src/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/meld-meld-na-cirrose/fixtures";
import { evaluateFib4 as eval_62 } from "../src/apps/gastro-hepatology/liver-fibrosis-risk/modes/fib-4/calculate";
import { fixtures as fix_62 } from "../src/apps/gastro-hepatology/liver-fibrosis-risk/modes/fib-4/fixtures";
import { evaluateNafldFibrosis as eval_63 } from "../src/apps/gastro-hepatology/liver-fibrosis-risk/modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/calculate";
import { fixtures as fix_63 } from "../src/apps/gastro-hepatology/liver-fibrosis-risk/modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/fixtures";
import { evaluateAuditC as eval_64 } from "../src/apps/habits-screening-prevention/audit-c/calculate";
import { fixtures as fix_64 } from "../src/apps/habits-screening-prevention/audit-c/fixtures";
import { evaluateCage as eval_65 } from "../src/apps/habits-screening-prevention/cage/calculate";
import { fixtures as fix_65 } from "../src/apps/habits-screening-prevention/cage/fixtures";
import { evaluateCargaTabagica as eval_66 } from "../src/apps/habits-screening-prevention/carga-tabagica/calculate";
import { fixtures as fix_66 } from "../src/apps/habits-screening-prevention/carga-tabagica/fixtures";
import { evaluateGad7 as eval_67 } from "../src/apps/habits-screening-prevention/gad-7/calculate";
import { fixtures as fix_67 } from "../src/apps/habits-screening-prevention/gad-7/fixtures";
import { evaluatePhq9 as eval_68 } from "../src/apps/habits-screening-prevention/phq-9/calculate";
import { fixtures as fix_68 } from "../src/apps/habits-screening-prevention/phq-9/fixtures";
import { evaluateFagerstrom as eval_69 } from "../src/apps/habits-screening-prevention/teste-de-fagerstrom/calculate";
import { fixtures as fix_69 } from "../src/apps/habits-screening-prevention/teste-de-fagerstrom/fixtures";
import { evaluateApgarScore as eval_70 } from "../src/apps/neonatal-pediatrics/apgar-score/calculate";
import { fixtures as fix_70 } from "../src/apps/neonatal-pediatrics/apgar-score/fixtures";
import { evaluateBmiUniversal as eval_71 } from "../src/apps/neonatal-pediatrics/bmi-universal/calculate";
import { fixtures as fix_71 } from "../src/apps/neonatal-pediatrics/bmi-universal/fixtures";
import { evaluateCapurroSomatic as eval_72 } from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/idade-gestacional-por-capurro-somatico/calculate";
import { fixtures as fix_72 } from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/idade-gestacional-por-capurro-somatico/fixtures";
import { evaluateCapurroNeurologic as eval_73 } from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/ig-por-capurro-neurologico/calculate";
import { fixtures as fix_73 } from "../src/apps/neonatal-pediatrics/capurro-gestational-age/modes/ig-por-capurro-neurologico/fixtures";
import { evaluateNeonatalBilirubin as eval_74 } from "../src/apps/neonatal-pediatrics/neonatal-bilirubin/calculate";
import { fixtures as fix_74 } from "../src/apps/neonatal-pediatrics/neonatal-bilirubin/fixtures";
import { evaluatePediatricFluids as eval_75 } from "../src/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/calculate";
import { fixtures as fix_75 } from "../src/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/fixtures";
import { evaluatePediatricEtTube as eval_76 } from "../src/apps/neonatal-pediatrics/pediatric-bedside-support/modes/tamanho-de-tot-em-pediatria/calculate";
import { fixtures as fix_76 } from "../src/apps/neonatal-pediatrics/pediatric-bedside-support/modes/tamanho-de-tot-em-pediatria/fixtures";
import { evaluatePediatricBloodPressure as eval_77 } from "../src/apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/calculate";
import { fixtures as fix_77 } from "../src/apps/neonatal-pediatrics/pressao-arterial-na-pediatria-1-a-13-anos/fixtures";
import { evaluateRodwellSepsis as eval_78 } from "../src/apps/neonatal-pediatrics/rodwell-sepse-neonatal/calculate";
import { fixtures as fix_78 } from "../src/apps/neonatal-pediatrics/rodwell-sepse-neonatal/fixtures";
import { evaluateAbcd2 as eval_79 } from "../src/apps/neurology-stroke-coma/abcd2-ait/calculate";
import { fixtures as fix_79 } from "../src/apps/neurology-stroke-coma/abcd2-ait/fixtures";
import { evaluateFour as eval_80 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/coma-four/calculate";
import { fixtures as fix_80 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/coma-four/fixtures";
import { evaluateGcs as eval_81 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/gcs/calculate";
import { fixtures as fix_81 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/gcs/fixtures";
import { evaluateGcsp as eval_82 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/glasgow-com-resposta-pupilar/calculate";
import { fixtures as fix_82 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/glasgow-com-resposta-pupilar/fixtures";
import { evaluatePediatricGcs as eval_83 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/calculate";
import { fixtures as fix_83 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/fixtures";
import { evaluateRaimondiComa as eval_84 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/raimondi-coma/calculate";
import { fixtures as fix_84 } from "../src/apps/neurology-stroke-coma/coma-scales/modes/raimondi-coma/fixtures";
import { evaluateFisher as eval_85 } from "../src/apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/calculate";
import { fixtures as fix_85 } from "../src/apps/neurology-stroke-coma/fisher-hemorragia-subaracnoide/fixtures";
import { evaluateNihss as eval_86 } from "../src/apps/neurology-stroke-coma/nihss/calculate";
import { fixtures as fix_86 } from "../src/apps/neurology-stroke-coma/nihss/fixtures";
import { evaluateRope as eval_87 } from "../src/apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/calculate";
import { fixtures as fix_87 } from "../src/apps/neurology-stroke-coma/risco-de-embolia-paradoxal-rope/fixtures";
import { evaluateAspects as eval_88 } from "../src/apps/neurology-stroke-coma/tc-precoce-aspects/calculate";
import { fixtures as fix_88 } from "../src/apps/neurology-stroke-coma/tc-precoce-aspects/fixtures";
import { evaluateBishopScore as eval_89 } from "../src/apps/obstetrics-fetal/bishop-score/calculate";
import { fixtures as fix_89 } from "../src/apps/obstetrics-fetal/bishop-score/fixtures";
import { evaluateGestCalc as eval_90 } from "../src/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/calculate";
import { fixtures as fix_90 } from "../src/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/fixtures";
import { evaluateGelf as eval_91 } from "../src/apps/oncology-hematology/criterios-gelf-linfoma-folicular/calculate";
import { fixtures as fix_91 } from "../src/apps/oncology-hematology/criterios-gelf-linfoma-folicular/fixtures";
import { evaluateRIss as eval_92 } from "../src/apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/calculate";
import { fixtures as fix_92 } from "../src/apps/oncology-hematology/prognostico-no-mieloma-multiplo-r-iss/fixtures";
import { evaluateMascc as eval_93 } from "../src/apps/oncology-hematology/risco-de-neutropenia-febril-mascc/calculate";
import { fixtures as fix_93 } from "../src/apps/oncology-hematology/risco-de-neutropenia-febril-mascc/fixtures";
import { evaluateTransferrinSaturation as eval_94 } from "../src/apps/oncology-hematology/saturacao-de-transferrina-ist/calculate";
import { fixtures as fix_94 } from "../src/apps/oncology-hematology/saturacao-de-transferrina-ist/fixtures";
import { evaluateTokuhashi as eval_95 } from "../src/apps/oncology-hematology/spine-metastasis-prognosis/modes/tokuhashi/calculate";
import { fixtures as fix_95 } from "../src/apps/oncology-hematology/spine-metastasis-prognosis/modes/tokuhashi/fixtures";
import { evaluateTomita as eval_96 } from "../src/apps/oncology-hematology/spine-metastasis-prognosis/modes/tomita/calculate";
import { fixtures as fix_96 } from "../src/apps/oncology-hematology/spine-metastasis-prognosis/modes/tomita/fixtures";
import { evaluateAldrete as eval_97 } from "../src/apps/perioperative-anesthesia/aldrete-e-kroulik/calculate";
import { fixtures as fix_97 } from "../src/apps/perioperative-anesthesia/aldrete-e-kroulik/fixtures";
import { evaluateRsiDosing as eval_98 } from "../src/apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/calculate";
import { fixtures as fix_98 } from "../src/apps/perioperative-anesthesia/doses-para-sequencia-rapida-de-iot/fixtures";
import { evaluateMalignantHyperthermia as eval_99 } from "../src/apps/perioperative-anesthesia/hipertermia-maligna/calculate";
import { fixtures as fix_99 } from "../src/apps/perioperative-anesthesia/hipertermia-maligna/fixtures";
import { evaluateEuroscoreIi as eval_100 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/calculate";
import { fixtures as fix_100 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/fixtures";
import { evaluateLee as eval_101 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee/calculate";
import { fixtures as fix_101 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee/fixtures";
import { evaluateLeeVasc as eval_102 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee-vasc/calculate";
import { fixtures as fix_102 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee-vasc/fixtures";
import { evaluateDetsky as eval_103 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-detsky/calculate";
import { fixtures as fix_103 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-detsky/fixtures";
import { evaluateGoldman as eval_104 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-goldman/calculate";
import { fixtures as fix_104 } from "../src/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-goldman/fixtures";
import { evaluateBenzodiazepineConversion as eval_105 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-benzodiazepinicos/calculate";
import { fixtures as fix_105 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-benzodiazepinicos/fixtures";
import { evaluateCorticosteroidConversion as eval_106 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-corticoides/calculate";
import { fixtures as fix_106 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-corticoides/fixtures";
import { evaluateOpioidConversion as eval_107 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/calculate";
import { fixtures as fix_107 } from "../src/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/fixtures";
import { evaluateDropsConversion as eval_108 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/calculate";
import { fixtures as fix_108 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/fixtures";
import { evaluateInfusionConversion as eval_109 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/calculate";
import { fixtures as fix_109 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/fixtures";
import { evaluatePediatricMgKgHourInfusion as eval_110 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/calculate";
import { fixtures as fix_110 } from "../src/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/fixtures";
import { evaluatePhenytoinLevel as eval_111 } from "../src/apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/calculate";
import { fixtures as fix_111 } from "../src/apps/pharmacology-dosing-conversions/nivel-serico-total-de-fenitoina/fixtures";
import { evaluateAcidBaseElectrolytes as eval_112 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/calculate";
import { fixtures as fix_112 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/acid-base-electrolytes/fixtures";
import { evaluateAbgInterpreter as eval_113 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/interpretador-de-gasometria-arterial/calculate";
import { fixtures as fix_113 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/interpretador-de-gasometria-arterial/fixtures";
import { evaluateIdealPao2 as eval_114 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/pao2-ideal-pela-idade/calculate";
import { fixtures as fix_114 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/pao2-ideal-pela-idade/fixtures";
import { evaluatePao2Fio2 as eval_115 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/relacao-pao2-fio2-ards/calculate";
import { fixtures as fix_115 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/relacao-pao2-fio2-ards/fixtures";
import { evaluateBicarbonateReplacement as eval_116 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/reposicao-de-bicarbonato/calculate";
import { fixtures as fix_116 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/reposicao-de-bicarbonato/fixtures";
import { evaluateSpo2Fio2 as eval_117 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/calculate";
import { fixtures as fix_117 } from "../src/apps/renal-electrolytes-acid-base/acid-base-oxygenation/modes/spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2/fixtures";
import { evaluateUrineProteinCreatinine as eval_118 } from "../src/apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/calculate";
import { fixtures as fix_118 } from "../src/apps/renal-electrolytes-acid-base/relacao-proteina-creatinina-urinaria-amostra-isolada/fixtures";
import { evaluateVancomycinAdjustment as eval_119 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/ajuste-posologico-da-vancomicina/calculate";
import { fixtures as fix_119 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/ajuste-posologico-da-vancomicina/fixtures";
import { evaluateCkdEpi as eval_120 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-ckd-epi/calculate";
import { fixtures as fix_120 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-ckd-epi/fixtures";
import { evaluateMdrd as eval_121 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-mdrd/calculate";
import { fixtures as fix_121 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-mdrd/fixtures";
import { evaluateRenalDrugDosing as eval_122 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/calculate";
import { fixtures as fix_122 } from "../src/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/fixtures";
import { evaluateAsthmaControl as eval_123 } from "../src/apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/calculate";
import { fixtures as fix_123 } from "../src/apps/respiratory-oxygenation/classificacao-do-controle-da-asma-gina-2025/fixtures";
import { evaluateCpis as eval_124 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/calculate";
import { fixtures as fix_124 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/fixtures";
import { evaluateCurb65 as eval_125 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/calculate";
import { fixtures as fix_125 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/fixtures";
import { evaluatePneumoniaDisposition as eval_126 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/calculate";
import { fixtures as fix_126 } from "../src/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/fixtures";
import { evaluateRox as eval_127 } from "../src/apps/respiratory-oxygenation/rox-index/calculate";
import { fixtures as fix_127 } from "../src/apps/respiratory-oxygenation/rox-index/fixtures";
import { evaluateDas28Crp as eval_128 } from "../src/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-pcr-artrite-reumatoide/calculate";
import { fixtures as fix_128 } from "../src/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-pcr-artrite-reumatoide/fixtures";
import { evaluateDas28Esr as eval_129 } from "../src/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-vhs-artrite-reumatoide/calculate";
import { fixtures as fix_129 } from "../src/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-vhs-artrite-reumatoide/fixtures";
import { evaluateScorad as eval_130 } from "../src/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-dermatite-atopica-scorad/calculate";
import { fixtures as fix_130 } from "../src/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-dermatite-atopica-scorad/fixtures";
import { evaluatePasi as eval_131 } from "../src/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-psoriase-pasi/calculate";
import { fixtures as fix_131 } from "../src/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-psoriase-pasi/fixtures";
import { evaluateAims65 as eval_132 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/aims65/calculate";
import { fixtures as fix_132 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/aims65/fixtures";
import { evaluateRockall as eval_133 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/calculate";
import { fixtures as fix_133 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/fixtures";
import { evaluateUpperGiBleed as eval_134 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/calculate";
import { fixtures as fix_134 } from "../src/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/fixtures";
import { evaluateCaprini as eval_135 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/calculate";
import { fixtures as fix_135 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/fixtures";
import { evaluatePesi as eval_136 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/gravidade-do-tep-pesi/calculate";
import { fixtures as fix_136 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/gravidade-do-tep-pesi/fixtures";
import { evaluateKhorana as eval_137 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/khorana-risco-de-tev/calculate";
import { fixtures as fix_137 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/khorana-risco-de-tev/fixtures";
import { evaluatePadua as eval_138 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/padua/calculate";
import { fixtures as fix_138 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/padua/fixtures";
import { evaluateSimplifiedPesi as eval_139 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/pesi-simplificado-gravidade-do-tep/calculate";
import { fixtures as fix_139 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/pesi-simplificado-gravidade-do-tep/fixtures";
import { evaluateVteDiagnostic as eval_140 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/calculate";
import { fixtures as fix_140 } from "../src/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/fixtures";

interface FixtureRunner {
  readonly id: string;
  readonly category: string;
  readonly run: () => Promise<void>;
}

function makeSuite<TInput>(
  id: string,
  category: string,
  evaluate: (
    input: TInput,
  ) => Promise<
    { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: string }
  >,
  fixtures: readonly {
    readonly id: string;
    readonly input: TInput;
    readonly expected: Record<string, unknown>;
  }[],
  partial = false,
): FixtureRunner {
  return {
    id,
    category,
    async run() {
      expect(fixtures.length, `${id} must publish reference fixtures`).toBeGreaterThan(0);
      for (const example of fixtures) {
        const result = await evaluate(example.input);
        if (partial) {
          expect(result, `${id}/${example.id}`).toMatchObject({
            ok: true,
            value: example.expected,
          });
        } else {
          expect(result, `${id}/${example.id}`).toEqual({
            ok: true,
            value: example.expected,
          });
        }
      }
    },
  };
}

const standardSuites: readonly FixtureRunner[] = [
  makeSuite("crusade-sangramento-pos-iam", "cardiovascular", eval_0, fix_0),
  makeSuite("grace-escore-infarto-do-miocardio", "cardiovascular", eval_1, fix_1),
  makeSuite("heart-score", "cardiovascular", eval_2, fix_2),
  makeSuite("timi-no-iam-com-supra", "cardiovascular", eval_3, fix_3),
  makeSuite("timi-no-iam-sem-supra", "cardiovascular", eval_4, fix_4),
  makeSuite("chads-vasc", "cardiovascular", eval_5, fix_5),
  makeSuite("chads2-escore", "cardiovascular", eval_6, fix_6),
  makeSuite("has-bled", "cardiovascular", eval_7, fix_7),
  makeSuite("framingham-risco-de-doenca-cardiovascular", "cardiovascular", eval_8, fix_8),
  makeSuite("friedewald-ldl-colesterol", "cardiovascular", eval_9, fix_9),
  makeSuite(
    "estratificacao-de-morte-subita-na-cardiomiopatia-hipertrofica-hcm-risk",
    "cardiovascular",
    eval_10,
    fix_10,
  ),
  makeSuite("graduacao-na-angina-de-peito-ccs", "cardiovascular", eval_11, fix_11),
  makeSuite("classificacao-funcional-nyha", "cardiovascular", eval_12, fix_12),
  makeSuite("maggic-insuficiencia-cardiaca", "cardiovascular", eval_13, fix_13),
  makeSuite("risco-de-mortalidade-na-ic-gwtg", "cardiovascular", eval_14, fix_14),
  makeSuite("pressao-arterial-media-pam", "cardiovascular", eval_15, fix_15),
  makeSuite("qtc", "cardiovascular", eval_16, fix_16),
  makeSuite("risco-de-arritmia-ventricular", "cardiovascular", eval_17, fix_17),
  makeSuite("apache-ii", "critical-care-sepsis", eval_18, fix_18),
  makeSuite("candida-escore", "critical-care-sepsis", eval_19, fix_19),
  makeSuite("nacional-para-alerta-precoce-2-news-2", "critical-care-sepsis", eval_20, fix_20),
  makeSuite("saps-ii-gravidade-em-cti", "critical-care-sepsis", eval_21, fix_21),
  makeSuite("cam-icu-delirium", "critical-care-sepsis", eval_22, fix_22),
  makeSuite("ramsay-sedacao", "critical-care-sepsis", eval_23, fix_23),
  makeSuite("rass-agitacao-sedacao", "critical-care-sepsis", eval_24, fix_24),
  makeSuite("sas-agitacao-sedacao", "critical-care-sepsis", eval_25, fix_25),
  makeSuite("sevilla-candidemia", "critical-care-sepsis", eval_26, fix_26),
  makeSuite("sic-sepsis-induced-coagulopathy", "critical-care-sepsis", eval_27, fix_27),
  makeSuite("sofa", "critical-care-sepsis", eval_28, fix_28),
  makeSuite("alvarado-apendicite", "emergency-trauma", eval_29, fix_29),
  makeSuite("appendicitis-risk", "emergency-trauma", eval_30, fix_30),
  makeSuite("iss-gravidade-no-trauma", "emergency-trauma", eval_31, fix_31),
  makeSuite("parkland-queimadura", "emergency-trauma", eval_32, fix_32),
  makeSuite("san-francisco-sincope", "emergency-trauma", eval_33, fix_33),
  makeSuite("sore-throat", "emergency-trauma", eval_34, fix_34),
  makeSuite("tash-risco-de-transfusao-macica", "emergency-trauma", eval_35, fix_35),
  makeSuite("trauma-imaging-rules", "emergency-trauma", eval_36, fix_36),
  makeSuite("deficit-de-ferro-corporal", "endocrine-metabolic-nutrition", eval_37, fix_37),
  makeSuite("glicemia-media-estimada-pela-hba1c", "endocrine-metabolic-nutrition", eval_38, fix_38),
  makeSuite("gravidade-da-cetoacidose-diabetica", "endocrine-metabolic-nutrition", eval_39, fix_39),
  makeSuite("imc-e-superficie-corporal", "endocrine-metabolic-nutrition", eval_40, fix_40),
  makeSuite(
    "testosterona-livre-e-biodisponivel",
    "endocrine-metabolic-nutrition",
    eval_41,
    fix_41,
    true,
  ),
  makeSuite("volemia-estimada", "endocrine-metabolic-nutrition", eval_42, fix_42),
  makeSuite("braden-scale", "functional-palliative", eval_43, fix_43, true),
  makeSuite("barthel-index", "functional-palliative", eval_44, fix_44, true),
  makeSuite("katz-adl", "functional-palliative", eval_45, fix_45, true),
  makeSuite("lawton", "functional-palliative", eval_46, fix_46),
  makeSuite("performance-ecog", "functional-palliative", eval_47, fix_47),
  makeSuite("performance-karnofsky-kps", "functional-palliative", eval_48, fix_48),
  makeSuite("prognostico-paliativo-pap", "functional-palliative", eval_49, fix_49),
  makeSuite("prognostico-paliativo-ppi", "functional-palliative", eval_50, fix_50),
  makeSuite("bisap-mortalidade-de-pancreatite", "gastro-hepatology", eval_51, fix_51),
  makeSuite("ranson-pancreatite", "gastro-hepatology", eval_52, fix_52),
  makeSuite("maddrey-hepatopatia-alcoolica", "gastro-hepatology", eval_53, fix_53),
  makeSuite("modelo-de-risco-de-lille", "gastro-hepatology", eval_54, fix_54),
  makeSuite("atividade-da-doenca-de-crohn-cdai", "gastro-hepatology", eval_55, fix_55, true),
  makeSuite(
    "gravidade-endoscopica-da-colite-ulcerativa-uceis",
    "gastro-hepatology",
    eval_56,
    fix_56,
  ),
  makeSuite("harvey-bradshaw-para-doenca-de-crohn", "gastro-hepatology", eval_57, fix_57),
  makeSuite("mayo-completo-para-ucu", "gastro-hepatology", eval_58, fix_58),
  makeSuite("child-pugh-cirrose", "gastro-hepatology", eval_59, fix_59),
  makeSuite("gradiente-de-abumina-soro-ascite-gasa", "gastro-hepatology", eval_60, fix_60),
  makeSuite("meld-meld-na-cirrose", "gastro-hepatology", eval_61, fix_61),
  makeSuite("fib-4", "gastro-hepatology", eval_62, fix_62),
  makeSuite(
    "fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica",
    "gastro-hepatology",
    eval_63,
    fix_63,
  ),
  makeSuite("audit-c", "habits-screening-prevention", eval_64, fix_64, true),
  makeSuite("cage", "habits-screening-prevention", eval_65, fix_65),
  makeSuite("carga-tabagica", "habits-screening-prevention", eval_66, fix_66),
  makeSuite("gad-7", "habits-screening-prevention", eval_67, fix_67, true),
  makeSuite("phq-9", "habits-screening-prevention", eval_68, fix_68, true),
  makeSuite("teste-de-fagerstrom", "habits-screening-prevention", eval_69, fix_69),
  makeSuite("apgar-score", "neonatal-pediatrics", eval_70, fix_70),
  makeSuite("bmi-universal", "neonatal-pediatrics", eval_71, fix_71),
  makeSuite("idade-gestacional-por-capurro-somatico", "neonatal-pediatrics", eval_72, fix_72),
  makeSuite("ig-por-capurro-neurologico", "neonatal-pediatrics", eval_73, fix_73),
  makeSuite("neonatal-bilirubin", "neonatal-pediatrics", eval_74, fix_74),
  makeSuite("pediatric-fluids", "neonatal-pediatrics", eval_75, fix_75),
  makeSuite("tamanho-de-tot-em-pediatria", "neonatal-pediatrics", eval_76, fix_76),
  makeSuite("pressao-arterial-na-pediatria-1-a-13-anos", "neonatal-pediatrics", eval_77, fix_77),
  makeSuite("rodwell-sepse-neonatal", "neonatal-pediatrics", eval_78, fix_78),
  makeSuite("abcd2-ait", "neurology-stroke-coma", eval_79, fix_79),
  makeSuite("coma-four", "neurology-stroke-coma", eval_80, fix_80),
  makeSuite("gcs", "neurology-stroke-coma", eval_81, fix_81),
  makeSuite("glasgow-com-resposta-pupilar", "neurology-stroke-coma", eval_82, fix_82),
  makeSuite("glasgow-pediatrica", "neurology-stroke-coma", eval_83, fix_83),
  makeSuite("raimondi-coma", "neurology-stroke-coma", eval_84, fix_84),
  makeSuite("fisher-hemorragia-subaracnoide", "neurology-stroke-coma", eval_85, fix_85),
  makeSuite("nihss", "neurology-stroke-coma", eval_86, fix_86),
  makeSuite("risco-de-embolia-paradoxal-rope", "neurology-stroke-coma", eval_87, fix_87),
  makeSuite("tc-precoce-aspects", "neurology-stroke-coma", eval_88, fix_88),
  makeSuite("bishop-score", "obstetrics-fetal", eval_89, fix_89),
  makeSuite("gest-calc", "obstetrics-fetal", eval_90, fix_90),
  makeSuite("criterios-gelf-linfoma-folicular", "oncology-hematology", eval_91, fix_91),
  makeSuite("prognostico-no-mieloma-multiplo-r-iss", "oncology-hematology", eval_92, fix_92),
  makeSuite("risco-de-neutropenia-febril-mascc", "oncology-hematology", eval_93, fix_93),
  makeSuite("saturacao-de-transferrina-ist", "oncology-hematology", eval_94, fix_94),
  makeSuite("tokuhashi", "oncology-hematology", eval_95, fix_95),
  makeSuite("tomita", "oncology-hematology", eval_96, fix_96),
  makeSuite("aldrete-e-kroulik", "perioperative-anesthesia", eval_97, fix_97),
  makeSuite("doses-para-sequencia-rapida-de-iot", "perioperative-anesthesia", eval_98, fix_98),
  makeSuite("hipertermia-maligna", "perioperative-anesthesia", eval_99, fix_99),
  makeSuite(
    "euroscore-ii-european-system-for-cardiac-operative-risk-evaluation",
    "perioperative-anesthesia",
    eval_100,
    fix_100,
  ),
  makeSuite("lee", "perioperative-anesthesia", eval_101, fix_101),
  makeSuite("lee-vasc", "perioperative-anesthesia", eval_102, fix_102),
  makeSuite("risco-cardiaco-de-detsky", "perioperative-anesthesia", eval_103, fix_103),
  makeSuite("risco-cardiaco-de-goldman", "perioperative-anesthesia", eval_104, fix_104),
  makeSuite("conversao-de-benzodiazepinicos", "pharmacology-dosing-conversions", eval_105, fix_105),
  makeSuite("conversao-de-corticoides", "pharmacology-dosing-conversions", eval_106, fix_106),
  makeSuite("conversao-de-opioides", "pharmacology-dosing-conversions", eval_107, fix_107),
  makeSuite(
    "conversao-de-gotas-min-para-ml-h",
    "pharmacology-dosing-conversions",
    eval_108,
    fix_108,
  ),
  makeSuite(
    "conversao-entre-mcg-kg-min-e-ml-h",
    "pharmacology-dosing-conversions",
    eval_109,
    fix_109,
  ),
  makeSuite("infusao-bi-mg-kg-hour", "pharmacology-dosing-conversions", eval_110, fix_110),
  makeSuite(
    "nivel-serico-total-de-fenitoina",
    "pharmacology-dosing-conversions",
    eval_111,
    fix_111,
  ),
  makeSuite("acid-base-electrolytes", "renal-electrolytes-acid-base", eval_112, fix_112),
  makeSuite(
    "interpretador-de-gasometria-arterial",
    "renal-electrolytes-acid-base",
    eval_113,
    fix_113,
  ),
  makeSuite("pao2-ideal-pela-idade", "renal-electrolytes-acid-base", eval_114, fix_114),
  makeSuite("relacao-pao2-fio2-ards", "renal-electrolytes-acid-base", eval_115, fix_115),
  makeSuite("reposicao-de-bicarbonato", "renal-electrolytes-acid-base", eval_116, fix_116),
  makeSuite(
    "spo2-fio2-e-equivalencia-com-a-relacao-pao2-fio2",
    "renal-electrolytes-acid-base",
    eval_117,
    fix_117,
  ),
  makeSuite(
    "relacao-proteina-creatinina-urinaria-amostra-isolada",
    "renal-electrolytes-acid-base",
    eval_118,
    fix_118,
  ),
  makeSuite("ajuste-posologico-da-vancomicina", "renal-electrolytes-acid-base", eval_119, fix_119),
  makeSuite("clearance-de-creatinina-ckd-epi", "renal-electrolytes-acid-base", eval_120, fix_120),
  makeSuite("clearance-de-creatinina-mdrd", "renal-electrolytes-acid-base", eval_121, fix_121),
  makeSuite("renal-drug-dosing", "renal-electrolytes-acid-base", eval_122, fix_122),
  makeSuite(
    "classificacao-do-controle-da-asma-gina-2025",
    "respiratory-oxygenation",
    eval_123,
    fix_123,
  ),
  makeSuite("cpis-pneumonia-hospitalar", "respiratory-oxygenation", eval_124, fix_124),
  makeSuite("curb-65", "respiratory-oxygenation", eval_125, fix_125, true),
  makeSuite("pneumonia-disposition", "respiratory-oxygenation", eval_126, fix_126),
  makeSuite("rox-index", "respiratory-oxygenation", eval_127, fix_127, true),
  makeSuite("das-28-pcr-artrite-reumatoide", "rheumatology-dermatology", eval_128, fix_128),
  makeSuite("das-28-vhs-artrite-reumatoide", "rheumatology-dermatology", eval_129, fix_129),
  makeSuite(
    "gravidade-da-dermatite-atopica-scorad",
    "rheumatology-dermatology",
    eval_130,
    fix_130,
    true,
  ),
  makeSuite("gravidade-da-psoriase-pasi", "rheumatology-dermatology", eval_131, fix_131, true),
  makeSuite("aims65", "thrombosis-bleeding", eval_132, fix_132),
  makeSuite("rockall-hda", "thrombosis-bleeding", eval_133, fix_133),
  makeSuite("upper-gi-bleed", "thrombosis-bleeding", eval_134, fix_134),
  makeSuite("caprini-risco-de-tvp", "thrombosis-bleeding", eval_135, fix_135),
  makeSuite("gravidade-do-tep-pesi", "thrombosis-bleeding", eval_136, fix_136),
  makeSuite("khorana-risco-de-tev", "thrombosis-bleeding", eval_137, fix_137),
  makeSuite("padua", "thrombosis-bleeding", eval_138, fix_138),
  makeSuite("pesi-simplificado-gravidade-do-tep", "thrombosis-bleeding", eval_139, fix_139),
  makeSuite("vte-diagnostic", "thrombosis-bleeding", eval_140, fix_140),
];

const customSuites: readonly FixtureRunner[] = [
  {
    id: "fetal-biometry",
    category: "obstetrics-fetal",
    async run() {
      for (const example of fetalBiometryFixtures) {
        const result = await evaluateFetalBiometry(example.input);
        expect(result.ok, `fetal-biometry/${example.id}`).toBe(true);
        if (!result.ok) continue;
        expect({ ...result.value, results: undefined }).toEqual({
          ...example.expected,
          results: undefined,
        });
        expect(result.value.results).toHaveLength(example.expected.results.length);
        for (let index = 0; index < example.expected.results.length; index += 1) {
          const actualRow = result.value.results[index]!;
          const expectedRow = example.expected.results[index]!;
          expect(actualRow.percentile).toBeCloseTo(expectedRow.percentile, 4);
          expect({ ...actualRow, percentile: undefined }).toEqual({
            ...expectedRow,
            percentile: undefined,
          });
        }
      }
    },
  },
  {
    id: "sampson-nih-ldl",
    category: "cardiovascular",
    async run() {
      for (const [input, ldlMgDl, validByTriglycerides] of triglycerideCases) {
        expect(await evaluateSampson(input)).toMatchObject({
          ok: true,
          value: { ldlMgDl, validByTriglycerides },
        });
      }
    },
  },
  {
    id: "ciwa-ar",
    category: "critical-care-sepsis",
    async run() {
      for (const [input, score, severityBand] of asamCases) {
        expect(await evaluateCiwaAr(input)).toMatchObject({
          ok: true,
          value: { status: "scored", score, severityBand, urgentAssessment: input.seizure },
        });
      }
      expect(await evaluateCiwaAr({ ...ciwaAssessable, delirium: true })).toMatchObject({
        ok: true,
        value: { status: "inapplicable", score: null, urgentAssessment: true },
      });
    },
  },
  {
    id: "pecarn-head-trauma",
    category: "emergency-trauma",
    async run() {
      for (const [overrides, risk] of [...pecarnEligibility, ...pecarnPredictors]) {
        expect(await evaluatePecarn({ ...pecarnBaseline, ...overrides })).toMatchObject({
          ok: true,
          value: { risk },
        });
      }
    },
  },
  {
    id: "new-ballard-score",
    category: "neonatal-pediatrics",
    async run() {
      for (const [input, score, gestationalAgeWeeks] of ballardCases) {
        expect(await evaluateNewBallard(input)).toMatchObject({
          ok: true,
          value: { score, gestationalAgeWeeks },
        });
      }
      expect(await evaluateNewBallard({ ...ballardLatest, skin: 6 })).toMatchObject({ ok: false });
      expect(await evaluateNewBallard({ ...ballardEarliest, postnatalHours: 12 })).toMatchObject({
        ok: true,
        value: { interpretation: { warnings: [expect.anything()] } },
      });
    },
  },
  {
    id: "kdigo-aki",
    category: "renal-electrolytes-acid-base",
    async run() {
      for (const [, baseline, current, interval, creatinineStage] of kdigoAkiCreatinineCases) {
        const input = { ...adultWithNormalUrine, ...kdigoCreatinine(baseline, current, interval) };
        expect(await evaluateKdigoAki(input)).toMatchObject({
          ok: true,
          value: { creatinineStage, stage: creatinineStage },
        });
      }
      for (const [, rateMlKgH, hours, urineStage] of kdigoAkiUrineCases) {
        expect(await evaluateKdigoAki({ urineWindows: [{ hours, rateMlKgH }] })).toMatchObject({
          ok: true,
          value: { urineStage, stage: urineStage === 0 ? null : urineStage },
        });
      }
      for (const [
        ageYears,
        pediatricEgfrMlMin173m2,
        pediatricEgfrStage,
      ] of kdigoAkiPediatricCases) {
        expect(
          await evaluateKdigoAki({
            ageYears,
            pediatricEgfrMlMin173m2,
            pediatricEgfrDeclined: true,
          }),
        ).toMatchObject({ ok: true, value: { pediatricEgfrStage } });
      }
    },
  },
  {
    id: "kdigo-ckd",
    category: "renal-electrolytes-acid-base",
    async run() {
      for (const [indexedEgfr, gfrCategory] of kdigoCkdGfrCases) {
        expect(await evaluateKdigoCkd({ indexedEgfr })).toMatchObject({
          ok: true,
          value: { gfrCategory, albuminuriaCategory: null, risk: null },
        });
      }
      for (const [acrMgG, albuminuriaCategory, risk] of kdigoCkdAlbuminuriaCases) {
        expect(
          await evaluateKdigoCkd({ indexedEgfr: 45, acrMgG, persistentAtLeastThreeMonths: true }),
        ).toMatchObject({
          ok: true,
          value: { gfrCategory: "G3a", albuminuriaCategory, risk, ckdStatus: "criteria-met" },
        });
      }
    },
  },
  {
    id: "gold-abe",
    category: "respiratory-oxygenation",
    async run() {
      for (const [overrides, group] of goldAbeCases) {
        expect(await evaluateGoldAbe({ ...goldBaseline, ...overrides })).toMatchObject({
          ok: true,
          value: { group, spirometricGrade: null },
        });
      }
      for (const [fev1PercentPredicted, spirometricGrade] of goldGradeCases) {
        expect(await evaluateGoldAbe({ ...goldBaseline, fev1PercentPredicted })).toMatchObject({
          ok: true,
          value: { group: "A", spirometricGrade },
        });
      }
    },
  },
  {
    id: "light-criteria",
    category: "respiratory-oxygenation",
    async run() {
      for (const [, input, pattern] of lightBtsCases) {
        expect(await evaluateLightCriteria(input)).toMatchObject({ ok: true, value: { pattern } });
      }
      for (const [input, albuminSupportsPseudoexudate] of lightAlbuminCases) {
        expect(await evaluateLightCriteria(input)).toMatchObject({
          ok: true,
          value: { pattern: "exudate", albuminSupportsPseudoexudate },
        });
      }
      for (const [input, proteinSupportsPseudoexudate] of lightProteinCases) {
        expect(await evaluateLightCriteria(input)).toMatchObject({
          ok: true,
          value: { pattern: "exudate", proteinSupportsPseudoexudate },
        });
      }
    },
  },
  {
    id: "revised-geneva",
    category: "thrombosis-bleeding",
    async run() {
      for (const [, data, revised, simplified] of genevaCriteriaCases) {
        expect(
          await evaluateRevisedGeneva({ ...genevaStableAdult, ...data, variant: "revised" }),
        ).toMatchObject({ ok: true, value: { score: revised } });
        expect(
          await evaluateRevisedGeneva({ ...genevaStableAdult, ...data, variant: "simplified" }),
        ).toMatchObject({ ok: true, value: { score: simplified } });
      }
      for (const [data, score, threeTier, twoTier] of genevaRevisedCases) {
        expect(
          await evaluateRevisedGeneva({ ...genevaStableAdult, ...data, variant: "revised" }),
        ).toMatchObject({ ok: true, value: { score, threeTier, twoTier } });
      }
      for (const [data, score, threeTier, twoTier] of genevaSimplifiedCases) {
        expect(
          await evaluateRevisedGeneva({ ...genevaStableAdult, ...data, variant: "simplified" }),
        ).toMatchObject({ ok: true, value: { score, threeTier, twoTier } });
      }
    },
  },
];

const allSuites: readonly FixtureRunner[] = [...standardSuites, ...customSuites];
const categories = [...new Set(allSuites.map((suite) => suite.category))].toSorted();

describe("MedCalc independent clinical reference fixtures", () => {
  it("covers every registered calculator in the Lean catalog", () => {
    const registryIds: string[] = calculatorRegistry.map((entry) => entry.id).toSorted();
    expect(registryIds).toEqual(Object.keys(portedSchemas).toSorted());
    expect(allSuites.map((suite) => suite.id).toSorted()).toEqual(registryIds);
  });

  for (const category of categories) {
    it(`verifies all ${category} clinical reference fixtures through native Lean`, async () => {
      for (const suite of allSuites.filter((entry) => entry.category === category)) {
        await suite.run();
      }
    });
  }

  it("verifies published WHO/CDC LMS growth references and Caprini cumulative counts", async () => {
    for (const row of cumulativeCountFixtures) {
      expect(
        await evaluateCaprini({
          ...capriniBaseline,
          malignancyEpisodeCount: row.count,
          vteEventCount: row.count,
          geneticThrombophiliaCount: row.count,
        }),
      ).toMatchObject({
        ok: true,
        value: {
          score: row.expectedCancerPoints + row.expectedVtePoints + row.expectedThrombophiliaPoints,
        },
      });
    }

    const activeRows = growthReferenceFixtures.filter(
      (row) =>
        Number.isInteger(row.ageMonths) &&
        (row.kind === "headCircumference" ||
          (row.ageMonths < 24 ? row.source === "WHO" : row.source === "CDC")),
    );
    for (const row of activeRows) {
      const common = {
        sex: row.sex,
        ageMonths: row.ageMonths,
        chartType: row.kind,
        population: "standard",
      } as const;
      const measure =
        row.kind === "bmi"
          ? { weightKg: row.median, heightCm: 100 }
          : row.kind === "height"
            ? { heightCm: row.median }
            : row.kind === "weight"
              ? { weightKg: row.median }
              : { headCircumferenceCm: row.median };
      const median = await evaluateBmiUniversal({ ...common, ...measure });
      if (!median.ok) throw new Error(median.reason);
      expect(median.value.growth?.dataSource).toBe(row.source);
      expect(median.value.growth?.zScore).toBeCloseTo(0, 7);
      expect(median.value.growth?.percentile).toBeCloseTo(50, 5);
      const chart = await evaluateBmiGrowthChart({ ...common, displayMode: "percentile" });
      if (!chart.ok) throw new Error(chart.reason);
      expect(chart.value.chartData.find(({ age }) => age === row.ageMonths)?.["P50"]).toBeCloseTo(
        row.median,
        6,
      );
    }
  });

  it("verifies Internal Medicine priority boundaries, contraindications, units and source references", async () => {
    const catalog = await getLeanCatalog();
    const byId = new Map(catalog.calculators.map((entry) => [entry.id, entry]));

    for (const entry of priorityCalculators) {
      const descriptor = byId.get(entry.id);
      expect(descriptor, entry.id).toBeDefined();
      expect(descriptor!.references.length, entry.id).toBeGreaterThanOrEqual(1);
      expect(descriptor!.evidence?.publicDocs?.length ?? 0, entry.id).toBeGreaterThanOrEqual(1);
      expect(
        descriptor!.evidence?.claims.filter(
          (claim) => claim.support === "unverified" && claim.kind !== "domain",
        ) ?? [],
        entry.id,
      ).toHaveLength(0);
    }

    // QTc: HR vs RR equivalence, Bazett (60-90 bpm) vs Framingham (<60 or >90), sex-specific SBC limits, contraindications
    const qtcBase = {
      ageYears: 54,
      qtMs: 400,
      qrsDurationMs: 90,
      rhythmContext: "regular-unpaced" as const,
      sex: "male" as const,
    };
    const byHr = await eval_16({ ...qtcBase, heartRate: 60 });
    const byRr = await eval_16({ ...qtcBase, rrMs: 1000 });
    expect(byHr.ok && byRr.ok).toBe(true);
    if (byHr.ok && byRr.ok) {
      expect(byRr.value.primaryQtc).toBe(byHr.value.primaryQtc);
      expect(byRr.value.primaryFormula).toBe("bazett");
    }
    const slowHr = await eval_16({ ...qtcBase, heartRate: 59.9 });
    const upperBazett = await eval_16({ ...qtcBase, heartRate: 90 });
    const fastHr = await eval_16({ ...qtcBase, heartRate: 90.1 });
    expect(slowHr.ok && slowHr.value.primaryFormula).toBe("framingham");
    expect(upperBazett.ok && upperBazett.value.primaryFormula).toBe("bazett");
    expect(fastHr.ok && fastHr.value.primaryFormula).toBe("framingham");

    const maleAtLimit = await eval_16({ ...qtcBase, qtMs: 450, heartRate: 60 });
    const maleAbove = await eval_16({ ...qtcBase, qtMs: 451, heartRate: 60 });
    const femaleAtLimit = await eval_16({ ...qtcBase, sex: "female", qtMs: 470, heartRate: 60 });
    const femaleAbove = await eval_16({ ...qtcBase, sex: "female", qtMs: 471, heartRate: 60 });
    const shortQt = await eval_16({ ...qtcBase, qtMs: 339, heartRate: 60 });
    const markedQt = await eval_16({ ...qtcBase, qtMs: 500, heartRate: 60 });
    expect(maleAtLimit.ok && maleAtLimit.value.category).toBe("at-or-below-brazilian-upper-limit");
    expect(maleAbove.ok && maleAbove.value.category).toBe("above-brazilian-upper-limit");
    expect(femaleAtLimit.ok && femaleAtLimit.value.category).toBe(
      "at-or-below-brazilian-upper-limit",
    );
    expect(femaleAbove.ok && femaleAbove.value.category).toBe("above-brazilian-upper-limit");
    expect(shortQt.ok && shortQt.value.category).toBe("short");
    expect(markedQt.ok && markedQt.value.category).toBe("marked-prolongation");

    expect((await eval_16({ ...qtcBase, qrsDurationMs: 120, heartRate: 70 })).ok).toBe(false);
    expect(
      (
        await eval_16({
          ...qtcBase,
          rhythmContext: "irregular-or-ventricular-paced",
          heartRate: 70,
        })
      ).ok,
    ).toBe(false);
    expect((await eval_16({ ...qtcBase, ageYears: 17, heartRate: 70 })).ok).toBe(false);
    expect((await evaluateLeanEnvelope("qtc", { ...qtcBase, heartRate: 60, rrMs: 1000 })).ok).toBe(
      false,
    );

    // CKD-EPI 2021 contraindications (pregnancy & unstable creatinine)
    expect(
      (
        await eval_120({
          ageYears: 45,
          sex: "female",
          serumCreatinineMgDl: 1.0,
          isPregnant: true,
          hasUnstableCreatinine: false,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await eval_120({
          ageYears: 45,
          sex: "male",
          serumCreatinineMgDl: 1.8,
          isPregnant: false,
          hasUnstableCreatinine: true,
        })
      ).ok,
    ).toBe(false);

    // Renal drug dosing contraindications (dialysis) and non-indexed eGFR unit conversion
    expect(
      (
        await eval_122({
          ageYears: 65,
          sex: "male",
          weightKg: 70,
          heightCm: 170,
          serumCreatinineMgDl: 2.0,
          isPregnant: false,
          hasUnstableCreatinine: false,
          isReceivingKidneyReplacementTherapy: true,
        })
      ).ok,
    ).toBe(false);
    const nonIndexed = await eval_122({
      ageYears: 65,
      sex: "male",
      weightKg: 90,
      heightCm: 180,
      serumCreatinineMgDl: 1.4,
      indexedEgfr: 50,
      isPregnant: false,
      hasUnstableCreatinine: false,
      isReceivingKidneyReplacementTherapy: false,
    });
    expect(nonIndexed.ok).toBe(true);
    if (nonIndexed.ok) {
      expect(nonIndexed.value.nonIndexedEgfr).toBeGreaterThan(50);
    }

    // Pediatric BMI historical measurement date applicability (referenceDate != today)
    const historicalAge = await evaluateBmiApplicability({
      population: "standard",
      birthDate: "2024-01-15",
      referenceDate: "2024-07-15",
    });
    expect(historicalAge).toEqual({
      ok: true,
      value: { ageMonths: 6, isPediatric: true, headCircumferenceAvailable: true },
    });
    const invalidDateOrder = await evaluateBmiApplicability({
      population: "standard",
      birthDate: "2025-07-15",
      referenceDate: "2025-01-15",
    });
    expect(invalidDateOrder.ok).toBe(false);
  });
});
