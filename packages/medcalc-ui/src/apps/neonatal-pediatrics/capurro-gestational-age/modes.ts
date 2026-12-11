import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/idade-gestacional-por-capurro-somatico/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/idade-gestacional-por-capurro-somatico/metadata";
import Mode1Component from "./modes/ig-por-capurro-neurologico/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/ig-por-capurro-neurologico/metadata";

import Mode2Component from "./modes/new-ballard-score/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/neonatal-pediatrics/capurro-gestational-age/modes/new-ballard-score/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
