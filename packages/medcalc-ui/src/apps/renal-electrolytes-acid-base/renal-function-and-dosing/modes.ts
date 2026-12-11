import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/clearance-de-creatinina-ckd-epi/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-ckd-epi/metadata";
import Mode1Component from "./modes/clearance-de-creatinina-mdrd/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/clearance-de-creatinina-mdrd/metadata";
import Mode2Component from "./modes/renal-drug-dosing/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/renal-drug-dosing/metadata";
import Mode3Component from "./modes/ajuste-posologico-da-vancomicina/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/ajuste-posologico-da-vancomicina/metadata";

import KdigoAki from "./modes/kdigo-aki/App";
import { metadata as kdigoAki } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-aki/metadata";

import KdigoCkd from "./modes/kdigo-ckd/App";
import { metadata as kdigoCkd } from "@pluma/medcalc-core/apps/renal-electrolytes-acid-base/renal-function-and-dosing/modes/kdigo-ckd/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(kdigoAki, KdigoAki),
  createSuiteMode(kdigoCkd, KdigoCkd),
] as const;
