import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/gest-calc/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/gest-calc/metadata";
import Mode1Component from "./modes/fetal-biometry/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/obstetrics-fetal/pregnancy-dating-biometry/modes/fetal-biometry/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
