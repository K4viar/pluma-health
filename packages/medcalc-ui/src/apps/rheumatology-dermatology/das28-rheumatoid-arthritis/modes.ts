import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/das-28-pcr-artrite-reumatoide/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-pcr-artrite-reumatoide/metadata";
import Mode1Component from "./modes/das-28-vhs-artrite-reumatoide/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/rheumatology-dermatology/das28-rheumatoid-arthritis/modes/das-28-vhs-artrite-reumatoide/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
