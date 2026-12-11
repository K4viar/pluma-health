import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/conversao-de-gotas-min-para-ml-h/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-de-gotas-min-para-ml-h/metadata";
import Mode1Component from "./modes/conversao-entre-mcg-kg-min-e-ml-h/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/conversao-entre-mcg-kg-min-e-ml-h/metadata";
import Mode2Component from "./modes/infusao-bi-mg-kg-hour/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/infusion-conversions/modes/infusao-bi-mg-kg-hour/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
