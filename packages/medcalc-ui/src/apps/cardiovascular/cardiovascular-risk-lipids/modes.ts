import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/framingham-risco-de-doenca-cardiovascular/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/framingham-risco-de-doenca-cardiovascular/metadata";
import Mode1Component from "./modes/friedewald-ldl-colesterol/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/friedewald-ldl-colesterol/metadata";

import Mode2Component from "./modes/sampson-nih-ldl/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/cardiovascular/cardiovascular-risk-lipids/modes/sampson-nih-ldl/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
