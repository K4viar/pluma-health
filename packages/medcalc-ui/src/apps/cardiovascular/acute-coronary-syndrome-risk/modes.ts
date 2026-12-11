import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/heart-score/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/heart-score/metadata";
import Mode1Component from "./modes/grace-escore-infarto-do-miocardio/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/grace-escore-infarto-do-miocardio/metadata";
import Mode2Component from "./modes/timi-no-iam-com-supra/App";
import { metadata as mode2Metadata } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-com-supra/metadata";
import Mode3Component from "./modes/timi-no-iam-sem-supra/App";
import { metadata as mode3Metadata } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/timi-no-iam-sem-supra/metadata";
import Mode4Component from "./modes/crusade-sangramento-pos-iam/App";
import { metadata as mode4Metadata } from "@pluma/medcalc-core/apps/cardiovascular/acute-coronary-syndrome-risk/modes/crusade-sangramento-pos-iam/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
  createSuiteMode(mode2Metadata, Mode2Component),
  createSuiteMode(mode3Metadata, Mode3Component),
  createSuiteMode(mode4Metadata, Mode4Component),
] as const;
