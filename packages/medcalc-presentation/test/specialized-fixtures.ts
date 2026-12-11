import type { ClinicalFixture } from "@pluma/medcalc-core/shared/clinical/fixture";
import type { SpecializedCalculatorId } from "../src/registry";
import { fixtures as fixtures0 } from "@pluma/medcalc-core/apps/neonatal-pediatrics/apgar-score/fixtures";
import { fixtures as fixtures1 } from "@pluma/medcalc-core/apps/obstetrics-fetal/bishop-score/fixtures";
import { fixtures as fixtures2 } from "@pluma/medcalc-core/apps/neonatal-pediatrics/bmi-universal/fixtures";
import { fixtures as fixtures3 } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/fixtures";
import { fixtures as fixtures4 } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/fixtures";
import { fixtures as fixtures5 } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/fixtures";
import { fixtures as fixtures6 } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/gcs/fixtures";
import { fixtures as fixtures7 } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/fixtures";
import { fixtures as fixtures8 } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/fixtures";
import { fixtures as fixtures9 } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/fixtures";
import { fixtures as fixtures10 } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/fixtures";
import { fixtures as fixtures11 } from "@pluma/medcalc-core/apps/neonatal-pediatrics/neonatal-bilirubin/fixtures";
import { fixtures as fixtures12 } from "@pluma/medcalc-core/apps/neurology-stroke-coma/nihss/fixtures";
import { fixtures as fixtures13 } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/fixtures";
import { fixtures as fixtures14 } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/fixtures";
import { fixtures as fixtures15 } from "@pluma/medcalc-core/apps/cardiovascular/qtc-arrhythmia-risk/modes/qtc/fixtures";
import { fixtures as fixtures16 } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/fixtures";
import { fixtures as fixtures17 } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/fixtures";
import { fixtures as fixtures18 } from "@pluma/medcalc-core/apps/critical-care-sepsis/sofa/fixtures";
import { fixtures as fixtures19 } from "@pluma/medcalc-core/apps/emergency-trauma/trauma-imaging-rules/fixtures";
import { fixtures as fixtures20 } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/fixtures";
import { fixtures as fixtures21 } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/fixtures";

interface ResultFixtureGroup {
  fixtures: readonly ClinicalFixture<unknown, unknown>[];
  header: string;
  unit: string | undefined;
}

export const specializedResultFixtures = {
  "apgar-score": { fixtures: fixtures0, header: "Apgar", unit: "pontos" },
  "bishop-score": { fixtures: fixtures1, header: "Bishop", unit: "ponto" },
  "bmi-universal": { fixtures: fixtures2, header: "IMC", unit: "kg/m²" },
  "chads-vasc": { fixtures: fixtures3, header: "CHA₂DS₂-VA", unit: "pontos" },
  "curb-65": { fixtures: fixtures4, header: "CURB-65", unit: "pontos" },
  "fetal-biometry": { fixtures: fixtures5, header: "Idade gestacional", unit: undefined },
  gcs: { fixtures: fixtures6, header: "Escala de Coma de Glasgow", unit: "pontos" },
  "gest-calc": { fixtures: fixtures7, header: "Idade gestacional", unit: undefined },
  "glasgow-pediatrica": { fixtures: fixtures8, header: "Glasgow pediátrico", unit: "pontos" },
  "has-bled": { fixtures: fixtures9, header: "HAS-BLED", unit: "pontos" },
  "heart-score": { fixtures: fixtures10, header: "HEART", unit: "pontos" },
  "neonatal-bilirubin": { fixtures: fixtures11, header: "Bilirrubina sérica total", unit: "mg/dL" },
  nihss: { fixtures: fixtures12, header: "NIHSS", unit: "pontos" },
  "pediatric-fluids": { fixtures: fixtures13, header: "Manutenção horária", unit: "mL/h" },
  "pneumonia-disposition": { fixtures: fixtures14, header: "PSI / PORT", unit: "pontos" },
  qtc: { fixtures: fixtures15, header: "QTc por", unit: "ms" },
  "renal-drug-dosing": {
    fixtures: fixtures16,
    header: "Cockcroft–Gault · peso real",
    unit: "mL/min",
  },
  "rockall-hda": { fixtures: fixtures17, header: "Rockall", unit: "pontos" },
  sofa: { fixtures: fixtures18, header: "SOFA-1", unit: "pontos" },
  "trauma-imaging-rules": { fixtures: fixtures19, header: "Canadian CT Head", unit: undefined },
  "upper-gi-bleed": { fixtures: fixtures20, header: "Glasgow-Blatchford", unit: "pontos" },
  "vte-diagnostic": { fixtures: fixtures21, header: "D-dímero", unit: "ng/mL FEU" },
} satisfies Record<SpecializedCalculatorId, ResultFixtureGroup>;
