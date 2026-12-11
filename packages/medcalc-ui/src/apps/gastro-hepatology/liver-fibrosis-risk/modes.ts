import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/fib-4/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fib-4/metadata";
import Mode1Component from "./modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/liver-fibrosis-risk/modes/fibrose-da-doenca-hepatica-gordurosa-nao-alcoolica/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
