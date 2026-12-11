import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode1Component from "./modes/vte-diagnostic/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/vte-diagnostic/metadata";
import Mode2Component from "./modes/gravidade-do-tep-pesi/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/gravidade-do-tep-pesi/metadata";
import Mode3Component from "./modes/pesi-simplificado-gravidade-do-tep/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/pesi-simplificado-gravidade-do-tep/metadata";
import Mode4Component from "./modes/padua/App";
import { metadata as mode4Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/padua/metadata";
import Mode5Component from "./modes/caprini-risco-de-tvp/App";
import { metadata as mode5Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/caprini-risco-de-tvp/metadata";
import Mode6Component from "./modes/khorana-risco-de-tev/App";
import { metadata as mode6Metadata } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/khorana-risco-de-tev/metadata";

import RevisedGeneva from "./modes/revised-geneva/App";
import { metadata as revisedGeneva } from "@pluma/medcalc-core/apps/thrombosis-bleeding/vte-pe-risk/modes/revised-geneva/metadata";

export const suiteModes = [
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(revisedGeneva, RevisedGeneva),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(mode4Metadata, Mode4Component),
  createSuiteMode(mode5Metadata, Mode5Component),
  createSuiteMode(mode6Metadata, Mode6Component),
] as const;
