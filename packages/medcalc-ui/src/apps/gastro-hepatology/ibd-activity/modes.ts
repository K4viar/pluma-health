import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/atividade-da-doenca-de-crohn-cdai/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/atividade-da-doenca-de-crohn-cdai/metadata";
import Mode1Component from "./modes/harvey-bradshaw-para-doenca-de-crohn/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/harvey-bradshaw-para-doenca-de-crohn/metadata";
import Mode2Component from "./modes/mayo-completo-para-ucu/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/mayo-completo-para-ucu/metadata";
import Mode3Component from "./modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/gastro-hepatology/ibd-activity/modes/gravidade-endoscopica-da-colite-ulcerativa-uceis/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
] as const;
