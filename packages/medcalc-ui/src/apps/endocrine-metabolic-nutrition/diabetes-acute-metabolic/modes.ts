import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/gravidade-da-cetoacidose-diabetica/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/gravidade-da-cetoacidose-diabetica/metadata";
import Mode1Component from "./modes/glicemia-media-estimada-pela-hba1c/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/endocrine-metabolic-nutrition/diabetes-acute-metabolic/modes/glicemia-media-estimada-pela-hba1c/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
