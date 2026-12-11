import { createSuiteMode } from "@pluma/medcalc-core/shared/clinical/index";

import Mode0Component from "./modes/prognostico-paliativo-pap/App";
import { metadata as mode0Metadata } from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-pap/metadata";
import Mode1Component from "./modes/prognostico-paliativo-ppi/App";
import { metadata as mode1Metadata } from "@pluma/medcalc-core/apps/functional-palliative/palliative-prognosis/modes/prognostico-paliativo-ppi/metadata";

export const suiteModes = [
  createSuiteMode(mode0Metadata, Mode0Component),
  createSuiteMode(mode1Metadata, Mode1Component),
] as const;
