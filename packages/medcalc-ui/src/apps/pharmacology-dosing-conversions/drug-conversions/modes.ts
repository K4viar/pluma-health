import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/conversao-de-opioides/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-opioides/metadata";
import Mode1Component from "./modes/conversao-de-benzodiazepinicos/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-benzodiazepinicos/metadata";
import Mode2Component from "./modes/conversao-de-corticoides/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/pharmacology-dosing-conversions/drug-conversions/modes/conversao-de-corticoides/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
