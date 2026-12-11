import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/gcs/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/gcs/metadata";
import Mode1Component from "./modes/glasgow-com-resposta-pupilar/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-com-resposta-pupilar/metadata";
import Mode2Component from "./modes/glasgow-pediatrica/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/glasgow-pediatrica/metadata";
import Mode3Component from "./modes/raimondi-coma/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/raimondi-coma/metadata";
import Mode4Component from "./modes/coma-four/App";
import { metadata as mode4Metadata } from "@pluma/medcalc-core/apps/neurology-stroke-coma/coma-scales/modes/coma-four/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(mode4Metadata, Mode4Component),
] as const;
