import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/child-pugh-cirrose/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/child-pugh-cirrose/metadata";
import Mode1Component from "./modes/meld-meld-na-cirrose/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/meld-meld-na-cirrose/metadata";
import Mode2Component from "./modes/gradiente-de-abumina-soro-ascite-gasa/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-cirrhosis-assessment/modes/gradiente-de-abumina-soro-ascite-gasa/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
