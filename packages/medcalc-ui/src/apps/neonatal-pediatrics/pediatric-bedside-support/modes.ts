import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/pediatric-fluids/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/pediatric-fluids/metadata";
import Mode1Component from "./modes/tamanho-de-tot-em-pediatria/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/neonatal-pediatrics/pediatric-bedside-support/modes/tamanho-de-tot-em-pediatria/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
