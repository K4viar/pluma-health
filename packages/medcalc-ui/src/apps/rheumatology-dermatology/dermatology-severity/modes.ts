import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/gravidade-da-dermatite-atopica-scorad/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-dermatite-atopica-scorad/metadata";
import Mode1Component from "./modes/gravidade-da-psoriase-pasi/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/rheumatology-dermatology/dermatology-severity/modes/gravidade-da-psoriase-pasi/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
