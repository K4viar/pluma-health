import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/chads-vasc/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads-vasc/metadata";
import Mode1Component from "./modes/has-bled/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/has-bled/metadata";
import Mode2Component from "./modes/chads2-escore/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/cardiovascular/atrial-fibrillation-risk/modes/chads2-escore/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
