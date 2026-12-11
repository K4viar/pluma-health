import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/lee/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee/metadata";
import Mode1Component from "./modes/lee-vasc/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/lee-vasc/metadata";
import Mode2Component from "./modes/risco-cardiaco-de-goldman/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-goldman/metadata";
import Mode3Component from "./modes/risco-cardiaco-de-detsky/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/risco-cardiaco-de-detsky/metadata";
import Mode4Component from "./modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/App";
import { metadata as mode4Metadata } from "@pluma/medcalc-core/apps/perioperative-anesthesia/perioperative-cardiac-risk/modes/euroscore-ii-european-system-for-cardiac-operative-risk-evaluation/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(mode4Metadata, Mode4Component),
] as const;
