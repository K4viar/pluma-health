import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/aims65/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/aims65/metadata";
import Mode1Component from "./modes/upper-gi-bleed/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/upper-gi-bleed/metadata";
import Mode2Component from "./modes/rockall-hda/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/upper-gi-bleeding-risk/modes/rockall-hda/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
] as const;
