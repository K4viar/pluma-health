import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/curb-65/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/curb-65/metadata";
import Mode1Component from "./modes/pneumonia-disposition/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/pneumonia-disposition/metadata";
import Mode2Component from "./modes/cpis-pneumonia-hospitalar/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/respiratory-oxygenation/pneumonia-severity/modes/cpis-pneumonia-hospitalar/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
